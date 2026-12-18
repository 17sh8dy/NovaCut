/**
 * Getting paintings in and out: the layered project file, OpenRaster for other paint apps,
 * PNG/JPEG/WebP, SVG for the vector layers, PBR map sets, and animation as GIF, WebM, a sprite
 * sheet or a PNG sequence.
 *
 * Several outputs are many files at once (a PBR set, a frame sequence, a layered project), so
 * they go out as one ZIP — one save dialog, not six. The ZIP writer stores without compression:
 * PNGs are already compressed, and it keeps this a few dozen lines with no dependency.
 */

import { drawShape } from './engine.js';
import type { PaintEngine } from './engine.js';
import { ctx2d, makeCanvas, uid, type PaintBlend, type PaintDoc, type PaintLayer, type VectorShape } from './model.js';

// ── download ─────────────────────────────────────────────────────────────────

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const safeName = (s: string): string => s.replace(/[\\/:*?"<>|]+/g, '').trim() || 'painting';

export function canvasBlob(c: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), type, quality));
}

// ── ZIP (store) ──────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

type Bytes = Uint8Array<ArrayBuffer>;

export async function zip(files: { name: string; data: Blob | Bytes | string }[]): Promise<Blob> {
  const enc = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: Bytes[] = [];
  let offset = 0;
  for (const f of files) {
    const data: Bytes =
      typeof f.data === 'string' ? enc.encode(f.data) : f.data instanceof Uint8Array ? f.data : new Uint8Array(await f.data.arrayBuffer());
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(local.buffer, name, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true);
    cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    const entry = new Uint8Array(46 + name.length);
    entry.set(new Uint8Array(cen.buffer), 0);
    entry.set(name, 46);
    central.push(entry);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, e) => n + e.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

/** Reads a stored (uncompressed) ZIP — the kind `zip()` writes. */
export async function unzip(blob: Blob): Promise<Map<string, Bytes>> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer);
  const out = new Map<string, Bytes>();
  const dec = new TextDecoder();
  let p = 0;
  while (p + 30 <= buf.length && dv.getUint32(p, true) === 0x04034b50) {
    const method = dv.getUint16(p + 8, true);
    const size = dv.getUint32(p + 18, true);
    const nameLen = dv.getUint16(p + 26, true);
    const extraLen = dv.getUint16(p + 28, true);
    const name = dec.decode(buf.subarray(p + 30, p + 30 + nameLen));
    const start = p + 30 + nameLen + extraLen;
    if (method !== 0) throw new Error('This project file is compressed in a way Nova Cut does not read.');
    out.set(name, buf.subarray(start, start + size));
    p = start + size;
  }
  return out;
}

function loadImage(src: Blob | string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = typeof src === 'string' ? src : URL.createObjectURL(src);
    img.onload = () => {
      if (typeof src !== 'string') URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => reject(new Error('image decode failed'));
    img.src = url;
  });
}

export async function imageToCanvas(src: Blob | string, w?: number, h?: number): Promise<HTMLCanvasElement> {
  const img = await loadImage(src);
  const c = makeCanvas(w ?? img.naturalWidth, h ?? img.naturalHeight);
  ctx2d(c).drawImage(img, 0, 0);
  return c;
}

// ── Project file (.novapaint) ───────────────────────────────────────────────

interface LayerJson {
  id: string;
  name: string;
  kind: PaintLayer['kind'];
  visible: boolean;
  locked: boolean;
  alphaLock: boolean;
  clip: boolean;
  opacity: number;
  blend: PaintBlend;
  maskEnabled: boolean;
  hasMask: boolean;
  shapes: VectorShape[];
}

interface ProjectJson {
  format: 'nova-paint';
  version: 1;
  name: string;
  width: number;
  height: number;
  background: string | null;
  frameCount: number;
  fps: number;
  tile: boolean;
  layers: LayerJson[];
}

