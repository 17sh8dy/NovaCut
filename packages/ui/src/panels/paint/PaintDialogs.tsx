/**
 * Paint Studio dialogs: New Canvas, Texture Generator, PBR Maps and Export.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Dices } from 'lucide-react';
import { Button, Modal, Slider } from '../../components/primitives/index.js';
import type { PaintEngine } from './engine.js';
import { CANVAS_PRESETS, createDoc, ctx2d, makeCanvas, MAX_SIDE, newRasterLayer, type PaintDoc } from './model.js';
import { bakePbr, DEFAULT_PBR, generateTexture, TEXTURE_KINDS, type PbrMaps, type PbrParams, type TextureKind } from './texture.js';
import { canvasBlob, exportOra, exportSvg, gif, pngSequence, safeName, saveBlob, scaledFrames, spriteSheet, webm, zip } from './io.js';

type Notify = (title: string, kind?: 'info' | 'success' | 'error', body?: string) => void;

// ─────────────────────────────────────────────────────────────────────────────
// New canvas
// ─────────────────────────────────────────────────────────────────────────────

export function NewCanvasDialog({ onCreate, onClose }: { onCreate: (doc: PaintDoc) => void; onClose: () => void }) {
  const [presetId, setPresetId] = useState('square');
  const preset = CANVAS_PRESETS.find((p) => p.id === presetId);
  const [w, setW] = useState(2048);
  const [h, setH] = useState(2048);
  const [bg, setBg] = useState<'white' | 'transparent' | 'color'>('white');
  const [bgColor, setBgColor] = useState('#f3efe6');
  const [tile, setTile] = useState(false);
  const [frames, setFrames] = useState(1);
  const [name, setName] = useState('Untitled Painting');

  const choose = (id: string) => {
    const p = CANVAS_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setPresetId(id);
    setW(p.width);
    setH(p.height);
    setBg(p.background === null ? 'transparent' : p.background === '#ffffff' ? 'white' : 'color');
    if (p.background && p.background !== '#ffffff') setBgColor(p.background);
    setTile(!!p.tile);
    setFrames(p.frames ?? 1);
  };
  const groups = [...new Set(CANVAS_PRESETS.map((p) => p.group))];
  const create = () =>
    onCreate(
      createDoc({
        name: name.trim() || 'Untitled Painting',
        width: w,
        height: h,
        background: bg === 'transparent' ? null : bg === 'white' ? '#ffffff' : bgColor,
        tile,
        frames,
      }),
    );
  const mp = ((w * h * 4 * Math.max(1, frames)) / 1024 / 1024).toFixed(0);
  return (
    <Modal
      title="New Canvas"
      onClose={onClose}
      maxWidth={720}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={create}>
            Create
          </Button>
        </>
      }
    >
      <div className="oc-paint-new">
        <div className="oc-paint-new__presets">
          {groups.map((g) => (
            <div key={g}>
              <div className="oc-paint-section">{g}</div>
              <div className="oc-paint-new__grid">
                {CANVAS_PRESETS.filter((p) => p.group === g).map((p) => (
                  <button key={p.id} data-active={p.id === presetId} onClick={() => choose(p.id)}>
                    <span
                      className="oc-paint-new__shape"
                      style={{ aspectRatio: `${p.width} / ${p.height}`, background: p.background ?? undefined }}
                      data-transparent={p.background === null || undefined}
                    />
                    <strong>{p.label}</strong>
                    <em>
                      {p.width}×{p.height}
                      {p.hint ? ` · ${p.hint}` : ''}
                    </em>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="oc-paint-new__form">
          <label className="oc-paint-field">
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
          </label>
          <div className="oc-paint-new__size">
            <label className="oc-paint-field">
              <span>Width</span>
              <input type="number" min={16} max={MAX_SIDE} value={w} onChange={(e) => setW(Math.min(MAX_SIDE, Number(e.target.value) || 16))} />
            </label>
            <span>×</span>
            <label className="oc-paint-field">
              <span>Height</span>
              <input type="number" min={16} max={MAX_SIDE} value={h} onChange={(e) => setH(Math.min(MAX_SIDE, Number(e.target.value) || 16))} />
            </label>
          </div>
          <label className="oc-paint-field">
            <span>Background</span>
            <select className="oc-paint-select" value={bg} onChange={(e) => setBg(e.target.value as typeof bg)}>
              <option value="white">White</option>
              <option value="transparent">Transparent</option>
              <option value="color">Colour…</option>
            </select>
          </label>
          {bg === 'color' && <input type="color" value={bgColor} onChange={(e) => setBgColor(e.target.value)} />}
          <label className="oc-paint-check">
            <input type="checkbox" checked={tile} onChange={(e) => setTile(e.target.checked)} /> Seamless texture (tile mode)
          </label>
          <label className="oc-paint-field">
            <span>Animation frames</span>
            <input type="number" min={1} max={240} value={frames} onChange={(e) => setFrames(Math.max(1, Math.min(240, Number(e.target.value) || 1)))} />
          </label>
          <p className="oc-paint-note">
            {preset?.label ?? 'Custom'} · about {mp} MB of memory per layer{frames > 1 ? ` across ${frames} frames` : ''}. Up to {MAX_SIDE}px a side.
          </p>
        </div>
      </div>
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Texture generator
// ─────────────────────────────────────────────────────────────────────────────

export function TextureDialog({ engine, onClose, notify }: { engine: PaintEngine; onClose: () => void; notify: Notify }) {
  const [kind, setKind] = useState<TextureKind>('rock');
  const def = TEXTURE_KINDS.find((k) => k.id === kind)!;
  const [colorA, setA] = useState(def.a);
  const [colorB, setB] = useState(def.b);
  const [scale, setScale] = useState(4);
  const [contrast, setContrast] = useState(0.5);
  const [seed, setSeed] = useState(7);
  const [busy, setBusy] = useState(false);
  const preview = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    setA(def.a);
    setB(def.b);
  }, [def]);

  // A small live preview, tiled 2×2 so the seam (or lack of one) is visible.
  useEffect(() => {
    const id = setTimeout(() => {
      const c = preview.current;
      if (!c) return;
      const t = generateTexture({ kind, width: 128, height: 128, scale, seed, colorA, colorB, contrast });
      const g = ctx2d(c);
      for (let x = 0; x < 2; x++) for (let y = 0; y < 2; y++) g.drawImage(t, x * 128, y * 128);
    }, 40);
    return () => clearTimeout(id);
  }, [kind, scale, seed, colorA, colorB, contrast]);

  const generate = () => {
    setBusy(true);
    // Let the button paint "Generating…" before the heavy loop runs.
    setTimeout(() => {
      try {
        const { width, height } = engine.doc;
        const tex = generateTexture({ kind, width, height, scale, seed, colorA, colorB, contrast });
        const L = newRasterLayer(engine.doc, def.label);
        for (const cel of L.cels) ctx2d(cel).drawImage(tex, 0, 0);
        engine.insertLayer(L, `Generate ${def.label}`);
        notify(`${def.label} texture added`, 'success', engine.doc.tile ? undefined : 'Turn on Tile mode to paint across its seams.');
        onClose();
      } finally {
        setBusy(false);
      }
    }, 30);
  };

  return (
    <Modal
      title="Texture Generator"
      onClose={onClose}
      maxWidth={640}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={generate} disabled={busy}>
            {busy ? 'Generating…' : 'Add as new layer'}
          </Button>
        </>
      }
    >
      <div className="oc-paint-tex">
        <div>
          <canvas ref={preview} width={256} height={256} className="oc-paint-tex__preview" />
          <p className="oc-paint-note">Preview tiled 2×2 — every texture here repeats with no seam.</p>
        </div>
        <div className="oc-paint-tex__form">
          <div className="oc-paint-chips">
            {TEXTURE_KINDS.map((k) => (
              <button key={k.id} data-active={k.id === kind} onClick={() => setKind(k.id)}>
                {k.label}
              </button>
            ))}
          </div>
          <Slider label="Scale" value={scale} min={1} max={24} step={1} onChange={setScale} />
          <Slider label="Contrast" value={Math.round(contrast * 100)} min={0} max={100} step={1} unit="%" onChange={(v) => setContrast(v / 100)} />
          <div className="oc-paint-shape__row">
            <label className="oc-paint-field">
              <span>Dark</span>
              <input type="color" value={colorA} onChange={(e) => setA(e.target.value)} />
            </label>
            <label className="oc-paint-field">
              <span>Light</span>
              <input type="color" value={colorB} onChange={(e) => setB(e.target.value)} />
            </label>
            <Button onClick={() => setSeed(Math.floor(Math.random() * 1e6))} title="New random variation">
              <Dices size={14} /> Shuffle
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PBR
// ─────────────────────────────────────────────────────────────────────────────

const MAP_LABELS: Record<keyof PbrMaps, string> = {
  basecolor: 'Base colour',
  normal: 'Normal',
  height: 'Height',
  roughness: 'Roughness',
  ao: 'Ambient occlusion',
  metallic: 'Metallic',
};

function MapPreview({ src }: { src: HTMLCanvasElement }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = ctx2d(c);
    g.clearRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0, c.width, c.height);
  }, [src]);
  return <canvas ref={ref} width={150} height={150} />;
}

export function PbrDialog({ engine, onClose, notify }: { engine: PaintEngine; onClose: () => void; notify: Notify }) {
  const [p, setP] = useState<PbrParams>({ ...DEFAULT_PBR, tile: engine.doc.tile });
  const [res, setRes] = useState(Math.min(2048, Math.max(engine.doc.width, engine.doc.height)));
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<PbrParams>) => setP((x) => ({ ...x, ...patch }));

  // Previews at low resolution; the real bake happens on export.
  const small = useMemo(() => {
    const k = 256 / Math.max(engine.doc.width, engine.doc.height);
    const c = makeCanvas(engine.doc.width * k, engine.doc.height * k);
    ctx2d(c).drawImage(engine.flatten(), 0, 0, c.width, c.height);
    return c;
  }, [engine]);
  const maps = useMemo(() => bakePbr(small, { ...p, heightBlur: p.heightBlur * (256 / Math.max(engine.doc.width, engine.doc.height)) }), [small, p, engine]);

  const exportMaps = () => {
    setBusy(true);
    setTimeout(async () => {
      try {
        const flat = engine.flatten();
        const k = res / Math.max(flat.width, flat.height);
        const src = makeCanvas(flat.width * k, flat.height * k);
        const g = ctx2d(src);
        g.imageSmoothingQuality = 'high';
        g.drawImage(flat, 0, 0, src.width, src.height);
        const full = bakePbr(src, { ...p, heightBlur: p.heightBlur * k });
        const base = safeName(engine.doc.name);
        const files = await Promise.all(
          (Object.keys(full) as (keyof PbrMaps)[]).map(async (key) => ({ name: `${base}_${key}.png`, data: await canvasBlob(full[key]) })),
        );
        saveBlob(await zip(files), `${base}_pbr.zip`);
        notify('PBR maps exported', 'success', `${files.length} maps at ${src.width}×${src.height}`);
        onClose();
      } catch {
        notify("Couldn't export the PBR maps", 'error');
      } finally {
        setBusy(false);
      }
    }, 30);
  };

  return (
    <Modal
      title="PBR Texture Maps"
      onClose={onClose}
      maxWidth={820}
      footer={
        <>
          <label className="oc-paint-field oc-paint-field--inline">
            <span>Resolution</span>
            <select className="oc-paint-select" value={res} onChange={(e) => setRes(Number(e.target.value))}>
              {[512, 1024, 2048, 4096, 8192].map((r) => (
                <option key={r} value={r}>
                  {r}px
                </option>
              ))}
            </select>
          </label>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={exportMaps} disabled={busy}>
            {busy ? 'Baking…' : 'Export maps (.zip)'}
          </Button>
        </>
      }
    >
      <div className="oc-paint-pbr">
        <div className="oc-paint-pbr__maps">
          {(Object.keys(MAP_LABELS) as (keyof PbrMaps)[]).map((k) => (
            <figure key={k}>
              <MapPreview src={maps[k]} />
              <figcaption>{MAP_LABELS[k]}</figcaption>
            </figure>
          ))}
        </div>
        <div className="oc-paint-pbr__form">
          <p className="oc-paint-note">Maps are baked from the visible painting: height from brightness, the rest from height.</p>
          <Slider label="Normal strength" value={p.normalStrength} min={0.5} max={20} step={0.5} onChange={(v) => set({ normalStrength: v })} />
          <Slider label="Height smoothing" value={p.heightBlur} min={0} max={8} step={0.5} unit="px" onChange={(v) => set({ heightBlur: v })} />
          <Slider label="Roughness" value={Math.round(p.roughnessBase * 100)} min={0} max={100} step={1} unit="%" onChange={(v) => set({ roughnessBase: v / 100 })} />
          <Slider label="Roughness variation" value={Math.round(p.roughnessContrast * 100)} min={0} max={200} step={1} unit="%" onChange={(v) => set({ roughnessContrast: v / 100 })} />
          <Slider label="Metallic" value={Math.round(p.metallic * 100)} min={0} max={100} step={1} unit="%" onChange={(v) => set({ metallic: v / 100 })} />
          <Slider label="AO strength" value={Math.round(p.aoStrength * 100)} min={0} max={200} step={1} unit="%" onChange={(v) => set({ aoStrength: v / 100 })} />
          <div className="oc-paint-checks">
            <label className="oc-paint-check">
              <input type="checkbox" checked={p.invertHeight} onChange={(e) => set({ invertHeight: e.target.checked })} /> Invert height (dark = raised)
            </label>
            <label className="oc-paint-check">
              <input type="checkbox" checked={p.directX} onChange={(e) => set({ directX: e.target.checked })} /> DirectX normals (Unreal)
            </label>
            <label className="oc-paint-check">
              <input type="checkbox" checked={p.tile} onChange={(e) => set({ tile: e.target.checked })} /> Wrap edges (seamless)
            </label>
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Export
// ─────────────────────────────────────────────────────────────────────────────

type ExportKind = 'png' | 'jpeg' | 'webp' | 'svg' | 'ora' | 'gif' | 'webm' | 'sheet' | 'sequence';

const EXPORTS: { id: ExportKind; label: string; hint: string; anim?: boolean }[] = [
  { id: 'png', label: 'PNG', hint: 'Lossless, keeps transparency' },
  { id: 'jpeg', label: 'JPEG', hint: 'Small, no transparency' },
  { id: 'webp', label: 'WebP', hint: 'Small, keeps transparency' },
  { id: 'svg', label: 'SVG', hint: 'Vector layers stay scalable' },
  { id: 'ora', label: 'OpenRaster (.ora)', hint: 'Layers for Krita, GIMP, MyPaint' },
  { id: 'gif', label: 'Animated GIF', hint: 'Plays anywhere', anim: true },
  { id: 'webm', label: 'WebM video', hint: 'Full colour, small', anim: true },
  { id: 'sheet', label: 'Sprite sheet', hint: 'One PNG grid, for games', anim: true },
  { id: 'sequence', label: 'PNG sequence', hint: 'Numbered frames in a .zip', anim: true },
];

export function ExportDialog({ engine, onClose, notify }: { engine: PaintEngine; onClose: () => void; notify: Notify }) {
  const animated = engine.doc.frameCount > 1;
  const [kind, setKind] = useState<ExportKind>(animated ? 'gif' : 'png');
  const [scale, setScale] = useState(1);
  const [transparent, setTransparent] = useState(engine.doc.background === null);
  const [quality, setQuality] = useState(0.92);
  const [columns, setColumns] = useState(Math.ceil(Math.sqrt(engine.doc.frameCount)));
  const [busy, setBusy] = useState(false);
  const { doc } = engine;
  const maxScale = Math.max(0.1, Math.min(4, 16384 / Math.max(doc.width, doc.height)));
  const w = Math.round(doc.width * scale);
  const h = Math.round(doc.height * scale);
  const base = safeName(doc.name);
  const opt = EXPORTS.find((e) => e.id === kind)!;

  const run = () => {
    setBusy(true);
    setTimeout(async () => {
      try {
        const withBg = !transparent || kind === 'jpeg';
        let blob: Blob;
        let file: string;
        if (kind === 'svg') {
          blob = await exportSvg(engine);
          file = `${base}.svg`;
        } else if (kind === 'ora') {
          blob = await exportOra(engine);
          file = `${base}.ora`;
        } else if (opt.anim) {
          const frames = scaledFrames(engine, scale, withBg || kind === 'webm');
          if (kind === 'gif') {
            blob = gif(frames, doc.fps, !withBg);
            file = `${base}.gif`;
          } else if (kind === 'webm') {
            blob = await webm(frames, doc.fps);
            file = `${base}.webm`;
          } else if (kind === 'sheet') {
            blob = await canvasBlob(spriteSheet(frames, columns));
            file = `${base}_sheet.png`;
          } else {
            blob = await pngSequence(frames, base);
            file = `${base}_frames.zip`;
          }
        } else {
          const flat = engine.flatten(engine.frame, withBg);
          const c = makeCanvas(w, h);
          const g = ctx2d(c);
          g.imageSmoothingQuality = 'high';
          if (kind === 'jpeg' && !doc.background) {
            g.fillStyle = '#ffffff';
            g.fillRect(0, 0, w, h);
          }
          g.drawImage(flat, 0, 0, w, h);
          blob = await canvasBlob(c, `image/${kind}`, kind === 'png' ? undefined : quality);
          file = `${base}.${kind === 'jpeg' ? 'jpg' : kind}`;
        }
        saveBlob(blob, file);
        notify(`Exported ${file}`, 'success');
        onClose();
      } catch (err) {
        notify("Couldn't export", 'error', err instanceof Error ? err.message : undefined);
      } finally {
        setBusy(false);
      }
    }, 30);
  };

  return (
    <Modal
      title="Export"
      onClose={onClose}
      maxWidth={560}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={run} disabled={busy}>
            {busy ? 'Exporting…' : 'Export'}
          </Button>
        </>
      }
    >
      <div className="oc-paint-export">
        <div className="oc-paint-export__kinds">
          {EXPORTS.filter((e) => !e.anim || animated).map((e) => (
            <button key={e.id} data-active={e.id === kind} onClick={() => setKind(e.id)}>
              <strong>{e.label}</strong>
              <em>{e.hint}</em>
            </button>
          ))}
        </div>
        {kind !== 'svg' && kind !== 'ora' && (
          <>
            <Slider label="Scale" value={Math.round(scale * 100)} min={10} max={Math.round(maxScale * 100)} step={5} unit="%" onChange={(v) => setScale(v / 100)} />
            <p className="oc-paint-note">
              {w} × {h} px{opt.anim ? ` · ${doc.frameCount} frames at ${doc.fps} fps` : ''}
            </p>
          </>
        )}
        {(kind === 'png' || kind === 'webp' || kind === 'gif' || kind === 'sheet' || kind === 'sequence') && (
          <label className="oc-paint-check">
            <input type="checkbox" checked={transparent} onChange={(e) => setTransparent(e.target.checked)} /> Transparent background
          </label>
        )}
        {(kind === 'jpeg' || kind === 'webp') && (
          <Slider label="Quality" value={Math.round(quality * 100)} min={40} max={100} step={1} unit="%" onChange={(v) => setQuality(v / 100)} />
        )}
        {kind === 'sheet' && <Slider label="Columns" value={columns} min={1} max={doc.frameCount} step={1} onChange={setColumns} />}
        {kind === 'webm' && <p className="oc-paint-note">Recorded in real time — takes as long as the animation plays.</p>}
      </div>
    </Modal>
  );
}
