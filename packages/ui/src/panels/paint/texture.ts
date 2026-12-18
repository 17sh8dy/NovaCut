/**
 * Texture Creator: seamless procedural materials and PBR map baking.
 *
 * Every generator here is periodic — its noise lattice wraps at the tile edge — so the output
 * tiles with no seam by construction, not by blending the edges afterwards. "Make Seamless" is the
 * separate repair for something that was painted or imported without that guarantee.
 *
 * PBR maps are derived from the painting the way most texture tools bootstrap them: height from
 * luminance, normal from the height's slope (wrapping at the edges so the normal map tiles too),
 * roughness and ambient occlusion from height and its local contrast.
 */

import { rng } from './brushes.js';
import { ctx2d, hexToRgb, makeCanvas } from './model.js';

// ── Periodic value noise ─────────────────────────────────────────────────────

class TileNoise {
  private table: Float32Array;
  constructor(seed: number, private readonly size = 256) {
    const r = rng(seed);
    this.table = new Float32Array(size * size);
    for (let i = 0; i < this.table.length; i++) this.table[i] = r();
  }
  /** Value noise at (x, y) in lattice units, repeating every `period` cells. */
  at(x: number, y: number, period: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const p = Math.max(1, Math.min(this.size, period));
    const m = (v: number) => ((v % p) + p) % p;
    const v = (a: number, b: number) => this.table[m(b) * this.size + m(a)]!;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = v(xi, yi) + (v(xi + 1, yi) - v(xi, yi)) * sx;
    const b = v(xi, yi + 1) + (v(xi + 1, yi + 1) - v(xi, yi + 1)) * sx;
    return a + (b - a) * sy;
  }
  /** Fractal sum; each octave doubles the period, so it stays tileable. */
  fbm(u: number, v: number, cells: number, octaves: number, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let c = cells;
    for (let o = 0; o < octaves; o++) {
      sum += this.at(u * c, v * c, c) * amp;
      norm += amp;
      amp *= gain;
      c *= 2;
    }
    return sum / norm;
  }
}

export type TextureKind =
  | 'clouds'
  | 'noise'
  | 'marble'
  | 'wood'
  | 'bricks'
  | 'tiles'
  | 'rock'
  | 'sand'
  | 'grass'
  | 'concrete'
  | 'rust'
  | 'brushed-metal'
  | 'fabric'
  | 'grunge';

export const TEXTURE_KINDS: readonly { id: TextureKind; label: string; a: string; b: string }[] = [
  { id: 'rock', label: 'Rock', a: '#4a4640', b: '#9a9286' },
  { id: 'grass', label: 'Grass', a: '#2f4a1d', b: '#7fa542' },
  { id: 'sand', label: 'Sand', a: '#b8995e', b: '#e7d3a1' },
  { id: 'concrete', label: 'Concrete', a: '#6d6c69', b: '#b4b2ad' },
  { id: 'bricks', label: 'Bricks', a: '#7a3424', b: '#c9c2b4' },
  { id: 'tiles', label: 'Tiles', a: '#e9e6df', b: '#8a8680' },
  { id: 'wood', label: 'Wood', a: '#5a3519', b: '#b07a43' },
  { id: 'marble', label: 'Marble', a: '#e8e6e2', b: '#5f6670' },
  { id: 'rust', label: 'Rusty Metal', a: '#5e2a12', b: '#9aa0a6' },
  { id: 'brushed-metal', label: 'Brushed Metal', a: '#7b8087', b: '#d5d9de' },
  { id: 'fabric', label: 'Fabric', a: '#2b3f66', b: '#4f6aa0' },
  { id: 'grunge', label: 'Grunge', a: '#1e1d1b', b: '#8c877d' },
  { id: 'clouds', label: 'Clouds', a: '#3f6fb5', b: '#ffffff' },
  { id: 'noise', label: 'Noise', a: '#000000', b: '#ffffff' },
];