export async function saveProject(doc: PaintDoc): Promise<Blob> {
  const files: { name: string; data: Blob | string }[] = [];
  const json: ProjectJson = {
    format: 'nova-paint',
    version: 1,
    name: doc.name,
    width: doc.width,
    height: doc.height,
    background: doc.background,
    frameCount: doc.frameCount,
    fps: doc.fps,
    tile: doc.tile,
    layers: doc.layers.map((l) => ({
      id: l.id,
      name: l.name,
      kind: l.kind,
      visible: l.visible,
      locked: l.locked,
      alphaLock: l.alphaLock,
      clip: l.clip,
      opacity: l.opacity,
      blend: l.blend,
      maskEnabled: l.maskEnabled,
      hasMask: !!l.mask,
      shapes: l.shapes,
    })),
  };
  files.push({ name: 'document.json', data: JSON.stringify(json, null, 1) });
  for (const l of doc.layers) {
    for (let f = 0; f < l.cels.length; f++) files.push({ name: `layers/${l.id}/${f}.png`, data: await canvasBlob(l.cels[f]!) });
    if (l.mask) files.push({ name: `layers/${l.id}/mask.png`, data: await canvasBlob(l.mask) });
  }
  return zip(files);
}

export async function loadProject(blob: Blob): Promise<PaintDoc> {
  const entries = await unzip(blob);
  const raw = entries.get('document.json');
  if (!raw) throw new Error('Not a Nova paint project.');
  const json = JSON.parse(new TextDecoder().decode(raw)) as ProjectJson;
  if (json.format !== 'nova-paint') throw new Error('Not a Nova paint project.');
  const png = async (path: string): Promise<HTMLCanvasElement> => {
    const c = makeCanvas(json.width, json.height);
    const data = entries.get(path);
    if (data) ctx2d(c).drawImage(await loadImage(new Blob([data], { type: 'image/png' })), 0, 0);
    return c;
  };
  const layers: PaintLayer[] = [];
  for (const l of json.layers) {
    const cels: HTMLCanvasElement[] = [];
    if (l.kind === 'raster') for (let f = 0; f < json.frameCount; f++) cels.push(await png(`layers/${l.id}/${f}.png`));
    layers.push({
      id: l.id || uid('L'),
      name: l.name,
      kind: l.kind,
      visible: l.visible,
      locked: l.locked,
      alphaLock: l.alphaLock,
      clip: l.clip,
      opacity: l.opacity,
      blend: l.blend,
      maskEnabled: l.maskEnabled,
      mask: l.hasMask ? await png(`layers/${l.id}/mask.png`) : null,
      cels,
      shapes: l.shapes ?? [],
    });
  }
  return {
    name: json.name,
    width: json.width,
    height: json.height,
    background: json.background,
    frameCount: json.frameCount,
    fps: json.fps,
    tile: json.tile,
    layers,
  };
}

// ── OpenRaster (.ora): layered files for Krita, GIMP, MyPaint ───────────────

const ORA_OP: Partial<Record<PaintBlend, string>> = {
  'source-over': 'svg:src-over',
  multiply: 'svg:multiply',
  screen: 'svg:screen',
  overlay: 'svg:overlay',
  darken: 'svg:darken',
  lighten: 'svg:lighten',
  'color-dodge': 'svg:color-dodge',
  'color-burn': 'svg:color-burn',
  'hard-light': 'svg:hard-light',
  'soft-light': 'svg:soft-light',
  difference: 'svg:difference',
  exclusion: 'svg:exclusion',
  hue: 'svg:hue',
  saturation: 'svg:saturation',
  color: 'svg:color',
  luminosity: 'svg:luminosity',
};

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

