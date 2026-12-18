/**
 * The Paint Studio document: layers of pixels or vector shapes, optionally over several animation
 * frames, plus the undo history that edits it.
 *
 * Unlike the video project or the photo document, a painting IS its pixels, so the layers hold
 * real canvases. That is why history stores pixel PATCHES (only the rectangle a stroke touched)
 * and structural snapshots (layer lists without copying canvases) rather than whole documents.
 *
 * Animation is frame-by-frame: each raster layer has one canvas ("cel") per frame. Vector layers
 * are shared by every frame — they are the backgrounds, frames and lettering an animation reuses.
 */

export type PaintBlend =
  | 'source-over'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export const BLEND_OPTIONS: readonly { value: PaintBlend; label: string }[] = [
  { value: 'source-over', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'darken', label: 'Darken' },
  { value: 'lighten', label: 'Lighten' },
  { value: 'color-dodge', label: 'Color Dodge' },
  { value: 'color-burn', label: 'Color Burn' },
  { value: 'hard-light', label: 'Hard Light' },
  { value: 'soft-light', label: 'Soft Light' },
  { value: 'difference', label: 'Difference' },
  { value: 'exclusion', label: 'Exclusion' },
  { value: 'hue', label: 'Hue' },
  { value: 'saturation', label: 'Saturation' },
  { value: 'color', label: 'Color' },
  { value: 'luminosity', label: 'Luminosity' },
];

export type ShapeType = 'rect' | 'ellipse' | 'line' | 'polygon' | 'star' | 'path' | 'text';

export interface Pt {
  x: number;
  y: number;
}

/** A vector shape, in document pixels. Treated as immutable: edits replace the object. */
export interface VectorShape {
  id: string;
  type: ShapeType;
  /** Bounding box (rect, ellipse, polygon, star, text anchor). Lines and paths use `points`. */
  x: number;
  y: number;
  w: number;
  h: number;
  points?: Pt[];
  closed?: boolean;
  /** Paths: draw through the points as a smooth curve rather than straight segments. */
  smooth?: boolean;
  sides?: number;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
  radius?: number;
  text?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
}

export type LayerKind = 'raster' | 'vector';

export interface PaintLayer {
  id: string;
  name: string;
  kind: LayerKind;
  visible: boolean;
  locked: boolean;
  /** Paint only where the layer already has pixels. */
  alphaLock: boolean;
  /** Clip to the nearest non-clipped layer below (shows only where it has pixels). */
  clip: boolean;
  opacity: number;
  blend: PaintBlend;
  /** Raster: one canvas per animation frame. Vector: empty. */
  cels: HTMLCanvasElement[];
  /** Raster/vector: alpha = visibility. Null when the layer has no mask. */
  mask: HTMLCanvasElement | null;
  maskEnabled: boolean;
  shapes: VectorShape[];
}

export interface PaintDoc {
  name: string;
  width: number;
  height: number;
  /** Paper colour, or null for a transparent canvas. */
  background: string | null;
  /** Bottom → top. */
  layers: PaintLayer[];
  frameCount: number;
  fps: number;
  /** Seamless mode: strokes wrap around the edges and the view shows neighbouring tiles. */
  tile: boolean;
}

let seq = 0;
export const uid = (p: string): string => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const g = c.getContext('2d', { willReadFrequently: false });
  if (!g) throw new Error('2D canvas unavailable');
  return g;
}

export function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = makeCanvas(src.width, src.height);
  ctx2d(c).drawImage(src, 0, 0);
  return c;
}

export function newRasterLayer(doc: Pick<PaintDoc, 'width' | 'height' | 'frameCount'>, name: string): PaintLayer {
  return {
    id: uid('L'),
    name,
    kind: 'raster',
    visible: true,
    locked: false,
    alphaLock: false,
    clip: false,
    opacity: 1,
    blend: 'source-over',
    cels: Array.from({ length: doc.frameCount }, () => makeCanvas(doc.width, doc.height)),
    mask: null,
    maskEnabled: true,
    shapes: [],
  };
}

export function newVectorLayer(name: string): PaintLayer {
  return {
    id: uid('L'),
    name,
    kind: 'vector',
    visible: true,
    locked: false,
    alphaLock: false,
    clip: false,
    opacity: 1,
    blend: 'source-over',
    cels: [],
    mask: null,
    maskEnabled: true,
    shapes: [],
  };
}

export interface CanvasPreset {
  id: string;
  label: string;
  group: string;
  width: number;
  height: number;
  background: string | null;
  tile?: boolean;
  frames?: number;
  hint?: string;
}

export const CANVAS_PRESETS: readonly CanvasPreset[] = [
  { id: 'square', label: 'Square', group: 'Art', width: 2048, height: 2048, background: '#ffffff' },
  { id: 'hd', label: 'Landscape HD', group: 'Art', width: 1920, height: 1080, background: '#ffffff' },
  { id: '4k', label: '4K UHD', group: 'Art', width: 3840, height: 2160, background: '#ffffff' },
  { id: 'a4', label: 'A4 · 300 dpi', group: 'Print', width: 2480, height: 3508, background: '#ffffff' },
  { id: 'comic', label: 'Comic page', group: 'Print', width: 1988, height: 3056, background: '#ffffff' },
  { id: 'poster', label: 'Poster 18×24', group: 'Print', width: 2700, height: 3600, background: '#ffffff' },
  { id: 'tex1k', label: 'Texture 1K', group: 'Game & 3D', width: 1024, height: 1024, background: '#808080', tile: true, hint: 'Seamless' },
  { id: 'tex2k', label: 'Texture 2K', group: 'Game & 3D', width: 2048, height: 2048, background: '#808080', tile: true, hint: 'Seamless' },
  { id: 'tex4k', label: 'Texture 4K', group: 'Game & 3D', width: 4096, height: 4096, background: '#808080', tile: true, hint: 'Seamless' },
  { id: 'decal', label: 'Decal / Graffiti', group: 'Game & 3D', width: 1024, height: 1024, background: null, hint: 'Transparent' },
  { id: 'sign', label: 'Sign', group: 'Game & 3D', width: 2048, height: 1024, background: null, hint: 'Transparent' },
  { id: 'sprite', label: 'Sprite animation', group: 'Animation', width: 512, height: 512, background: null, frames: 8, hint: '8 frames' },
  { id: 'anim-hd', label: 'Animation HD', group: 'Animation', width: 1280, height: 720, background: '#ffffff', frames: 12, hint: '12 frames' },
];

