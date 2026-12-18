/**
 * Brushes: a preset is a tip shape plus dynamics. A stroke is a run of stamps of the tip, placed
 * every `spacing × size` along the pointer's path, each one sized, rotated, scattered and faded
 * by the brush's settings and the pen's pressure.
 *
 * Tips are drawn procedurally into small greyscale canvases (alpha = coverage) and cached per
 * colour, so a stamp is one `drawImage` — fast enough for 4K canvases without a GPU path of our
 * own. Grainy tips come in several random variants, picked per stamp, so a pencil line reads as
 * texture rather than as one bitmap repeated.
 */

import { ctx2d, makeCanvas } from './model.js';

export type TipKind =
  | 'round'
  | 'square'
  | 'pencil'
  | 'chalk'
  | 'bristle'
  | 'spray'
  | 'watercolor'
  | 'splatter'
  | 'leaf'
  | 'star'
  | 'grass'
  | 'custom';

export type BrushMode = 'paint' | 'erase' | 'smudge';

export interface BrushSettings {
  id: string;
  name: string;
  category: string;
  tip: TipKind;
  mode: BrushMode;
  /** Diameter in document pixels. */
  size: number;
  /** 0..1, stroke opacity (a stroke never builds past this). */
  opacity: number;
  /** 0..1, per-stamp alpha: how fast paint builds within one stroke. */
  flow: number;
  /** Fraction of the size between stamps. */
  spacing: number;
  /** 0..1, edge sharpness of round tips. */
  hardness: number;
  /** 0.05..1, squash of the tip. */
  roundness: number;
  /** Degrees. */
  angle: number;
  /** Turn the tip to follow the stroke direction. */
  followStroke: boolean;
  /** 0..1 dynamics. */
  sizeJitter: number;
  angleJitter: number;
  opacityJitter: number;
  /** Fraction of size each stamp may wander off the path. */
  scatter: number;
  /** Stamps per dab. */
  count: number;
  /** Pen pressure → size / opacity. */
  pressureSize: boolean;
  pressureOpacity: boolean;
  /** Smallest size at zero pressure, fraction of size. */
  minSize: number;
  /** 0..1 lazy-mouse stabiliser. */
  smoothing: number;
  /** Graffiti: paint runs down from heavy spots. */
  drips: boolean;
  /** Each stamp's hue/lightness wanders a little (oils, foliage). */
  colorJitter: number;
  /** Smudge strength 0..1. */
  strength: number;
  /** A data URL for a 'custom' tip. */
  customTip?: string;
}

const base: Omit<BrushSettings, 'id' | 'name' | 'category' | 'tip'> = {
  mode: 'paint',
  size: 24,
  opacity: 1,
  flow: 1,
  spacing: 0.12,
  hardness: 0.8,
  roundness: 1,
  angle: 0,
  followStroke: false,
  sizeJitter: 0,
  angleJitter: 0,
  opacityJitter: 0,
  scatter: 0,
  count: 1,
  pressureSize: true,
  pressureOpacity: false,
  minSize: 0.2,
  smoothing: 0.25,
  drips: false,
  colorJitter: 0,
  strength: 0.6,
};

const b = (p: Partial<BrushSettings> & Pick<BrushSettings, 'id' | 'name' | 'category' | 'tip'>): BrushSettings => ({ ...base, ...p });