export async function exportOra(engine: PaintEngine): Promise<Blob> {
  const { doc } = engine;
  const files: { name: string; data: Blob | string }[] = [{ name: 'mimetype', data: 'image/openraster' }];
  const stack: string[] = [];
  // OpenRaster lists layers top-first.
  const ordered = [...doc.layers].reverse();
  for (let i = 0; i < ordered.length; i++) {
    const l = ordered[i]!;
    const c = makeCanvas(doc.width, doc.height);
    const g = ctx2d(c);
    if (l.kind === 'vector') for (const s of l.shapes) drawShape(g, s);
    else g.drawImage(l.cels[engine.frame]!, 0, 0);
    if (l.mask && l.maskEnabled) {
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(l.mask, 0, 0);
    }
    const path = `data/layer${i}.png`;
    files.push({ name: path, data: await canvasBlob(c) });
    stack.push(
      `<layer name="${xml(l.name)}" src="${path}" opacity="${l.opacity.toFixed(3)}" visibility="${l.visible ? 'visible' : 'hidden'}" composite-op="${ORA_OP[l.blend] ?? 'svg:src-over'}" x="0" y="0"/>`,
    );
  }
  if (doc.background) {
    const bg = makeCanvas(doc.width, doc.height);
    const g = ctx2d(bg);
    g.fillStyle = doc.background;
    g.fillRect(0, 0, bg.width, bg.height);
    files.push({ name: 'data/background.png', data: await canvasBlob(bg) });
    stack.push(`<layer name="Background" src="data/background.png" opacity="1" visibility="visible" x="0" y="0"/>`);
  }
  files.push({
    name: 'stack.xml',
    data: `<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.5" w="${doc.width}" h="${doc.height}"><stack>${stack.join('')}</stack></image>`,
  });
  const flat = engine.flatten();
  files.push({ name: 'mergedimage.png', data: await canvasBlob(flat) });
  const thumb = makeCanvas(Math.min(256, doc.width), Math.min(256, doc.height));
  const k = Math.min(256 / doc.width, 256 / doc.height, 1);
  thumb.width = Math.max(1, Math.round(doc.width * k));
  thumb.height = Math.max(1, Math.round(doc.height * k));
  ctx2d(thumb).drawImage(flat, 0, 0, thumb.width, thumb.height);
  files.push({ name: 'Thumbnails/thumbnail.png', data: await canvasBlob(thumb) });
  return zip(files);
}

// ── SVG ──────────────────────────────────────────────────────────────────────