export interface TextureParams {
  kind: TextureKind;
  width: number;
  height: number;
  /** Feature count across the tile, 1..32. */
  scale: number;
  seed: number;
  colorA: string;
  colorB: string;
  /** 0..1 contrast of the pattern. */
  contrast: number;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const fract = (v: number) => v - Math.floor(v);

/** Render a seamless texture. Heavy: a 2K texture is a few hundred ms. */
export function generateTexture(p: TextureParams): HTMLCanvasElement {
  const { width: W, height: H } = p;
  const n = new TileNoise(p.seed);
  const n2 = new TileNoise(p.seed + 101);
  const A = hexToRgb(p.colorA);
  const B = hexToRgb(p.colorB);
  const img = new ImageData(W, H);
  const d = img.data;
  const s = Math.max(1, Math.round(p.scale));
  const rows = Math.max(2, Math.round(s * 1.5));
  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      let t: number;
      let shade = 1; // multiplies the result (mortar, grooves)
      switch (p.kind) {
        case 'clouds':
          t = n.fbm(u, v, s, 6);
          break;
        case 'noise':
          t = n.fbm(u, v, s * 16, 2, 0.7);
          break;
        case 'marble': {
          const turb = n.fbm(u, v, s, 5);
          t = 0.5 + 0.5 * Math.sin((u * s + turb * 4) * Math.PI * 2);
          t = Math.pow(t, 3);
          break;
        }
        case 'wood': {
          const w = n.fbm(u, v, Math.max(1, Math.round(s / 2)), 3);
          const ring = fract((v * s * 2 + w * 3) * 1);
          t = 0.35 * ring + 0.65 * n2.fbm(u, v, s * 8, 3) * 0.5 + 0.2;
          t = clamp01(t + 0.25 * Math.sin(ring * Math.PI));
          break;
        }
        case 'bricks':
        case 'tiles': {
          const bricks = p.kind === 'bricks';
          const cols = bricks ? s : s;
          const rCount = bricks ? rows : s;
          const row = Math.floor(v * rCount);
          const off = bricks && row % 2 === 1 ? 0.5 : 0;
          const cu = fract(u * cols + off);
          const cv = fract(v * rCount);
          const gap = bricks ? 0.05 : 0.03;
          const gu = gap * (bricks ? 1 : 1);
          const gv = gap * (bricks ? cols / rCount : 1) * (bricks ? 1.6 : 1);
          const edge = Math.min(cu, 1 - cu) / gu;
          const edgeV = Math.min(cv, 1 - cv) / gv;
          const m = clamp01(Math.min(edge, edgeV));
          // Wrap the column so the brick at the right edge is the same brick as at the left.
          const col = ((Math.floor(u * cols + off) % cols) + cols) % cols;
          const cell = col + row * 131;
          const per = (n2.at(cell % 255, (row * 7) % 255, 255) - 0.5) * 0.35;
          const grain = n.fbm(u, v, s * 6, 4) - 0.5;
          if (bricks) t = m < 0.6 ? 1 : clamp01(0.1 + per + grain * 0.3);
          else t = m < 0.6 ? 1 : clamp01(0.05 + grain * 0.15 + per * 0.3);
          shade = m < 0.6 ? 0.75 + 0.25 * (m / 0.6) : 1;
          break;
        }
        case 'rock': {
          const base = n.fbm(u, v, s, 6, 0.55);
          const cracks = Math.abs(n2.fbm(u, v, s * 2, 4) - 0.5) * 2;
          t = clamp01(base * 1.2 - 0.1);
          shade = cracks < 0.05 ? 0.55 + cracks * 9 : 1;
          break;
        }
        case 'sand': {
          const dune = 0.5 + 0.5 * Math.sin((v * s + n.fbm(u, v, Math.max(1, Math.round(s / 2)), 3) * 2) * Math.PI * 2);
          t = clamp01(dune * 0.5 + n2.fbm(u, v, s * 24, 2) * 0.5);
          break;
        }
        case 'grass': {
          const blades = n2.fbm(u * 1, v * 1, s * 20, 2, 0.6);
          t = clamp01(n.fbm(u, v, s, 4) * 0.6 + blades * 0.6 - 0.1);
          break;
        }
        case 'concrete': {
          const spots = n2.fbm(u, v, s * 16, 2);
          t = clamp01(n.fbm(u, v, s, 5) * 0.7 + 0.15 + (spots > 0.72 ? -0.35 : 0));
          break;
        }
        case 'rust': {
          const r = n.fbm(u, v, s, 6);
          t = r > 0.52 ? 0 : clamp01(0.7 + (n2.fbm(u, v, s * 8, 3) - 0.5) * 0.4);
          break;
        }
        case 'brushed-metal': {
          t = clamp01(0.5 + (n.fbm(u * 1, v, s * 32, 3) - 0.5) * 0.8 + (n2.at(u * 2, v * H * 0.5, Math.round(H * 0.5)) - 0.5) * 0.5);
          break;
        }
        case 'fabric': {
          const wx = Math.sin(u * s * 32 * Math.PI * 2);
          const wy = Math.sin(v * s * 32 * Math.PI * 2);
          const over = (Math.floor(u * s * 32) + Math.floor(v * s * 32)) % 2 === 0;
          t = clamp01(0.5 + (over ? wx : wy) * 0.25 + (n.fbm(u, v, s * 4, 3) - 0.5) * 0.4);
          break;
        }
        case 'grunge':
        default: {
          const g = n.fbm(u, v, s, 6, 0.6);
          const sc = n2.fbm(u, v, s * 8, 3);
          t = clamp01((g - 0.45) * 3) * 0.8 + (sc > 0.7 ? 0.25 : 0);
          break;
        }
      }
      t = clamp01(0.5 + (t - 0.5) * (0.4 + p.contrast * 1.6));
      const i = (y * W + x) * 4;
      d[i] = mix(A[0], B[0], t) * shade;
      d[i + 1] = mix(A[1], B[1], t) * shade;
      d[i + 2] = mix(A[2], B[2], t) * shade;
      d[i + 3] = 255;
    }
  }
  const c = makeCanvas(W, H);
  ctx2d(c).putImageData(img, 0, 0);
  return c;
}