export const BRUSH_PRESETS: readonly BrushSettings[] = [
  // Sketch
  b({ id: 'pencil-hb', name: 'Pencil HB', category: 'Sketch', tip: 'pencil', size: 5, flow: 0.7, spacing: 0.15, hardness: 0.9, pressureOpacity: true, minSize: 0.6, smoothing: 0.15 }),
  b({ id: 'pencil-6b', name: 'Pencil 6B', category: 'Sketch', tip: 'pencil', size: 12, flow: 0.55, spacing: 0.12, pressureOpacity: true, minSize: 0.5 }),
  b({ id: 'charcoal', name: 'Charcoal', category: 'Sketch', tip: 'chalk', size: 30, flow: 0.6, spacing: 0.1, angleJitter: 1, pressureOpacity: true, minSize: 0.5 }),
  b({ id: 'pastel', name: 'Soft Pastel', category: 'Sketch', tip: 'chalk', size: 48, flow: 0.45, spacing: 0.08, angleJitter: 1, roundness: 0.7, pressureOpacity: true }),
  // Ink
  b({ id: 'fineliner', name: 'Fineliner', category: 'Ink', tip: 'round', size: 4, hardness: 1, spacing: 0.05, pressureSize: false, smoothing: 0.4 }),
  b({ id: 'brush-pen', name: 'Brush Pen', category: 'Ink', tip: 'round', size: 18, hardness: 0.95, spacing: 0.04, minSize: 0.05, smoothing: 0.5 }),
  b({ id: 'calligraphy', name: 'Calligraphy', category: 'Ink', tip: 'round', size: 26, hardness: 1, roundness: 0.18, angle: 40, spacing: 0.03, minSize: 0.4, smoothing: 0.45 }),
  b({ id: 'ink-wash', name: 'Ink Wash', category: 'Ink', tip: 'watercolor', size: 70, flow: 0.12, opacity: 0.8, spacing: 0.1, hardness: 0.3, pressureOpacity: true }),
  // Paint
  b({ id: 'oil', name: 'Oil Bristle', category: 'Paint', tip: 'bristle', size: 40, flow: 0.9, spacing: 0.06, followStroke: true, colorJitter: 0.04, minSize: 0.6 }),
  b({ id: 'acrylic-flat', name: 'Acrylic Flat', category: 'Paint', tip: 'bristle', size: 56, flow: 0.8, roundness: 0.35, spacing: 0.05, followStroke: true, minSize: 0.7 }),
  b({ id: 'gouache', name: 'Gouache', category: 'Paint', tip: 'chalk', size: 44, flow: 0.85, spacing: 0.06, hardness: 0.9, colorJitter: 0.02, minSize: 0.6 }),
  b({ id: 'palette-knife', name: 'Palette Knife', category: 'Paint', tip: 'square', size: 50, roundness: 0.25, flow: 1, spacing: 0.04, followStroke: true, minSize: 0.8 }),
  // Watercolor
  b({ id: 'wc-round', name: 'Wet Round', category: 'Watercolor', tip: 'watercolor', size: 60, flow: 0.18, opacity: 0.75, spacing: 0.1, hardness: 0.4, angleJitter: 1, pressureOpacity: true }),
  b({ id: 'wc-wash', name: 'Flat Wash', category: 'Watercolor', tip: 'watercolor', size: 160, flow: 0.08, opacity: 0.6, spacing: 0.08, angleJitter: 1 }),
  b({ id: 'wc-bloom', name: 'Bloom', category: 'Watercolor', tip: 'watercolor', size: 90, flow: 0.14, opacity: 0.7, spacing: 0.25, sizeJitter: 0.5, scatter: 0.3, angleJitter: 1 }),
  // Airbrush & markers
  b({ id: 'air-soft', name: 'Soft Airbrush', category: 'Airbrush', tip: 'round', size: 120, hardness: 0, flow: 0.08, spacing: 0.08, pressureSize: false, pressureOpacity: true }),
  b({ id: 'air-hard', name: 'Hard Airbrush', category: 'Airbrush', tip: 'round', size: 40, hardness: 0.7, flow: 0.15, spacing: 0.08, pressureSize: false, pressureOpacity: true }),
  b({ id: 'marker', name: 'Marker', category: 'Airbrush', tip: 'round', size: 22, hardness: 0.85, opacity: 0.7, spacing: 0.04, pressureSize: false }),
  b({ id: 'highlighter', name: 'Highlighter', category: 'Airbrush', tip: 'square', size: 30, roundness: 0.4, angle: 90, opacity: 0.4, spacing: 0.04, pressureSize: false }),
  // Graffiti
  b({ id: 'spray', name: 'Spray Can', category: 'Graffiti', tip: 'spray', size: 70, flow: 0.35, spacing: 0.06, angleJitter: 1, pressureSize: false, pressureOpacity: true }),
  b({ id: 'fat-cap', name: 'Fat Cap + Drips', category: 'Graffiti', tip: 'spray', size: 110, flow: 0.5, spacing: 0.05, angleJitter: 1, pressureSize: false, drips: true }),
  b({ id: 'skinny-cap', name: 'Skinny Cap', category: 'Graffiti', tip: 'round', size: 14, hardness: 0.55, flow: 0.7, spacing: 0.05, pressureSize: false, drips: true }),
  b({ id: 'splatter', name: 'Splatter', category: 'Graffiti', tip: 'splatter', size: 140, spacing: 0.9, sizeJitter: 0.6, angleJitter: 1, scatter: 0.5, pressureSize: false }),
  // Texture & scatter
  b({ id: 'grunge', name: 'Grunge', category: 'Texture', tip: 'chalk', size: 160, flow: 0.4, spacing: 0.35, sizeJitter: 0.4, angleJitter: 1, scatter: 0.4, opacityJitter: 0.5, pressureSize: false }),
  b({ id: 'rock', name: 'Rock & Dirt', category: 'Texture', tip: 'splatter', size: 60, flow: 0.6, spacing: 0.3, sizeJitter: 0.7, angleJitter: 1, scatter: 1.2, count: 3, colorJitter: 0.08, pressureSize: false }),
  b({ id: 'grass', name: 'Grass Tufts', category: 'Texture', tip: 'grass', size: 70, spacing: 0.35, sizeJitter: 0.5, angleJitter: 0.08, scatter: 0.8, count: 2, colorJitter: 0.1, pressureSize: false }),
  b({ id: 'leaves', name: 'Leaves', category: 'Texture', tip: 'leaf', size: 40, spacing: 0.6, sizeJitter: 0.6, angleJitter: 1, scatter: 1.5, count: 3, colorJitter: 0.12, pressureSize: false }),
  b({ id: 'stars', name: 'Stars', category: 'Texture', tip: 'star', size: 26, spacing: 1.2, sizeJitter: 0.8, angleJitter: 1, scatter: 2, count: 2, opacityJitter: 0.6, pressureSize: false }),
  // Erasers & smudge
  b({ id: 'eraser-hard', name: 'Hard Eraser', category: 'Eraser', tip: 'round', mode: 'erase', size: 30, hardness: 1, spacing: 0.05, pressureSize: false }),
  b({ id: 'eraser-soft', name: 'Soft Eraser', category: 'Eraser', tip: 'round', mode: 'erase', size: 90, hardness: 0, flow: 0.3, spacing: 0.08, pressureSize: false, pressureOpacity: true }),
  b({ id: 'eraser-grain', name: 'Textured Eraser', category: 'Eraser', tip: 'chalk', mode: 'erase', size: 50, flow: 0.6, spacing: 0.1, angleJitter: 1 }),
  b({ id: 'smudge', name: 'Smudge', category: 'Smudge', tip: 'round', mode: 'smudge', size: 40, hardness: 0.3, spacing: 0.08, strength: 0.7 }),
  b({ id: 'blender', name: 'Bristle Blender', category: 'Smudge', tip: 'bristle', mode: 'smudge', size: 50, spacing: 0.06, strength: 0.55, followStroke: true }),
];