function shapeSvg(s: VectorShape): string {
  const fill = s.fill ?? 'none';
  const stroke = s.stroke && s.strokeWidth > 0 ? ` stroke="${s.stroke}" stroke-width="${s.strokeWidth}" stroke-linejoin="round" stroke-linecap="round"` : '';
  const f = (n: number) => +n.toFixed(2);
  switch (s.type) {
    case 'rect':
      return `<rect x="${f(Math.min(s.x, s.x + s.w))}" y="${f(Math.min(s.y, s.y + s.h))}" width="${f(Math.abs(s.w))}" height="${f(Math.abs(s.h))}" rx="${s.radius ?? 0}" fill="${fill}"${stroke}/>`;
    case 'ellipse':
      return `<ellipse cx="${f(s.x + s.w / 2)}" cy="${f(s.y + s.h / 2)}" rx="${f(Math.abs(s.w / 2))}" ry="${f(Math.abs(s.h / 2))}" fill="${fill}"${stroke}/>`;
    case 'text': {
      const lh = (s.fontSize ?? 64) * 1.2;
      const lines = (s.text ?? '')
        .split('\n')
        .map((l, i) => `<tspan x="${f(s.x)}" y="${f(s.y + i * lh + (s.fontSize ?? 64) * 0.9)}">${xml(l)}</tspan>`)
        .join('');
      return `<text font-family="${xml(s.fontFamily ?? 'sans-serif')}" font-size="${s.fontSize}" font-weight="${s.fontWeight ?? 700}" fill="${fill}"${stroke ? stroke.replace(/stroke-width="([\d.]+)"/, (_, w: string) => `stroke-width="${+w * 2}" paint-order="stroke"`) : ''}>${lines}</text>`;
    }
    default: {
      // Polygons, stars, lines and paths: sample the Path2D the canvas uses, via its points.
      const pts = shapePoints(s);
      const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${f(p.x)} ${f(p.y)}`).join(' ') + (s.closed || s.type === 'polygon' || s.type === 'star' ? ' Z' : '');
      const open = s.type === 'line' || (s.type === 'path' && !s.closed);
      return `<path d="${d}" fill="${open ? 'none' : fill}"${stroke}/>`;
    }
  }
}

function shapePoints(s: VectorShape): { x: number; y: number }[] {
  if (s.type === 'polygon' || s.type === 'star') {
    const n = Math.max(3, s.sides ?? 5);
    const count = s.type === 'star' ? n * 2 : n;
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    return Array.from({ length: count }, (_, i) => {
      const a = -Math.PI / 2 + (i * Math.PI * 2) / count;
      const k = s.type === 'star' && i % 2 === 1 ? 0.45 : 1;
      return { x: cx + Math.cos(a) * (s.w / 2) * k, y: cy + Math.sin(a) * (s.h / 2) * k };
    });
  }
  const pts = s.points ?? [];
  if (!s.smooth || pts.length < 3) return pts;
  // Densify the Catmull-Rom curve so the SVG matches the canvas.
  const out: { x: number; y: number }[] = [];
  const n = pts.length;
  const at = (i: number) => (s.closed ? pts[(i + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!);
  const segs = s.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    for (let k = 0; k < 12; k++) {
      const t = k / 12;
      const t2 = t * t;
      const t3 = t2 * t;
      const c = (a: number, b: number, cc: number, d: number) => 0.5 * (2 * b + (-a + cc) * t + (2 * a - 5 * b + 4 * cc - d) * t2 + (-a + 3 * b - 3 * cc + d) * t3);
      out.push({ x: c(p0.x, p1.x, p2.x, p3.x), y: c(p0.y, p1.y, p2.y, p3.y) });
    }
  }
  if (!s.closed) out.push(pts[n - 1]!);
  return out;
}

/** Vector layers as real SVG shapes; pixel layers embedded as images, so nothing is lost. */
export async function exportSvg(engine: PaintEngine): Promise<Blob> {
  const { doc } = engine;
  const parts: string[] = [];
  if (doc.background) parts.push(`<rect width="100%" height="100%" fill="${doc.background}"/>`);
  for (const l of doc.layers) {
    if (!l.visible) continue;
    const style = ` opacity="${l.opacity}"${l.blend !== 'source-over' ? ` style="mix-blend-mode:${l.blend}"` : ''}`;
    if (l.kind === 'vector') parts.push(`<g id="${xml(l.name)}"${style}>${l.shapes.map(shapeSvg).join('')}</g>`);
    else {
      const url = l.cels[engine.frame]!.toDataURL('image/png');
      parts.push(`<image id="${xml(l.name)}" width="${doc.width}" height="${doc.height}" href="${url}"${style}/>`);
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${doc.width}" height="${doc.height}" viewBox="0 0 ${doc.width} ${doc.height}">${parts.join('')}</svg>`;
  return new Blob([svg], { type: 'image/svg+xml' });
}

// ── Animation ────────────────────────────────────────────────────────────────

export function scaledFrames(engine: PaintEngine, scale: number, background: boolean): HTMLCanvasElement[] {
  const { doc } = engine;
  const w = Math.max(1, Math.round(doc.width * scale));
  const h = Math.max(1, Math.round(doc.height * scale));
  return Array.from({ length: doc.frameCount }, (_, f) => {
    const flat = engine.flatten(f, background);
    if (scale === 1) return flat;
    const c = makeCanvas(w, h);
    const g = ctx2d(c);
    g.imageSmoothingQuality = 'high';
    g.drawImage(flat, 0, 0, w, h);
    return c;
  });
}

export function spriteSheet(frames: HTMLCanvasElement[], columns: number): HTMLCanvasElement {
  const fw = frames[0]!.width;
  const fh = frames[0]!.height;
  const cols = Math.max(1, Math.min(columns, frames.length));
  const rows = Math.ceil(frames.length / cols);
  const c = makeCanvas(fw * cols, fh * rows);
  const g = ctx2d(c);
  frames.forEach((f, i) => g.drawImage(f, (i % cols) * fw, Math.floor(i / cols) * fh));
  return c;
}

export async function pngSequence(frames: HTMLCanvasElement[], base: string): Promise<Blob> {
  const files: { name: string; data: Blob }[] = [];
  for (let i = 0; i < frames.length; i++) files.push({ name: `${base}_${String(i + 1).padStart(4, '0')}.png`, data: await canvasBlob(frames[i]!) });
  return zip(files);
}

/** WebM via the browser's own encoder, played through a canvas in real time. */
export function webm(frames: HTMLCanvasElement[], fps: number, loops = 1): Promise<Blob> {
  const c = makeCanvas(frames[0]!.width, frames[0]!.height);
  const g = ctx2d(c);
  const stream = c.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
  const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) ?? 'video/webm';
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  return new Promise((resolve) => {
    rec.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }));
    rec.start();
    const total = frames.length * loops;
    let i = 0;
    const tick = () => {
      if (i >= total) {
        setTimeout(() => rec.stop(), 1000 / fps);
        return;
      }
      g.clearRect(0, 0, c.width, c.height);
      g.drawImage(frames[i % frames.length]!, 0, 0);
      track?.requestFrame();
      i++;
      setTimeout(tick, 1000 / fps);
    };
    tick();
  });
}