export const MAX_SIDE = 8192;

export function createDoc(opts: {
  name?: string;
  width: number;
  height: number;
  background: string | null;
  tile?: boolean;
  frames?: number;
}): PaintDoc {
  const width = Math.min(MAX_SIDE, Math.max(16, Math.round(opts.width)));
  const height = Math.min(MAX_SIDE, Math.max(16, Math.round(opts.height)));
  const doc: PaintDoc = {
    name: opts.name ?? 'Untitled Painting',
    width,
    height,
    background: opts.background,
    layers: [],
    frameCount: Math.max(1, opts.frames ?? 1),
    fps: 12,
    tile: !!opts.tile,
  };
  doc.layers.push(newRasterLayer(doc, opts.background === null ? 'Layer 1' : 'Sketch'));
  return doc;
}

// ─────────────────────────────────────────────────────────────────────────────
// History
// ─────────────────────────────────────────────────────────────────────────────

export interface HistoryEntry {
  label: string;
  undo: () => void;
  redo: () => void;
  /** Consecutive entries with the same key merge into one step (slider drags). */
  key?: string;
}

/** A layer list frozen in time: property copies, sharing the (separately patched) canvases. */
export interface Structure {
  layers: PaintLayer[];
  frameCount: number;
  background: string | null;
  fps: number;
  tile: boolean;
}

const copyLayer = (l: PaintLayer): PaintLayer => ({ ...l, cels: [...l.cels], shapes: [...l.shapes] });

export function snapshot(doc: PaintDoc): Structure {
  return {
    layers: doc.layers.map(copyLayer),
    frameCount: doc.frameCount,
    background: doc.background,
    fps: doc.fps,
    tile: doc.tile,
  };
}

export function restore(doc: PaintDoc, s: Structure): void {
  doc.layers = s.layers.map(copyLayer);
  doc.frameCount = s.frameCount;
  doc.background = s.background;
  doc.fps = s.fps;
  doc.tile = s.tile;
}

export class PaintHistory {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  constructor(private readonly limit = 60) {}

  push(e: HistoryEntry): void {
    const top = this.undoStack[this.undoStack.length - 1];
    if (e.key && top?.key === e.key && this.redoStack.length === 0) {
      top.redo = e.redo;
      return;
    }
    this.undoStack.push(e);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }
  undo(): string | null {
    const e = this.undoStack.pop();
    if (!e) return null;
    e.undo();
    this.redoStack.push(e);
    return e.label;
  }
  redo(): string | null {
    const e = this.redoStack.pop();
    if (!e) return null;
    e.redo();
    this.undoStack.push(e);
    return e.label;
  }
  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }
  get labels(): string[] {
    return this.undoStack.map((e) => e.label);
  }
  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Grow `r` to include a circle; returns a new rect. */
export function unionCircle(r: Rect | null, x: number, y: number, rad: number): Rect {
  const x0 = Math.floor(x - rad - 2);
  const y0 = Math.floor(y - rad - 2);
  const x1 = Math.ceil(x + rad + 2);
  const y1 = Math.ceil(y + rad + 2);
  if (!r) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const nx = Math.min(r.x, x0);
  const ny = Math.min(r.y, y0);
  return { x: nx, y: ny, w: Math.max(r.x + r.w, x1) - nx, h: Math.max(r.y + r.h, y1) - ny };
}

export function clampRect(r: Rect, w: number, h: number): Rect | null {
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  const x1 = Math.min(w, r.x + r.w);
  const y1 = Math.min(h, r.y + r.h);
  return x1 > x && y1 > y ? { x, y, w: x1 - x, h: y1 - y } : null;
}

/** Captures a region of a canvas so a pixel edit can be undone and redone. */
export function pixelPatch(
  label: string,
  canvas: HTMLCanvasElement,
  rect: Rect | null,
  before: ImageData | null,
  onChange: () => void,
): HistoryEntry | null {
  if (!rect || !before) return null;
  const after = ctx2d(canvas).getImageData(rect.x, rect.y, rect.w, rect.h);
  return {
    label,
    undo: () => {
      ctx2d(canvas).putImageData(before, rect.x, rect.y);
      onChange();
    },
    redo: () => {
      ctx2d(canvas).putImageData(after, rect.x, rect.y);
      onChange();
    },
  };
}

export function hexToRgb(hex: string): [number, number, number, number] {
  let h = hex.replace('#', '');
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return [n(0) || 0, n(2) || 0, n(4) || 0, h.length >= 8 ? n(6) : 255];
}

export const rgbToHex = (r: number, g: number, b: number): string =>
  '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
