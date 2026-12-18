/**
 * PaintEngine — everything Paint Studio does to a document, independent of React.
 *
 * The UI forwards pointer input in DOCUMENT coordinates and reads `version` to know when to
 * re-render; the engine owns the document, the tools' in-flight state, the undo history and the
 * composite the view draws. Keeping this out of components is what lets a 60 Hz stroke run
 * without a React render per pointer event.
 */

import { getTip, rng, TIP_VARIANTS, type BrushSettings } from './brushes.js';
import {
  clampRect,
  cloneCanvas,
  ctx2d,
  hexToRgb,
  makeCanvas,
  newRasterLayer,
  newVectorLayer,
  PaintHistory,
  pixelPatch,
  restore,
  rgbToHex,
  snapshot,
  uid,
  unionCircle,
  type PaintDoc,
  type PaintLayer,
  type Pt,
  type Rect,
  type ShapeType,
  type Structure,
  type VectorShape,
} from './model.js';

export type PaintTool =
  | 'brush'
  | 'eraser'
  | 'smudge'
  | 'fill'
  | 'gradient'
  | 'picker'
  | 'move'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'polygon'
  | 'star'
  | 'pen'
  | 'text'
  | 'hand';

export const SHAPE_TOOLS: readonly PaintTool[] = ['rect', 'ellipse', 'line', 'polygon', 'star'];

export interface ToolOptions {
  fillTolerance: number;
  fillSampleAll: boolean;
  fillExpand: number;
  gradientKind: 'linear' | 'radial';
  gradientToTransparent: boolean;
  shapeFill: boolean;
  shapeStroke: boolean;
  strokeWidth: number;
  sides: number;
  penSmooth: boolean;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  symmetry: boolean;
  onion: boolean;
}

export interface PointerSample {
  x: number;
  y: number;
  pressure: number;
}

type Listener = () => void;

// ─────────────────────────────────────────────────────────────────────────────
// Vector rendering
// ─────────────────────────────────────────────────────────────────────────────