// ── GIF ──────────────────────────────────────────────────────────────────────

/**
 * A small GIF89a encoder: one shared 255-colour palette chosen by popularity over 5-bit colour
 * buckets (plus one transparent index), and the standard variable-width LZW.
 */
export function gif(frames: HTMLCanvasElement[], fps: number, transparent: boolean): Blob {
  const W = frames[0]!.width;
  const H = frames[0]!.height;
  const pixels = frames.map((f) => ctx2d(f).getImageData(0, 0, W, H).data);
  // Palette.
  const counts = new Map<number, number>();
  for (const d of pixels)
    for (let i = 0; i < d.length; i += 4 * 3) {
      if (transparent && d[i + 3]! < 128) continue;
      const k = ((d[i]! >> 3) << 10) | ((d[i + 1]! >> 3) << 5) | (d[i + 2]! >> 3);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 255).map(([k]) => k);
  const pal: [number, number, number][] = top.map((k) => [((k >> 10) & 31) * 8 + 4, ((k >> 5) & 31) * 8 + 4, (k & 31) * 8 + 4]);
  while (pal.length < 255) pal.push([0, 0, 0]);
  const TRANSP = 255;
  pal.push([0, 0, 0]);
  const lookup = new Map<number, number>();
  const nearest = (r: number, g: number, b: number): number => {
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let hit = lookup.get(k);
    if (hit !== undefined) return hit;
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < 255; i++) {
      const p = pal[i]!;
      const dd = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2;
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    }
    lookup.set(k, best);
    hit = best;
    return hit;
  };
  const out: number[] = [];
  const str = (s: string) => [...s].forEach((c) => out.push(c.charCodeAt(0)));
  const u16 = (v: number) => out.push(v & 255, (v >> 8) & 255);
  str('GIF89a');
  u16(W);
  u16(H);
  out.push(0xf7, 0, 0); // global table, 256 entries
  for (const p of pal) out.push(p[0], p[1], p[2]);
  out.push(0x21, 0xff, 11);
  str('NETSCAPE2.0');
  out.push(3, 1, 0, 0, 0); // loop forever
  const delay = Math.max(2, Math.round(100 / fps));
  for (const d of pixels) {
    out.push(0x21, 0xf9, 4, transparent ? 0x09 : 0x04);
    u16(delay);
    out.push(transparent ? TRANSP : 0, 0);
    out.push(0x2c);
    u16(0);
    u16(0);
    u16(W);
    u16(H);
    out.push(0);
    const idx = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
      const p = i * 4;
      idx[i] = transparent && d[p + 3]! < 128 ? TRANSP : nearest(d[p]!, d[p + 1]!, d[p + 2]!);
    }
    lzw(idx, 8, out);
  }
  out.push(0x3b);
  return new Blob([new Uint8Array(out)], { type: 'image/gif' });
}

function lzw(indices: Uint8Array, minCode: number, out: number[]): void {
  out.push(minCode);
  const clear = 1 << minCode;
  const eoi = clear + 1;
  let size = minCode + 1;
  let next = eoi + 1;
  let dict = new Map<number, number>();
  const bytes: number[] = [];
  let cur = 0;
  let bits = 0;
  const emit = (code: number) => {
    cur |= code << bits;
    bits += size;
    while (bits >= 8) {
      bytes.push(cur & 255);
      cur >>= 8;
      bits -= 8;
    }
  };
  emit(clear);
  let prefix = indices[0]!;
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i]!;
    const key = (prefix << 8) | k;
    const hit = dict.get(key);
    if (hit !== undefined) {
      prefix = hit;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > 1 << size && size < 12) size++;
    } else {
      emit(clear);
      dict = new Map();
      size = minCode + 1;
      next = eoi + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits > 0) bytes.push(cur & 255);
  for (let i = 0; i < bytes.length; i += 255) {
    const chunk = bytes.slice(i, i + 255);
    out.push(chunk.length, ...chunk);
  }
  out.push(0);
}