/** Shift by half the tile, wrapping — the standard way to look at (and paint over) the seams. */
export function offsetHalf(src: HTMLCanvasElement): HTMLCanvasElement {
  const { width: W, height: H } = src;
  const c = makeCanvas(W, H);
  const g = ctx2d(c);
  const hx = Math.floor(W / 2);
  const hy = Math.floor(H / 2);
  for (const ox of [-1, 0]) for (const oy of [-1, 0]) g.drawImage(src, hx + ox * W, hy + oy * H);
  return c;
}

function shifted(src: HTMLCanvasElement, dx: number, dy: number): HTMLCanvasElement {
  const { width: W, height: H } = src;
  const c = makeCanvas(W, H);
  const g = ctx2d(c);
  for (const ox of [-1, 0, 1]) for (const oy of [-1, 0, 1]) g.drawImage(src, dx + ox * W, dy + oy * H);
  return c;
}

/**
 * One axis of the seam repair: lay the image over a copy of itself shifted half a tile along that
 * axis, fully opaque in the middle and fading to nothing at the two edges. The edges then come from
 * the shifted copy, whose edges are the original's continuous middle; the shifted copy's own seam
 * sits in the middle, where the original covers it.
 */
function blendAxis(src: HTMLCanvasElement, horizontal: boolean, blend: number): HTMLCanvasElement {
  const { width: W, height: H } = src;
  const out = shifted(src, horizontal ? Math.floor(W / 2) : 0, horizontal ? 0 : Math.floor(H / 2));
  const over = makeCanvas(W, H);
  const og = ctx2d(over);
  og.drawImage(src, 0, 0);
  const grad = horizontal ? og.createLinearGradient(0, 0, W, 0) : og.createLinearGradient(0, 0, 0, H);
  const b = Math.max(0.02, Math.min(0.49, blend));
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(b, 'rgba(0,0,0,1)');
  grad.addColorStop(1 - b, 'rgba(0,0,0,1)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  og.globalCompositeOperation = 'destination-in';
  og.fillStyle = grad;
  og.fillRect(0, 0, W, H);
  ctx2d(out).drawImage(over, 0, 0);
  return out;
}

/**
 * Make an image tile, one axis at a time. Blending each axis on its own (rather than one 2D mask)
 * is what keeps the shifted copies' seams from showing through near the borders: after the
 * horizontal pass the image already wraps left↔right, and the vertical pass only mixes rows, so
 * it cannot break that.
 */
export function makeSeamless(src: HTMLCanvasElement, blend = 0.25): HTMLCanvasElement {
  return blendAxis(blendAxis(src, true, blend), false, blend);
}

// ── PBR ──────────────────────────────────────────────────────────────────────

export interface PbrParams {
  /** Normal map steepness, 0.5..20. */
  normalStrength: number;
  /** DirectX normals flip green. */
  directX: boolean;
  invertHeight: boolean;
  /** Height blur radius in px before deriving normals (smooths paint noise). */
  heightBlur: number;
  roughnessBase: number;
  roughnessContrast: number;
  /** 0..1 */
  metallic: number;
  aoStrength: number;
  /** Wrap at the edges (seamless textures). */
  tile: boolean;
}

export const DEFAULT_PBR: PbrParams = {
  normalStrength: 4,
  directX: false,
  invertHeight: false,
  heightBlur: 1,
  roughnessBase: 0.7,
  roughnessContrast: 0.5,
  metallic: 0,
  aoStrength: 0.6,
  tile: true,
};

export interface PbrMaps {
  basecolor: HTMLCanvasElement;
  height: HTMLCanvasElement;
  normal: HTMLCanvasElement;
  roughness: HTMLCanvasElement;
  ao: HTMLCanvasElement;
  metallic: HTMLCanvasElement;
}

function blurred(src: HTMLCanvasElement, radius: number, tile: boolean): HTMLCanvasElement {
  if (radius <= 0) return src;
  const { width: W, height: H } = src;
  // Blur a 3×3 tiling and keep the middle, so the blur wraps for seamless textures.
  const big = makeCanvas(tile ? W * 3 : W, tile ? H * 3 : H);
  const bg = ctx2d(big);
  bg.filter = `blur(${radius}px)`;
  if (tile) for (let ox = 0; ox < 3; ox++) for (let oy = 0; oy < 3; oy++) bg.drawImage(src, ox * W, oy * H);
  else bg.drawImage(src, 0, 0);
  const out = makeCanvas(W, H);
  ctx2d(out).drawImage(big, tile ? W : 0, tile ? H : 0, W, H, 0, 0, W, H);
  return out;
}

export function bakePbr(albedo: HTMLCanvasElement, p: PbrParams): PbrMaps {
  const { width: W, height: H } = albedo;
  const src = ctx2d(albedo).getImageData(0, 0, W, H).data;
  const heights = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const l = (src[i * 4]! * 0.299 + src[i * 4 + 1]! * 0.587 + src[i * 4 + 2]! * 0.114) / 255;
    const a = src[i * 4 + 3]! / 255;
    const h = l * a;
    heights[i] = p.invertHeight ? 1 - h : h;
  }
  const toCanvas = (fill: (i: number, d: Uint8ClampedArray) => void): HTMLCanvasElement => {
    const img = new ImageData(W, H);
    for (let i = 0; i < W * H; i++) fill(i, img.data);
    const c = makeCanvas(W, H);
    ctx2d(c).putImageData(img, 0, 0);
    return c;
  };
  const gray = (v: number, i: number, d: Uint8ClampedArray) => {
    const b = Math.round(clamp01(v) * 255);
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = b;
    d[i * 4 + 3] = 255;
  };
  const heightRaw = toCanvas((i, d) => gray(heights[i]!, i, d));
  const height = blurred(heightRaw, p.heightBlur, p.tile);
  const hd = ctx2d(height).getImageData(0, 0, W, H).data;
  const h = (x: number, y: number): number => {
    if (p.tile) {
      x = ((x % W) + W) % W;
      y = ((y % H) + H) % H;
    } else {
      x = Math.max(0, Math.min(W - 1, x));
      y = Math.max(0, Math.min(H - 1, y));
    }
    return hd[(y * W + x) * 4]! / 255;
  };
  const normal = toCanvas((i, d) => {
    const x = i % W;
    const y = (i - x) / W;
    // Sobel.
    const dx =
      h(x + 1, y - 1) + 2 * h(x + 1, y) + h(x + 1, y + 1) - (h(x - 1, y - 1) + 2 * h(x - 1, y) + h(x - 1, y + 1));
    const dy =
      h(x - 1, y + 1) + 2 * h(x, y + 1) + h(x + 1, y + 1) - (h(x - 1, y - 1) + 2 * h(x, y - 1) + h(x + 1, y - 1));
    let nx = -dx * p.normalStrength;
    let ny = (p.directX ? dy : -dy) * p.normalStrength;
    let nz = 1;
    const len = Math.hypot(nx, ny, nz);
    nx /= len;
    ny /= len;
    nz /= len;
    d[i * 4] = Math.round((nx * 0.5 + 0.5) * 255);
    d[i * 4 + 1] = Math.round((ny * 0.5 + 0.5) * 255);
    d[i * 4 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
    d[i * 4 + 3] = 255;
  });
  // AO: how far below its blurred surroundings each point sits.
  const wide = ctx2d(blurred(height, Math.max(4, Math.round(Math.min(W, H) / 64)), p.tile)).getImageData(0, 0, W, H).data;
  const ao = toCanvas((i, d) => {
    const cavity = (wide[i * 4]! - hd[i * 4]!) / 255;
    gray(1 - Math.max(0, cavity) * 4 * p.aoStrength, i, d);
  });
  const roughness = toCanvas((i, d) => gray(p.roughnessBase + (0.5 - hd[i * 4]! / 255) * p.roughnessContrast, i, d));
  const metallic = toCanvas((i, d) => gray(p.metallic, i, d));
  const basecolor = makeCanvas(W, H);
  ctx2d(basecolor).drawImage(albedo, 0, 0);
  return { basecolor, height, normal, roughness, ao, metallic };
}