export const BRUSH_CATEGORIES = [...new Set(BRUSH_PRESETS.map((p) => p.category))];

// ── Custom brushes (kept on this machine) ─────────────────────────────────────

const CUSTOM_KEY = 'novacut.paint.customBrushes';

export function loadCustomBrushes(): BrushSettings[] {
  try {
    const raw = localStorage.getItem(CUSTOM_KEY);
    const list = raw ? (JSON.parse(raw) as BrushSettings[]) : [];
    return Array.isArray(list) ? list.map((x) => ({ ...base, ...x, category: 'My Brushes' })) : [];
  } catch {
    return [];
  }
}

export function saveCustomBrushes(list: BrushSettings[]): void {
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(list));
  } catch {
    /* storage full: the brush still works for this session */
  }
}

// ── Tips ─────────────────────────────────────────────────────────────────────

const TIP = 128;
const VARIANTS = 4;

/** Deterministic PRNG so a tip variant is the same every time it is built. */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000) / 1_000_000;
  };
}

function drawTip(kind: TipKind, hardness: number, variant: number, custom?: HTMLImageElement | null): HTMLCanvasElement {
  const c = makeCanvas(TIP, TIP);
  const g = ctx2d(c);
  const r = TIP / 2;
  const rand = rng(1013 * (variant + 1) + kind.length * 7919);
  g.fillStyle = '#fff';
  g.strokeStyle = '#fff';
  const radial = (inner: number, alpha = 1) => {
    const grad = g.createRadialGradient(r, r, r * inner, r, r, r);
    grad.addColorStop(0, `rgba(255,255,255,${alpha})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(r, r, r, 0, Math.PI * 2);
    g.fill();
  };
  const grain = (amount: number) => {
    const img = g.getImageData(0, 0, TIP, TIP);
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = img.data[i]! * (1 - amount + amount * rand() * rand() * 2.2);
    g.putImageData(img, 0, 0);
  };
  switch (kind) {
    case 'round':
      radial(Math.min(0.999, hardness * 0.98));
      break;
    case 'square':
      g.fillRect(0, 0, TIP, TIP);
      break;
    case 'pencil':
      radial(0.75);
      grain(0.85);
      break;
    case 'chalk': {
      radial(Math.min(0.95, 0.4 + hardness * 0.5));
      // Ragged edge: bite pieces out of the rim.
      g.globalCompositeOperation = 'destination-out';
      for (let i = 0; i < 40; i++) {
        const a = rand() * Math.PI * 2;
        const d = r * (0.75 + rand() * 0.35);
        g.beginPath();
        g.arc(r + Math.cos(a) * d, r + Math.sin(a) * d, r * (0.05 + rand() * 0.15), 0, Math.PI * 2);
        g.fill();
      }
      g.globalCompositeOperation = 'source-over';
      grain(0.7);
      break;
    }
    case 'bristle': {
      // Hairs across the tip, each a soft line of its own load of paint.
      for (let i = 0; i < 46; i++) {
        const y = r + (rand() - 0.5) * TIP * 0.9;
        const x = r + (rand() - 0.5) * TIP * 0.25;
        const len = TIP * (0.15 + rand() * 0.2);
        g.globalAlpha = 0.35 + rand() * 0.65;
        g.lineWidth = 1 + rand() * 3.5;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(x - len / 2, y);
        g.lineTo(x + len / 2, y);
        g.stroke();
      }
      g.globalAlpha = 1;
      break;
    }
    case 'spray': {
      for (let i = 0; i < 900; i++) {
        const a = rand() * Math.PI * 2;
        const d = Math.sqrt(-2 * Math.log(1 - rand() * 0.999)) * r * 0.33; // gaussian falloff
        if (d > r) continue;
        g.globalAlpha = 0.4 + rand() * 0.6;
        g.fillRect(r + Math.cos(a) * d, r + Math.sin(a) * d, 1 + rand() * 1.4, 1 + rand() * 1.4);
      }
      g.globalAlpha = 1;
      break;
    }
    case 'watercolor': {
      // Irregular blob, pale centre, darker pooled rim — the wet-edge look.
      const pts = 24;
      const path = new Path2D();
      for (let i = 0; i <= pts; i++) {
        const a = (i / pts) * Math.PI * 2;
        const d = r * (0.72 + rand() * 0.26);
        const x = r + Math.cos(a) * d;
        const y = r + Math.sin(a) * d;
        if (i === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
      g.globalAlpha = 0.55;
      g.fill(path);
      g.globalAlpha = 0.9;
      g.lineWidth = 3 + rand() * 3;
      g.filter = 'blur(1.5px)';
      g.stroke(path);
      g.filter = 'none';
      g.globalAlpha = 1;
      grain(0.25);
      break;
    }
    case 'splatter': {
      for (let i = 0; i < 26; i++) {
        const a = rand() * Math.PI * 2;
        const d = rand() * r * 0.85;
        const s = r * (0.03 + rand() * rand() * 0.22);
        g.beginPath();
        g.arc(r + Math.cos(a) * d, r + Math.sin(a) * d, s, 0, Math.PI * 2);
        g.fill();
      }
      break;
    }
    case 'leaf': {
      g.beginPath();
      g.moveTo(r, 6);
      g.quadraticCurveTo(TIP - 14, r, r, TIP - 6);
      g.quadraticCurveTo(14, r, r, 6);
      g.fill();
      g.globalCompositeOperation = 'destination-out';
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(r, 14);
      g.lineTo(r, TIP - 12);
      g.stroke();
      g.globalCompositeOperation = 'source-over';
      break;
    }
    case 'star': {
      g.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const d = i % 2 === 0 ? r * 0.95 : r * 0.4;
        g.lineTo(r + Math.cos(a) * d, r + Math.sin(a) * d);
      }
      g.closePath();
      g.fill();
      break;
    }
    case 'grass': {
      g.lineCap = 'round';
      for (let i = 0; i < 9; i++) {
        const x = r + (rand() - 0.5) * TIP * 0.6;
        const h = TIP * (0.45 + rand() * 0.5);
        const bend = (rand() - 0.5) * TIP * 0.35;
        g.lineWidth = 2 + rand() * 3;
        g.globalAlpha = 0.6 + rand() * 0.4;
        g.beginPath();
        g.moveTo(x, TIP - 2);
        g.quadraticCurveTo(x + bend * 0.3, TIP - h * 0.6, x + bend, TIP - h);
        g.stroke();
      }
      g.globalAlpha = 1;
      break;
    }
    case 'custom': {
      if (custom) {
        g.drawImage(custom, 0, 0, TIP, TIP);
        // Luminance → alpha: dark marks paint, white paper doesn't (and transparent PNGs keep theirs).
        const img = g.getImageData(0, 0, TIP, TIP);
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          const lum = (d[i]! * 0.299 + d[i + 1]! * 0.587 + d[i + 2]! * 0.114) / 255;
          d[i + 3] = d[i + 3]! * (1 - lum);
          d[i] = d[i + 1] = d[i + 2] = 255;
        }
        g.putImageData(img, 0, 0);
      } else radial(0.5);
      break;
    }
  }
  return c;
}

const customImages = new Map<string, HTMLImageElement>();

/** Loads a custom tip image; resolves when it can be stamped. */
export function loadCustomTip(url: string): Promise<void> {
  if (customImages.has(url)) return Promise.resolve();
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      customImages.set(url, img);
      tipCache.clear();
      resolve();
    };
    img.onerror = () => resolve();
    img.src = url;
  });
}

const tipCache = new Map<string, HTMLCanvasElement>();

/** A tip variant tinted to `color`, ready to stamp. */
export function getTip(brush: BrushSettings, color: string, variant: number): HTMLCanvasElement {
  const v = brush.tip === 'round' || brush.tip === 'square' ? 0 : variant % VARIANTS;
  const hard = Math.round(brush.hardness * 20);
  const key = `${brush.tip}|${hard}|${v}|${color}|${brush.customTip ?? ''}`;
  let tip = tipCache.get(key);
  if (!tip) {
    const shape = drawTip(brush.tip, hard / 20, v, brush.customTip ? customImages.get(brush.customTip) : null);
    const g = ctx2d(shape);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = color;
    g.fillRect(0, 0, TIP, TIP);
    tip = shape;
    if (tipCache.size > 400) tipCache.clear();
    tipCache.set(key, tip);
  }
  return tip;
}

export const TIP_VARIANTS = VARIANTS;

/** Small preview of a brush's stroke, for the brush list. */
export function brushPreview(brush: BrushSettings, w: number, h: number, color: string): HTMLCanvasElement {
  const c = makeCanvas(w, h);
  const g = ctx2d(c);
  const size = Math.min(h * 0.7, Math.max(4, brush.size * 0.5));
  const steps = 60;
  const rand = rng(77);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = 8 + t * (w - 16);
    const y = h / 2 + Math.sin(t * Math.PI * 2) * h * 0.18;
    const p = Math.sin(t * Math.PI);
    const s = brush.pressureSize ? size * (brush.minSize + (1 - brush.minSize) * p) : size;
    const tip = getTip(brush.mode === 'erase' || brush.mode === 'smudge' ? { ...brush } : brush, color, Math.floor(rand() * 4));
    g.globalAlpha = Math.min(1, brush.flow * 1.6) * (brush.pressureOpacity ? 0.3 + 0.7 * p : 1);
    g.save();
    g.translate(x, y);
    g.rotate(((brush.angle + brush.angleJitter * 360 * rand()) * Math.PI) / 180);
    g.scale(1, brush.roundness);
    g.drawImage(tip, -s / 2, -s / 2, s, s);
    g.restore();
  }
  return c;
}