function smoothPath(p: Path2D, pts: Pt[], closed: boolean): void {
  if (pts.length < 3) {
    pts.forEach((pt, i) => (i === 0 ? p.moveTo(pt.x, pt.y) : p.lineTo(pt.x, pt.y)));
    if (closed) p.closePath();
    return;
  }
  const n = pts.length;
  const at = (i: number): Pt => (closed ? pts[(i + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!);
  p.moveTo(pts[0]!.x, pts[0]!.y);
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    // Catmull-Rom → cubic Bézier.
    p.bezierCurveTo(p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6, p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6, p2.x, p2.y);
  }
  if (closed) p.closePath();
}

export function shapePath(s: VectorShape): Path2D {
  const p = new Path2D();
  const { x, y, w, h } = s;
  switch (s.type) {
    case 'rect': {
      const r = Math.min(s.radius ?? 0, Math.abs(w) / 2, Math.abs(h) / 2);
      if (r > 0) p.roundRect(Math.min(x, x + w), Math.min(y, y + h), Math.abs(w), Math.abs(h), r);
      else p.rect(x, y, w, h);
      break;
    }
    case 'ellipse':
      p.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
      break;
    case 'polygon':
    case 'star': {
      const n = Math.max(3, s.sides ?? 5);
      const cx = x + w / 2;
      const cy = y + h / 2;
      const count = s.type === 'star' ? n * 2 : n;
      for (let i = 0; i < count; i++) {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / count;
        const k = s.type === 'star' && i % 2 === 1 ? 0.45 : 1;
        const px = cx + Math.cos(a) * (w / 2) * k;
        const py = cy + Math.sin(a) * (h / 2) * k;
        if (i === 0) p.moveTo(px, py);
        else p.lineTo(px, py);
      }
      p.closePath();
      break;
    }
    case 'line':
    case 'path': {
      const pts = s.points ?? [];
      if (s.smooth) smoothPath(p, pts, !!s.closed);
      else {
        pts.forEach((pt, i) => (i === 0 ? p.moveTo(pt.x, pt.y) : p.lineTo(pt.x, pt.y)));
        if (s.closed) p.closePath();
      }
      break;
    }
    case 'text':
      p.rect(x, y, w, h);
      break;
  }
  return p;
}

export function fontOf(s: VectorShape): string {
  return `${s.fontWeight ?? 700} ${s.fontSize ?? 64}px ${s.fontFamily ?? 'Inter, "Segoe UI", sans-serif'}`;
}

/** Text shapes measure themselves: their box follows the text. */
export function measureText(s: VectorShape): VectorShape {
  const g = ctx2d(makeCanvas(1, 1));
  g.font = fontOf(s);
  const lines = (s.text ?? '').split('\n');
  const lh = (s.fontSize ?? 64) * 1.2;
  const w = Math.max(...lines.map((l) => g.measureText(l).width), 4);
  return { ...s, w, h: lines.length * lh };
}

export function drawShape(g: CanvasRenderingContext2D, s: VectorShape): void {
  g.save();
  g.lineJoin = 'round';
  g.lineCap = 'round';
  if (s.type === 'text') {
    g.font = fontOf(s);
    g.textBaseline = 'top';
    const lh = (s.fontSize ?? 64) * 1.2;
    (s.text ?? '').split('\n').forEach((line, i) => {
      if (s.stroke && s.strokeWidth > 0) {
        g.strokeStyle = s.stroke;
        g.lineWidth = s.strokeWidth * 2;
        g.strokeText(line, s.x, s.y + i * lh);
      }
      if (s.fill) {
        g.fillStyle = s.fill;
        g.fillText(line, s.x, s.y + i * lh);
      }
    });
    g.restore();
    return;
  }
  const p = shapePath(s);
  const open = s.type === 'line' || (s.type === 'path' && !s.closed);
  if (s.fill && !open) {
    g.fillStyle = s.fill;
    g.fill(p);
  }
  if (s.stroke && s.strokeWidth > 0) {
    g.strokeStyle = s.stroke;
    g.lineWidth = s.strokeWidth;
    g.stroke(p);
  }
  g.restore();
}

export function shapeBounds(s: VectorShape): Rect {
  if ((s.type === 'line' || s.type === 'path') && s.points && s.points.length > 0) {
    const xs = s.points.map((p) => p.x);
    const ys = s.points.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }
  return { x: Math.min(s.x, s.x + s.w), y: Math.min(s.y, s.y + s.h), w: Math.abs(s.w), h: Math.abs(s.h) };
}

/** Move by (dx, dy). */
export function translateShape(s: VectorShape, dx: number, dy: number): VectorShape {
  return { ...s, x: s.x + dx, y: s.y + dy, points: s.points?.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
}

/** Scale about an origin. */
export function scaleShape(s: VectorShape, ox: number, oy: number, kx: number, ky: number): VectorShape {
  const sc = (p: Pt): Pt => ({ x: ox + (p.x - ox) * kx, y: oy + (p.y - oy) * ky });
  const a = sc({ x: s.x, y: s.y });
  if (s.type === 'text') {
    const k = Math.max(0.05, (Math.abs(kx) + Math.abs(ky)) / 2);
    return measureText({ ...s, x: a.x, y: a.y, fontSize: Math.max(4, (s.fontSize ?? 64) * k) });
  }
  return { ...s, x: a.x, y: a.y, w: s.w * kx, h: s.h * ky, points: s.points?.map(sc) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Engine
// ─────────────────────────────────────────────────────────────────────────────

interface Stroke {
  brush: BrushSettings;
  color: string;
  target: HTMLCanvasElement;
  before: ImageData | null;
  dirty: Rect | null;
  last: Pt & { pressure: number };
  /** Where the pointer really is (the stabiliser trails it). */
  raw: Pt & { pressure: number };
  smoothed: Pt;
  carry: number;
  rand: () => number;
  drips: { x: number; y: number; size: number }[];
  smudge?: HTMLCanvasElement;
  dir: number;
  /** Mask edits: the brush hides, the eraser reveals. */
  maskMode: boolean;
}

interface Drag {
  kind: 'shape' | 'gradient' | 'move-raster' | 'move-shape' | 'scale-shape';
  start: Pt;
  current: Pt;
  shift: boolean;
  alt: boolean;
  before?: ImageData;
  origin?: HTMLCanvasElement;
  shapes?: VectorShape[];
  structure?: Structure;
  handle?: Pt;
}

export class PaintEngine {
  doc: PaintDoc;
  history = new PaintHistory();
  version = 0;
  /** Bumped only when pixels or layers change, so thumbnails don't redraw on every hover. */
  contentVersion = 0;
  activeLayerId: string;
  frame = 0;
  editMask = false;
  selectedShapeId: string | null = null;
  tool: PaintTool = 'brush';
  brush: BrushSettings;
  primary = '#1b1b1f';
  secondary = '#ffffff';
  opts: ToolOptions = {
    fillTolerance: 24,
    fillSampleAll: false,
    fillExpand: 1,
    gradientKind: 'linear',
    gradientToTransparent: false,
    shapeFill: true,
    shapeStroke: false,
    strokeWidth: 6,
    sides: 5,
    penSmooth: true,
    fontFamily: 'Inter, "Segoe UI", sans-serif',
    fontSize: 96,
    fontWeight: 800,
    symmetry: false,
    onion: true,
  };
  dirty = false;
  /** A pen path being placed. */
  penDraft: Pt[] = [];
  drag: Drag | null = null;
  private stroke: Stroke | null = null;
  private listeners = new Set<Listener>();
  private pool = new Map<string, HTMLCanvasElement>();
  private vectorCache = new Map<string, { shapes: VectorShape[]; canvas: HTMLCanvasElement }>();
  /** Shown on the canvas: the composite of the current frame. */
  display: HTMLCanvasElement;
  private displayStale = true;

  constructor(doc: PaintDoc, brush: BrushSettings) {
    this.doc = doc;
    this.brush = brush;
    this.activeLayerId = doc.layers[doc.layers.length - 1]!.id;
    this.display = makeCanvas(doc.width, doc.height);
  }

  // ── plumbing ───────────────────────────────────────────────────────────────

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Something visible changed. `content` = pixels/layers (not just a tool or a colour). */
  changed(content = true): void {
    this.version++;
    if (content) {
      this.contentVersion++;
      this.displayStale = true;
    }
    this.listeners.forEach((l) => l());
  }

  /** Redraw the canvas only (mid-stroke); no React render. */
  private repaint(): void {
    this.displayStale = true;
    this.listeners.forEach((l) => l());
  }

  get stale(): boolean {
    return this.displayStale;
  }

  replaceDoc(doc: PaintDoc): void {
    this.doc = doc;
    this.history.clear();
    this.frame = 0;
    this.editMask = false;
    this.selectedShapeId = null;
    this.penDraft = [];
    this.pool.clear();
    this.vectorCache.clear();
    this.display = makeCanvas(doc.width, doc.height);
    this.activeLayerId = doc.layers[doc.layers.length - 1]?.id ?? '';
    this.dirty = false;
    this.changed();
  }

  private scratch(name: string): HTMLCanvasElement {
    let c = this.pool.get(name);
    if (!c || c.width !== this.doc.width || c.height !== this.doc.height) {
      c = makeCanvas(this.doc.width, this.doc.height);
      this.pool.set(name, c);
    }
    return c;
  }

  get layer(): PaintLayer | undefined {
    return this.doc.layers.find((l) => l.id === this.activeLayerId);
  }

  private commit(entry: { label: string; undo: () => void; redo: () => void; key?: string } | null): void {
    if (!entry) return;
    this.history.push(entry);
    this.dirty = true;
  }

  /** Run a structural edit (layers, frames, properties) as one undo step. */
  structural(label: string, fn: () => void, key?: string): void {
    const before = snapshot(this.doc);
    const activeBefore = this.activeLayerId;
    fn();
    const after = snapshot(this.doc);
    const activeAfter = this.activeLayerId;
    this.commit({
      label,
      key,
      undo: () => {
        restore(this.doc, before);
        this.activeLayerId = this.doc.layers.some((l) => l.id === activeBefore) ? activeBefore : this.doc.layers.at(-1)?.id ?? '';
        this.frame = Math.min(this.frame, this.doc.frameCount - 1);
        this.changed();
      },
      redo: () => {
        restore(this.doc, after);
        this.activeLayerId = this.doc.layers.some((l) => l.id === activeAfter) ? activeAfter : this.doc.layers.at(-1)?.id ?? '';
        this.frame = Math.min(this.frame, this.doc.frameCount - 1);
        this.changed();
      },
    });
    this.changed();
  }

  /** A pixel edit to one canvas as one undo step. `fn` draws; the whole canvas is captured. */
  pixels(label: string, canvas: HTMLCanvasElement, fn: (g: CanvasRenderingContext2D) => void): void {
    const g = ctx2d(canvas);
    const before = g.getImageData(0, 0, canvas.width, canvas.height);
    fn(g);
    this.commit(pixelPatch(label, canvas, { x: 0, y: 0, w: canvas.width, h: canvas.height }, before, () => this.changed()));
    this.changed();
  }

  undo(): void {
    this.cancelPen();
    if (this.history.undo()) this.changed();
  }
  redo(): void {
    if (this.history.redo()) this.changed();
  }

  // ── rendering ─────────────────────────────────────────────────────────────

  private vectorCanvas(layer: PaintLayer): HTMLCanvasElement {
    const hit = this.vectorCache.get(layer.id);
    if (hit && hit.shapes === layer.shapes && hit.canvas.width === this.doc.width && hit.canvas.height === this.doc.height) return hit.canvas;
    const c = hit?.canvas.width === this.doc.width && hit.canvas.height === this.doc.height ? hit.canvas : makeCanvas(this.doc.width, this.doc.height);
    const g = ctx2d(c);
    g.clearRect(0, 0, c.width, c.height);
    for (const s of layer.shapes) drawShape(g, s);
    this.vectorCache.set(layer.id, { shapes: layer.shapes, canvas: c });
    return c;
  }

  /** The layer's own pixels at `frame`, with an in-progress stroke and its mask applied. */
  private content(layer: PaintLayer, frame: number, slot: string): HTMLCanvasElement {
    let src = layer.kind === 'vector' ? this.vectorCanvas(layer) : layer.cels[Math.min(frame, layer.cels.length - 1)]!;
    const st = this.stroke;
    const live = st && layer.id === this.activeLayerId && frame === this.frame && st.brush.mode !== 'smudge';
    if (live && st && !st.maskMode) {
      const t = this.scratch(`${slot}:s`);
      const g = ctx2d(t);
      g.clearRect(0, 0, t.width, t.height);
      g.drawImage(src, 0, 0);
      g.globalAlpha = st.brush.opacity;
      g.globalCompositeOperation = st.brush.mode === 'erase' ? 'destination-out' : layer.alphaLock ? 'source-atop' : 'source-over';
      g.drawImage(this.scratch('stroke'), 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      src = t;
    }
    let mask = layer.mask && layer.maskEnabled ? layer.mask : null;
    if (mask && live && st?.maskMode) {
      const m = this.scratch(`${slot}:m`);
      const g = ctx2d(m);
      g.clearRect(0, 0, m.width, m.height);
      g.drawImage(mask, 0, 0);
      g.globalAlpha = st.brush.opacity;
      g.globalCompositeOperation = st.brush.mode === 'erase' ? 'source-over' : 'destination-out';
      g.drawImage(this.scratch('stroke'), 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      mask = m;
    }
    if (mask) {
      const t = this.scratch(`${slot}:k`);
      const g = ctx2d(t);
      g.clearRect(0, 0, t.width, t.height);
      g.drawImage(src, 0, 0);
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(mask, 0, 0);
      g.globalCompositeOperation = 'source-over';
      src = t;
    }
    return src;
  }

  /** Composite every visible layer of `frame` onto `g` (which the caller has cleared). */
  compositeInto(g: CanvasRenderingContext2D, frame: number, withBackground: boolean, onlyRaster = false): void {
    const { doc } = this;
    if (withBackground && doc.background) {
      g.fillStyle = doc.background;
      g.fillRect(0, 0, doc.width, doc.height);
    }
    const layers = doc.layers;
    for (let i = 0; i < layers.length; i++) {
      const L = layers[i]!;
      if (L.clip && i > 0) continue; // drawn with its base
      const clipped: PaintLayer[] = [];
      for (let j = i + 1; j < layers.length && layers[j]!.clip; j++) clipped.push(layers[j]!);
      if (!L.visible || (onlyRaster && L.kind !== 'raster')) continue;
      const base = this.content(L, frame, 'base');
      const shown = clipped.filter((c) => c.visible && !(onlyRaster && c.kind !== 'raster'));
      let out: HTMLCanvasElement = base;
      if (shown.length > 0) {
        const grp = this.scratch('group');
        const gg = ctx2d(grp);
        gg.clearRect(0, 0, grp.width, grp.height);
        gg.drawImage(base, 0, 0);
        for (const C of shown) {
          const t = this.scratch('clipT');
          const tg = ctx2d(t);
          tg.clearRect(0, 0, t.width, t.height);
          tg.drawImage(this.content(C, frame, 'clip'), 0, 0);
          tg.globalCompositeOperation = 'destination-in';
          tg.drawImage(base, 0, 0);
          tg.globalCompositeOperation = 'source-over';
          gg.globalAlpha = C.opacity;
          gg.globalCompositeOperation = C.blend;
          gg.drawImage(t, 0, 0);
          gg.globalAlpha = 1;
          gg.globalCompositeOperation = 'source-over';
        }
        out = grp;
      }
      g.globalAlpha = L.opacity;
      g.globalCompositeOperation = L.blend;
      g.drawImage(out, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
    }
  }

  /** The current frame's composite, refreshed if anything changed. */
  refreshDisplay(): HTMLCanvasElement {
    if (!this.displayStale) return this.display;
    const d = this.display;
    if (d.width !== this.doc.width || d.height !== this.doc.height) {
      d.width = this.doc.width;
      d.height = this.doc.height;
    }
    const g = ctx2d(d);
    g.clearRect(0, 0, d.width, d.height);
    this.compositeInto(g, this.frame, true);
    this.displayStale = false;
    return d;
  }

  /** A tinted ghost of another frame, for onion skinning. */
  onionFrame(frame: number, tint: string): HTMLCanvasElement | null {
    if (frame < 0 || frame >= this.doc.frameCount) return null;
    const c = this.scratch(`onion:${tint}`);
    const g = ctx2d(c);
    g.clearRect(0, 0, c.width, c.height);
    this.compositeInto(g, frame, false, true);
    g.globalCompositeOperation = 'source-atop';
    g.globalAlpha = 0.55;
    g.fillStyle = tint;
    g.fillRect(0, 0, c.width, c.height);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    return c;
  }

  /** A flattened copy of `frame`. */
  flatten(frame = this.frame, withBackground = true): HTMLCanvasElement {
    const c = makeCanvas(this.doc.width, this.doc.height);
    this.compositeInto(ctx2d(c), frame, withBackground);
    return c;
  }

  /** The canvas a raster tool paints on, or why it can't. */
  paintTarget(): { canvas: HTMLCanvasElement; mask: boolean } | { error: string } {
    const L = this.layer;
    if (!L) return { error: 'Add a layer to paint on' };
    if (!L.visible) return { error: `${L.name} is hidden` };
    if (L.locked) return { error: `${L.name} is locked` };
    if (this.editMask && L.mask) return { canvas: L.mask, mask: true };
    if (L.kind !== 'raster') return { error: `${L.name} is a vector layer — rasterize it, or pick a pixel layer` };
    return { canvas: L.cels[this.frame]!, mask: false };
  }

  // ── brush strokes ─────────────────────────────────────────────────────────

  beginStroke(p: PointerSample, brush: BrushSettings, color: string): string | null {
    const target = this.paintTarget();
    if ('error' in target) return target.error;
    const g = ctx2d(target.canvas);
    const stroke: Stroke = {
      brush,
      color,
      target: target.canvas,
      before: g.getImageData(0, 0, target.canvas.width, target.canvas.height),
      dirty: null,
      last: { ...p },
      raw: { ...p },
      smoothed: { x: p.x, y: p.y },
      carry: 0,
      rand: rng(Math.floor(Math.random() * 1e9)),
      drips: [],
      dir: 0,
      maskMode: target.mask,
    };
    const sc = this.scratch('stroke');
    ctx2d(sc).clearRect(0, 0, sc.width, sc.height);
    if (brush.mode === 'smudge') {
      const r = Math.max(2, Math.ceil(brush.size / 2));
      stroke.smudge = makeCanvas(r * 2, r * 2);
      ctx2d(stroke.smudge).drawImage(target.canvas, p.x - r, p.y - r, r * 2, r * 2, 0, 0, r * 2, r * 2);
    }
    this.stroke = stroke;
    this.dab(stroke, p.x, p.y, p.pressure);
    this.repaint();
    return null;
  }

  moveStroke(samples: PointerSample[]): void {
    const st = this.stroke;
    if (!st) return;
    for (const p of samples) {
      st.raw = { ...p };
      // Lazy-mouse stabiliser: the brush trails the pointer.
      const k = 1 - Math.min(0.95, st.brush.smoothing);
      const tx = st.smoothed.x + (p.x - st.smoothed.x) * k;
      const ty = st.smoothed.y + (p.y - st.smoothed.y) * k;
      st.smoothed = { x: tx, y: ty };
      this.segment(st, tx, ty, p.pressure);
    }
    this.repaint();
  }

  private segment(st: Stroke, x: number, y: number, pressure: number): void {
    const { last, brush } = st;
    const dx = x - last.x;
    const dy = y - last.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.01) return;
    if (dist > 0.5) st.dir = Math.atan2(dy, dx);
    const sizeAt = (pr: number) => Math.max(1, brush.size * (brush.pressureSize ? brush.minSize + (1 - brush.minSize) * pr : 1));
    const step = Math.max(0.5, brush.spacing * sizeAt(Math.max(last.pressure, pressure)));
    let t = step - st.carry;
    while (t <= dist) {
      const f = t / dist;
      this.dab(st, last.x + dx * f, last.y + dy * f, last.pressure + (pressure - last.pressure) * f);
      t += step;
    }
    st.carry = dist - (t - step);
    st.last = { x, y, pressure };
  }

  private dab(st: Stroke, x: number, y: number, pressure: number): void {
    const { brush } = st;
    for (let n = 0; n < Math.max(1, brush.count); n++) {
      const r = st.rand;
      let size = brush.size * (brush.pressureSize ? brush.minSize + (1 - brush.minSize) * pressure : 1);
      size *= 1 - brush.sizeJitter * r();
      size = Math.max(1, size);
      const sx = x + (brush.scatter ? (r() - 0.5) * 2 * brush.scatter * size : 0);
      const sy = y + (brush.scatter ? (r() - 0.5) * 2 * brush.scatter * size : 0);
      let angle = (brush.angle * Math.PI) / 180 + (brush.followStroke ? st.dir : 0);
      angle += (r() - 0.5) * 2 * Math.PI * brush.angleJitter;
      let alpha = brush.flow * (brush.pressureOpacity ? Math.max(0.05, pressure) : 1);
      alpha *= 1 - brush.opacityJitter * r();
      let color = st.color;
      if (brush.colorJitter > 0) color = jitterColor(color, brush.colorJitter, r);
      const variant = Math.floor(r() * TIP_VARIANTS);
      if (brush.mode === 'smudge') this.smudgeDab(st, sx, sy, size, angle);
      else {
        this.stamp(st, sx, sy, size, angle, alpha, color, variant);
        if (this.opts.symmetry) this.stamp(st, this.doc.width - sx, sy, size, Math.PI - angle, alpha, color, variant, true);
      }
      if (brush.drips && pressure > 0.3 && r() < 0.05 * brush.flow) st.drips.push({ x: sx + (r() - 0.5) * size * 0.6, y: sy, size });
    }
  }

  private stamp(st: Stroke, x: number, y: number, size: number, angle: number, alpha: number, color: string, variant: number, mirrored = false): void {
    const g = ctx2d(this.scratch('stroke'));
    const tip = getTip(st.brush, st.maskMode ? '#000000' : color, variant);
    const { width: W, height: H } = this.doc;
    const half = size / 2;
    const offsets = this.doc.tile ? [-1, 0, 1] : [0];
    for (const ox of offsets)
      for (const oy of offsets) {
        const px = x + ox * W;
        const py = y + oy * H;
        if (px + half < 0 || py + half < 0 || px - half > W || py - half > H) continue;
        g.save();
        g.globalAlpha = Math.max(0, Math.min(1, alpha));
        g.translate(px, py);
        g.rotate(angle);
        g.scale(mirrored ? -1 : 1, st.brush.roundness);
        g.drawImage(tip, -half, -half, size, size);
        g.restore();
        st.dirty = unionCircle(st.dirty, px, py, half);
      }
  }

  private smudgeDab(st: Stroke, x: number, y: number, size: number, angle: number): void {
    const buf = st.smudge;
    if (!buf) return;
    const g = ctx2d(st.target);
    const r = buf.width / 2;
    const scale = size / buf.width;
    // The carried paint, shaped by the tip, laid down at the new spot.
    const t = this.scratch('smudgeT');
    const tg = ctx2d(t);
    tg.clearRect(0, 0, buf.width, buf.height);
    tg.drawImage(buf, 0, 0);
    tg.globalCompositeOperation = 'destination-in';
    tg.save();
    tg.translate(r, r);
    tg.rotate(angle);
    tg.scale(1, st.brush.roundness);
    tg.drawImage(getTip({ ...st.brush, mode: 'paint' }, '#000', 0), -r, -r, r * 2, r * 2);
    tg.restore();
    tg.globalCompositeOperation = 'source-over';
    g.globalAlpha = st.brush.strength;
    g.drawImage(t, 0, 0, buf.width, buf.height, x - r * scale, y - r * scale, buf.width * scale, buf.height * scale);
    g.globalAlpha = 1;
    // Pick up a little of what's here, so the colour drags and then fades.
    const bg = ctx2d(buf);
    bg.globalAlpha = 1 - st.brush.strength * 0.85;
    bg.drawImage(st.target, x - r, y - r, r * 2, r * 2, 0, 0, r * 2, r * 2);
    bg.globalAlpha = 1;
    st.dirty = unionCircle(st.dirty, x, y, Math.max(r, size / 2));
  }

  endStroke(): void {
    const st = this.stroke;
    if (!st) return;
    // Catch the stabiliser up to where the pen actually lifted.
    this.segment(st, st.raw.x, st.raw.y, st.raw.pressure);
    if (st.drips.length > 0) this.drawDrips(st);
    if (st.brush.mode !== 'smudge') {
      const g = ctx2d(st.target);
      g.globalAlpha = st.brush.opacity;
      const L = this.layer;
      g.globalCompositeOperation = st.maskMode
        ? st.brush.mode === 'erase'
          ? 'source-over'
          : 'destination-out'
        : st.brush.mode === 'erase'
          ? 'destination-out'
          : L?.alphaLock
            ? 'source-atop'
            : 'source-over';
      if (st.maskMode && st.brush.mode === 'erase') {
        // Revealing paints opaque mask: tint the stroke white-opaque first.
        const sc = ctx2d(this.scratch('stroke'));
        sc.globalCompositeOperation = 'source-in';
        sc.fillStyle = '#fff';
        sc.fillRect(0, 0, this.doc.width, this.doc.height);
        sc.globalCompositeOperation = 'source-over';
      }
      g.drawImage(this.scratch('stroke'), 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
    }
    const rect = this.doc.tile ? { x: 0, y: 0, w: this.doc.width, h: this.doc.height } : st.dirty && clampRect(st.dirty, this.doc.width, this.doc.height);
    let before: ImageData | null = null;
    if (rect && st.before) {
      // Cut the full "before" down to the touched rectangle.
      const c = makeCanvas(st.before.width, st.before.height);
      ctx2d(c).putImageData(st.before, 0, 0);
      before = ctx2d(c).getImageData(rect.x, rect.y, rect.w, rect.h);
    }
    const label = st.brush.mode === 'erase' ? 'Erase' : st.brush.mode === 'smudge' ? 'Smudge' : st.brush.name;
    this.commit(pixelPatch(label, st.target, rect || null, before, () => this.changed()));
    this.stroke = null;
    ctx2d(this.scratch('stroke')).clearRect(0, 0, this.doc.width, this.doc.height);
    this.changed();
  }

  get stroking(): boolean {
    return this.stroke !== null;
  }

  private drawDrips(st: Stroke): void {
    const g = ctx2d(this.scratch('stroke'));
    g.save();
    g.fillStyle = st.maskMode ? '#000' : st.color;
    g.strokeStyle = g.fillStyle;
    g.lineCap = 'round';
    for (const d of st.drips) {
      const w = Math.max(1.5, d.size * (0.06 + st.rand() * 0.08));
      const len = d.size * (0.6 + st.rand() * 2.8);
      g.globalAlpha = 0.85;
      g.lineWidth = w;
      g.beginPath();
      g.moveTo(d.x, d.y);
      g.lineTo(d.x + (st.rand() - 0.5) * w, d.y + len);
      g.stroke();
      g.beginPath();
      g.arc(d.x, d.y + len, w * 0.9, 0, Math.PI * 2);
      g.fill();
      st.dirty = unionCircle(st.dirty, d.x, d.y + len / 2, len / 2 + w);
    }
    g.restore();
  }

  // ── fill, gradient, picker ────────────────────────────────────────────────

  pick(x: number, y: number): string | null {
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 0 || py < 0 || px >= this.doc.width || py >= this.doc.height) return null;
    const d = ctx2d(this.refreshDisplay()).getImageData(px, py, 1, 1).data;
    if (d[3] === 0) return null;
    return rgbToHex(d[0]!, d[1]!, d[2]!);
  }

  fill(x: number, y: number, color: string): string | null {
    const target = this.paintTarget();
    if ('error' in target) return target.error;
    const { width: W, height: H } = this.doc;
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 0 || py < 0 || px >= W || py >= H) return null;
    const source = this.opts.fillSampleAll && !target.mask ? this.flatten(this.frame, false) : target.canvas;
    const src = ctx2d(source).getImageData(0, 0, W, H).data;
    const mask = floodMask(src, W, H, px, py, this.opts.fillTolerance, this.doc.tile);
    const grown = this.opts.fillExpand > 0 ? dilate(mask, W, H, this.opts.fillExpand) : mask;
    const [r, gr, bl] = hexToRgb(target.mask ? '#000000' : color);
    const out = new ImageData(W, H);
    for (let i = 0; i < grown.length; i++) {
      if (!grown[i]) continue;
      out.data[i * 4] = r;
      out.data[i * 4 + 1] = gr;
      out.data[i * 4 + 2] = bl;
      out.data[i * 4 + 3] = 255;
    }
    const t = this.scratch('fillT');
    ctx2d(t).putImageData(out, 0, 0);
    const L = this.layer;
    this.pixels('Fill', target.canvas, (g) => {
      g.globalCompositeOperation = target.mask ? 'destination-out' : L?.alphaLock ? 'source-atop' : 'source-over';
      g.drawImage(t, 0, 0);
      g.globalCompositeOperation = 'source-over';
    });
    return null;
  }

  private drawGradient(g: CanvasRenderingContext2D, a: Pt, b: Pt): void {
    const kind = this.opts.gradientKind;
    const grad =
      kind === 'radial'
        ? g.createRadialGradient(a.x, a.y, 0, a.x, a.y, Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)))
        : g.createLinearGradient(a.x, a.y, b.x, b.y);
    const [r, gg, bb] = hexToRgb(this.primary);
    grad.addColorStop(0, this.primary);
    grad.addColorStop(1, this.opts.gradientToTransparent ? `rgba(${r},${gg},${bb},0)` : this.secondary);
    g.fillStyle = grad;
    g.fillRect(0, 0, this.doc.width, this.doc.height);
  }

  // ── drag tools: shapes, gradient, move ───────────────────────────────────

  beginDrag(tool: PaintTool, p: Pt, shift: boolean, alt: boolean): string | null {
    if (tool === 'gradient') {
      const t = this.paintTarget();
      if ('error' in t) return t.error;
      this.drag = { kind: 'gradient', start: p, current: p, shift, alt };
      return null;
    }
    if (tool === 'move') {
      const L = this.layer;
      if (!L) return 'Add a layer first';
      if (L.locked) return `${L.name} is locked`;
      if (L.kind === 'vector') {
        // A handle of the selected shape scales it; a shape body moves it.
        const sel = L.shapes.find((s) => s.id === this.selectedShapeId);
        if (sel) {
          const bb = shapeBounds(sel);
          const corner = { x: bb.x + bb.w, y: bb.y + bb.h };
          if (Math.hypot(p.x - corner.x, p.y - corner.y) < this.handleRadius) {
            this.drag = { kind: 'scale-shape', start: p, current: p, shift, alt, shapes: L.shapes, structure: snapshot(this.doc), handle: { x: bb.x, y: bb.y } };
            return null;
          }
        }
        const hit = this.hitShape(L, p);
        this.selectedShapeId = hit?.id ?? null;
        this.changed(false);
        if (!hit) return null;
        this.drag = { kind: 'move-shape', start: p, current: p, shift, alt, shapes: L.shapes, structure: snapshot(this.doc) };
        return null;
      }
      const target = this.paintTarget();
      if ('error' in target) return target.error;
      const before = ctx2d(target.canvas).getImageData(0, 0, this.doc.width, this.doc.height);
      this.drag = { kind: 'move-raster', start: p, current: p, shift, alt, before, origin: cloneCanvas(target.canvas) };
      return null;
    }
    if (SHAPE_TOOLS.includes(tool)) {
      this.drag = { kind: 'shape', start: p, current: p, shift, alt };
      return null;
    }
    return null;
  }

  /** Corner handle size in document px; the view sets it from the zoom. */
  handleRadius = 12;

  moveDrag(p: Pt, shift: boolean, alt: boolean): void {
    const d = this.drag;
    if (!d) return;
    d.current = p;
    d.shift = shift;
    d.alt = alt;
    if (d.kind === 'move-raster' && d.origin) {
      const t = this.paintTarget();
      if ('error' in t) return;
      const g = ctx2d(t.canvas);
      const dx = Math.round(p.x - d.start.x);
      const dy = Math.round(p.y - d.start.y);
      g.clearRect(0, 0, this.doc.width, this.doc.height);
      const offs = this.doc.tile ? [-1, 0, 1] : [0];
      for (const ox of offs) for (const oy of offs) g.drawImage(d.origin, dx + ox * this.doc.width, dy + oy * this.doc.height);
      this.repaint();
      return;
    }
    if ((d.kind === 'move-shape' || d.kind === 'scale-shape') && d.shapes) {
      const L = this.layer;
      if (!L) return;
      const dx = p.x - d.start.x;
      const dy = p.y - d.start.y;
      L.shapes = d.shapes.map((s) => {
        if (s.id !== this.selectedShapeId) return s;
        if (d.kind === 'move-shape') return translateShape(s, dx, dy);
        const bb = shapeBounds(s);
        const ox = d.handle!.x;
        const oy = d.handle!.y;
        let kx = bb.w > 0 ? (bb.w + dx) / bb.w : 1;
        let ky = bb.h > 0 ? (bb.h + dy) / bb.h : 1;
        if (shift || s.type === 'text') kx = ky = Math.max(kx, ky);
        return scaleShape(s, ox, oy, Math.max(0.02, kx), Math.max(0.02, ky));
      });
      this.repaint();
      return;
    }
    this.changed(false);
  }

  /** The shape a drag would make right now (for the live preview). */
  draftShape(tool: PaintTool, drag: Drag | null = this.drag): VectorShape | null {
    const d = drag;
    if (!d || d.kind !== 'shape') return null;
    let { x: x0, y: y0 } = d.start;
    let w = d.current.x - x0;
    let h = d.current.y - y0;
    if (tool === 'line') {
      let end = d.current;
      if (d.shift) {
        const a = Math.round(Math.atan2(h, w) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(w, h);
        end = { x: x0 + Math.cos(a) * len, y: y0 + Math.sin(a) * len };
      }
      return this.makeShape('line', 0, 0, 0, 0, [d.start, end]);
    }
    if (d.shift) {
      const m = Math.max(Math.abs(w), Math.abs(h));
      w = Math.sign(w || 1) * m;
      h = Math.sign(h || 1) * m;
    }
    if (d.alt) {
      x0 -= w;
      y0 -= h;
      w *= 2;
      h *= 2;
    }
    return this.makeShape(tool as ShapeType, x0, y0, w, h);
  }

  makeShape(type: ShapeType, x: number, y: number, w: number, h: number, points?: Pt[]): VectorShape {
    const o = this.opts;
    const lineLike = type === 'line' || (type === 'path' && !points?.length);
    const fill = o.shapeFill && !lineLike ? this.primary : null;
    const stroke = o.shapeStroke || lineLike || !o.shapeFill ? (o.shapeFill ? this.secondary : this.primary) : null;
    return {
      id: uid('S'),
      type,
      x,
      y,
      w,
      h,
      points,
      sides: o.sides,
      fill,
      stroke,
      strokeWidth: o.strokeWidth,
      radius: 0,
    };
  }

  endDrag(tool: PaintTool): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'gradient') {
      const t = this.paintTarget();
      if ('error' in t || Math.hypot(d.current.x - d.start.x, d.current.y - d.start.y) < 2) return this.changed(false);
      const L = this.layer;
      const tmp = this.scratch('gradT');
      const tg = ctx2d(tmp);
      tg.clearRect(0, 0, tmp.width, tmp.height);
      this.drawGradient(tg, d.start, d.current);
      this.pixels('Gradient', t.canvas, (g) => {
        g.globalCompositeOperation = t.mask ? 'copy' : L?.alphaLock ? 'source-atop' : 'source-over';
        if (t.mask) {
          // On a mask, a gradient is a fade: luminance → alpha.
          const img = tg.getImageData(0, 0, tmp.width, tmp.height);
          for (let i = 0; i < img.data.length; i += 4) {
            const lum = (img.data[i]! * 0.299 + img.data[i + 1]! * 0.587 + img.data[i + 2]! * 0.114) / 255;
            img.data[i + 3] = Math.round(255 * lum * (img.data[i + 3]! / 255));
            img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
          }
          tg.putImageData(img, 0, 0);
        }
        g.drawImage(tmp, 0, 0);
        g.globalCompositeOperation = 'source-over';
      });
      return;
    }
    if (d.kind === 'move-raster' && d.before) {
      const t = this.paintTarget();
      if ('error' in t) return;
      if (d.current.x === d.start.x && d.current.y === d.start.y) return;
      this.commit(pixelPatch('Move', t.canvas, { x: 0, y: 0, w: this.doc.width, h: this.doc.height }, d.before, () => this.changed()));
      this.changed();
      return;
    }
    if ((d.kind === 'move-shape' || d.kind === 'scale-shape') && d.structure) {
      if (Math.hypot(d.current.x - d.start.x, d.current.y - d.start.y) < 0.5) return this.changed(false);
      const before = d.structure;
      const after = snapshot(this.doc);
      this.commit({
        label: d.kind === 'move-shape' ? 'Move Shape' : 'Resize Shape',
        undo: () => {
          restore(this.doc, before);
          this.changed();
        },
        redo: () => {
          restore(this.doc, after);
          this.changed();
        },
      });
      this.changed();
      return;
    }
    if (d.kind === 'shape') {
      const s = this.draftShape(tool, d);
      if (!s) return;
      const bb = shapeBounds(s);
      if (bb.w < 2 && bb.h < 2) return this.changed(false);
      this.addShape(s);
    }
  }

  private hitShape(L: PaintLayer, p: Pt): VectorShape | undefined {
    const g = ctx2d(this.scratch('hit'));
    for (let i = L.shapes.length - 1; i >= 0; i--) {
      const s = L.shapes[i]!;
      if (s.type === 'text') {
        const bb = shapeBounds(s);
        if (p.x >= bb.x && p.x <= bb.x + bb.w && p.y >= bb.y && p.y <= bb.y + bb.h) return s;
        continue;
      }
      const path = shapePath(s);
      g.lineWidth = Math.max(s.strokeWidth, this.handleRadius);
      const open = s.type === 'line' || (s.type === 'path' && !s.closed);
      if ((!open && s.fill && g.isPointInPath(path, p.x, p.y)) || g.isPointInStroke(path, p.x, p.y)) return s;
    }
    return undefined;
  }

  /** The vector layer new shapes go on: the active one, or a new one above it. */
  private vectorTarget(): PaintLayer {
    const L = this.layer;
    if (L && L.kind === 'vector' && !L.locked) return L;
    const v = newVectorLayer(`Vector ${this.doc.layers.filter((l) => l.kind === 'vector').length + 1}`);
    const at = L ? this.doc.layers.indexOf(L) + 1 : this.doc.layers.length;
    this.doc.layers.splice(at, 0, v);
    this.activeLayerId = v.id;
    return v;
  }

  addShape(s: VectorShape): void {
    this.structural(s.type === 'text' ? 'Add Text' : 'Add Shape', () => {
      const L = this.vectorTarget();
      L.shapes = [...L.shapes, s.type === 'text' ? measureText(s) : s];
      this.selectedShapeId = s.id;
    });
  }

  updateShape(id: string, patch: Partial<VectorShape>, label = 'Edit Shape', key?: string): void {
    const L = this.doc.layers.find((l) => l.shapes.some((s) => s.id === id));
    if (!L) return;
    this.structural(label, () => {
      const target = this.doc.layers.find((l) => l.id === L.id)!;
      target.shapes = target.shapes.map((s) => {
        if (s.id !== id) return s;
        const next = { ...s, ...patch };
        return next.type === 'text' ? measureText(next) : next;
      });
    }, key);
  }

  deleteShape(id: string): void {
    const L = this.doc.layers.find((l) => l.shapes.some((s) => s.id === id));
    if (!L) return;
    this.structural('Delete Shape', () => {
      const target = this.doc.layers.find((l) => l.id === L.id)!;
      target.shapes = target.shapes.filter((s) => s.id !== id);
    });
    this.selectedShapeId = null;
  }

  get selectedShape(): VectorShape | undefined {
    for (const l of this.doc.layers) {
      const s = l.shapes.find((x) => x.id === this.selectedShapeId);
      if (s) return s;
    }
    return undefined;
  }

  // ── pen tool ──────────────────────────────────────────────────────────────

  penClick(p: Pt): void {
    const first = this.penDraft[0];
    if (first && this.penDraft.length > 2 && Math.hypot(p.x - first.x, p.y - first.y) < this.handleRadius) {
      this.finishPen(true);
      return;
    }
    this.penDraft = [...this.penDraft, p];
    this.changed(false);
  }

  finishPen(closed = false): void {
    if (this.penDraft.length >= 2) {
      const s = this.makeShape('path', 0, 0, 0, 0, this.penDraft);
      const shape: VectorShape = {
        ...s,
        closed,
        smooth: this.opts.penSmooth,
        fill: closed && this.opts.shapeFill ? this.primary : null,
        stroke: !closed || this.opts.shapeStroke || !this.opts.shapeFill ? (closed && this.opts.shapeFill ? this.secondary : this.primary) : null,
      };
      this.penDraft = [];
      this.addShape(shape);
      return;
    }
    this.cancelPen();
  }

  cancelPen(): void {
    if (this.penDraft.length === 0) return;
    this.penDraft = [];
    this.changed(false);
  }

  // ── layers ────────────────────────────────────────────────────────────────

  addLayer(kind: 'raster' | 'vector' = 'raster'): void {
    this.structural(kind === 'vector' ? 'New Vector Layer' : 'New Layer', () => {
      const n = this.doc.layers.length + 1;
      const L = kind === 'vector' ? newVectorLayer(`Vector ${n}`) : newRasterLayer(this.doc, `Layer ${n}`);
      const cur = this.layer;
      const at = cur ? this.doc.layers.indexOf(cur) + 1 : this.doc.layers.length;
      this.doc.layers.splice(at, 0, L);
      this.activeLayerId = L.id;
      this.editMask = false;
    });
  }

  /** Insert a ready-made raster layer (an imported image, a generated texture). */
  insertLayer(L: PaintLayer, label: string): void {
    this.structural(label, () => {
      const cur = this.layer;
      const at = cur ? this.doc.layers.indexOf(cur) + 1 : this.doc.layers.length;
      this.doc.layers.splice(at, 0, L);
      this.activeLayerId = L.id;
      this.editMask = false;
    });
  }

  duplicateLayer(id = this.activeLayerId): void {
    const L = this.doc.layers.find((l) => l.id === id);
    if (!L) return;
    this.structural('Duplicate Layer', () => {
      const copy: PaintLayer = {
        ...L,
        id: uid('L'),
        name: `${L.name} copy`,
        cels: L.cels.map(cloneCanvas),
        mask: L.mask ? cloneCanvas(L.mask) : null,
        shapes: L.shapes.map((s) => ({ ...s, id: uid('S') })),
      };
      this.doc.layers.splice(this.doc.layers.indexOf(L) + 1, 0, copy);
      this.activeLayerId = copy.id;
    });
  }

  deleteLayer(id = this.activeLayerId): void {
    if (this.doc.layers.length <= 1) return;
    const idx = this.doc.layers.findIndex((l) => l.id === id);
    if (idx < 0) return;
    this.structural('Delete Layer', () => {
      this.doc.layers.splice(idx, 1);
      this.activeLayerId = this.doc.layers[Math.max(0, idx - 1)]!.id;
      this.editMask = false;
    });
  }

  moveLayer(id: string, toIndex: number): void {
    const from = this.doc.layers.findIndex((l) => l.id === id);
    const to = Math.max(0, Math.min(this.doc.layers.length - 1, toIndex));
    if (from < 0 || from === to) return;
    this.structural('Reorder Layers', () => {
      const [L] = this.doc.layers.splice(from, 1);
      this.doc.layers.splice(to, 0, L!);
    });
  }

  setLayer(
    id: string,
    patch: Partial<Pick<PaintLayer, 'name' | 'visible' | 'locked' | 'alphaLock' | 'clip' | 'opacity' | 'blend' | 'maskEnabled'>>,
    label = 'Layer Properties',
    key?: string,
  ): void {
    if (!this.doc.layers.some((l) => l.id === id)) return;
    this.structural(
      label,
      () => {
        const L = this.doc.layers.find((l) => l.id === id)!;
        Object.assign(L, patch);
      },
      key,
    );
  }

  /** The layer's pixels at the current frame (vector layers rendered), for thumbnails. */
  layerCanvas(L: PaintLayer): HTMLCanvasElement {
    return this.layerPixels(L, this.frame);
  }

  /** The pixels of a layer at a frame, vector layers rasterised. */
  private layerPixels(L: PaintLayer, frame: number): HTMLCanvasElement {
    return L.kind === 'vector' ? this.vectorCanvas(L) : L.cels[Math.min(frame, L.cels.length - 1)]!;
  }

  rasterize(id = this.activeLayerId): void {
    const L = this.doc.layers.find((l) => l.id === id);
    if (!L || L.kind !== 'vector') return;
    const pixels = cloneCanvas(this.vectorCanvas(L));
    this.structural('Rasterize Layer', () => {
      const T = this.doc.layers.find((l) => l.id === id)!;
      T.kind = 'raster';
      T.cels = Array.from({ length: this.doc.frameCount }, () => cloneCanvas(pixels));
      T.shapes = [];
    });
  }

  mergeDown(id = this.activeLayerId): void {
    const idx = this.doc.layers.findIndex((l) => l.id === id);
    const top = this.doc.layers[idx];
    const below = this.doc.layers[idx - 1];
    if (!top || !below) return;
    // Merge into fresh canvases (not in place) so undo is a plain structural restore.
    const merged: HTMLCanvasElement[] = [];
    for (let f = 0; f < this.doc.frameCount; f++) {
      const c = cloneCanvas(this.layerPixels(below, f));
      const g = ctx2d(c);
      if (below.mask && below.maskEnabled) {
        g.globalCompositeOperation = 'destination-in';
        g.drawImage(below.mask, 0, 0);
      }
      let src = this.layerPixels(top, f);
      if (top.mask && top.maskEnabled) {
        const t = cloneCanvas(src);
        const tg = ctx2d(t);
        tg.globalCompositeOperation = 'destination-in';
        tg.drawImage(top.mask, 0, 0);
        src = t;
      }
      if (top.clip) {
        const t = cloneCanvas(src);
        const tg = ctx2d(t);
        tg.globalCompositeOperation = 'destination-in';
        tg.drawImage(c, 0, 0);
        src = t;
      }
      g.globalCompositeOperation = top.blend;
      g.globalAlpha = top.visible ? top.opacity : 0;
      g.drawImage(src, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      merged.push(c);
    }
    this.structural('Merge Down', () => {
      const B = this.doc.layers[idx - 1]!;
      B.kind = 'raster';
      B.cels = merged;
      B.shapes = [];
      B.mask = null;
      this.doc.layers.splice(idx, 1);
      this.activeLayerId = B.id;
      this.editMask = false;
    });
  }

  clearLayer(): void {
    const L = this.layer;
    if (!L || L.locked) return;
    if (L.kind === 'vector') {
      this.structural('Clear Layer', () => {
        this.layer!.shapes = [];
      });
      return;
    }
    const t = this.paintTarget();
    if ('error' in t) return;
    this.pixels('Clear', t.canvas, (g) => {
      if (t.mask) {
        g.fillStyle = '#fff';
        g.fillRect(0, 0, this.doc.width, this.doc.height);
      } else g.clearRect(0, 0, this.doc.width, this.doc.height);
    });
  }

  fillLayer(color: string): void {
    const t = this.paintTarget();
    if ('error' in t || t.mask) return;
    const L = this.layer;
    this.pixels('Fill Layer', t.canvas, (g) => {
      if (L?.alphaLock) g.globalCompositeOperation = 'source-atop';
      g.fillStyle = color;
      g.fillRect(0, 0, this.doc.width, this.doc.height);
      g.globalCompositeOperation = 'source-over';
    });
  }

  flipLayer(horizontal: boolean): void {
    const t = this.paintTarget();
    if ('error' in t) return;
    const copy = cloneCanvas(t.canvas);
    this.pixels(horizontal ? 'Flip Horizontal' : 'Flip Vertical', t.canvas, (g) => {
      g.clearRect(0, 0, this.doc.width, this.doc.height);
      g.save();
      if (horizontal) {
        g.translate(this.doc.width, 0);
        g.scale(-1, 1);
      } else {
        g.translate(0, this.doc.height);
        g.scale(1, -1);
      }
      g.drawImage(copy, 0, 0);
      g.restore();
    });
  }

  /** Run a pixel filter over the active cel. */
  filterLayer(label: string, fn: (img: ImageData) => void): void {
    const t = this.paintTarget();
    if ('error' in t) return;
    this.pixels(label, t.canvas, (g) => {
      const img = g.getImageData(0, 0, this.doc.width, this.doc.height);
      fn(img);
      g.putImageData(img, 0, 0);
    });
  }

  addMask(): void {
    const L = this.layer;
    if (!L || L.mask) return;
    const m = makeCanvas(this.doc.width, this.doc.height);
    const g = ctx2d(m);
    g.fillStyle = '#fff';
    g.fillRect(0, 0, m.width, m.height);
    this.structural('Add Mask', () => {
      this.layer!.mask = m;
      this.layer!.maskEnabled = true;
    });
    this.editMask = true;
    this.changed(false);
  }

  deleteMask(apply: boolean): void {
    const L = this.layer;
    if (!L || !L.mask) return;
    const mask = L.mask;
    const applied =
      apply && L.kind === 'raster'
        ? L.cels.map((c) => {
            const n = cloneCanvas(c);
            const g = ctx2d(n);
            g.globalCompositeOperation = 'destination-in';
            g.drawImage(mask, 0, 0);
            return n;
          })
        : null;
    this.structural(apply ? 'Apply Mask' : 'Delete Mask', () => {
      const T = this.layer!;
      T.mask = null;
      if (applied) T.cels = applied;
    });
    this.editMask = false;
    this.changed(false);
  }

  // ── frames ────────────────────────────────────────────────────────────────

  setFrame(f: number): void {
    const next = Math.max(0, Math.min(this.doc.frameCount - 1, f));
    if (next === this.frame) return;
    this.frame = next;
    this.changed();
  }

  addFrame(duplicate: boolean): void {
    const at = this.frame + 1;
    this.structural(duplicate ? 'Duplicate Frame' : 'New Frame', () => {
      for (const L of this.doc.layers) {
        if (L.kind !== 'raster') continue;
        const src = L.cels[this.frame]!;
        L.cels.splice(at, 0, duplicate ? cloneCanvas(src) : makeCanvas(this.doc.width, this.doc.height));
      }
      this.doc.frameCount++;
    });
    this.setFrame(at);
  }

  deleteFrame(): void {
    if (this.doc.frameCount <= 1) return;
    const at = this.frame;
    this.structural('Delete Frame', () => {
      for (const L of this.doc.layers) if (L.kind === 'raster') L.cels.splice(at, 1);
      this.doc.frameCount--;
      this.frame = Math.min(at, this.doc.frameCount - 1);
    });
  }

  moveFrame(delta: -1 | 1): void {
    const from = this.frame;
    const to = from + delta;
    if (to < 0 || to >= this.doc.frameCount) return;
    this.structural('Move Frame', () => {
      for (const L of this.doc.layers) {
        if (L.kind !== 'raster') continue;
        const [c] = L.cels.splice(from, 1);
        L.cels.splice(to, 0, c!);
      }
    });
    this.setFrame(to);
  }

  setDocProps(patch: Partial<Pick<PaintDoc, 'fps' | 'background' | 'tile' | 'name'>>, label: string, key?: string): void {
    if (patch.name !== undefined) {
      this.doc.name = patch.name;
      this.dirty = true;
      this.changed(false);
      return;
    }
    this.structural(label, () => Object.assign(this.doc, patch), key);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Pixel helpers
// ─────────────────────────────────────────────────────────────────────────────

function jitterColor(hex: string, amount: number, r: () => number): string {
  const [R, G, B] = hexToRgb(hex);
  const k = (r() - 0.5) * 2 * amount * 255;
  const hueShift = (r() - 0.5) * amount * 120;
  return rgbToHex(R + k + hueShift, G + k, B + k - hueShift);
}

/** Pixels connected to (sx, sy) whose colour is within `tol` of the seed's. */
export function floodMask(src: Uint8ClampedArray, W: number, H: number, sx: number, sy: number, tol: number, wrap: boolean): Uint8Array {
  const mask = new Uint8Array(W * H);
  const i0 = (sy * W + sx) * 4;
  const sr = src[i0]!;
  const sg = src[i0 + 1]!;
  const sb = src[i0 + 2]!;
  const sa = src[i0 + 3]!;
  const t = tol * 4;
  const match = (i: number) => {
    const p = i * 4;
    return Math.abs(src[p]! - sr) + Math.abs(src[p + 1]! - sg) + Math.abs(src[p + 2]! - sb) + Math.abs(src[p + 3]! - sa) <= t;
  };
  const stack = [sy * W + sx];
  while (stack.length) {
    const i = stack.pop()!;
    if (mask[i] || !match(i)) continue;
    // Scanline: run left and right, then queue the rows above and below.
    const y = Math.floor(i / W);
    let l = i % W;
    let r = l;
    while (l > 0 && !mask[y * W + l - 1] && match(y * W + l - 1)) l--;
    while (r < W - 1 && !mask[y * W + r + 1] && match(y * W + r + 1)) r++;
    for (let x = l; x <= r; x++) {
      mask[y * W + x] = 1;
      const up = y > 0 ? y - 1 : wrap ? H - 1 : -1;
      const dn = y < H - 1 ? y + 1 : wrap ? 0 : -1;
      if (up >= 0 && !mask[up * W + x]) stack.push(up * W + x);
      if (dn >= 0 && !mask[dn * W + x]) stack.push(dn * W + x);
    }
    if (wrap) {
      if (l === 0 && !mask[y * W + W - 1]) stack.push(y * W + W - 1);
      if (r === W - 1 && !mask[y * W]) stack.push(y * W);
    }
  }
  return mask;
}

/** Grow a mask by `n` pixels, so a fill tucks under anti-aliased line edges. */
export function dilate(mask: Uint8Array, W: number, H: number, n: number): Uint8Array {
  let cur = mask;
  for (let k = 0; k < n; k++) {
    const next = new Uint8Array(cur);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (cur[i]) continue;
        if ((x > 0 && cur[i - 1]) || (x < W - 1 && cur[i + 1]) || (y > 0 && cur[i - W]) || (y < H - 1 && cur[i + W])) next[i] = 1;
      }
    cur = next;
  }
  return cur;
}
