/**
 * Paint Studio's panels: tool rail, tool options, colour, brushes, layers, shape properties and
 * the animation timeline. Each reads the engine and calls its methods; none holds document state.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Blend,
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  Film,
  Fingerprint,
  FlipHorizontal,
  FlipVertical,
  Hand,
  Hexagon,
  Lock,
  LockOpen,
  Minus,
  Move,
  PaintBucket,
  Paintbrush,
  Pause,
  PenTool,
  Pipette,
  Play,
  Plus,
  Shapes,
  Square,
  Star,
  Trash2,
  Type,
  VenetianMask,
  ArrowLeftRight,
  Spline,
} from 'lucide-react';
import { Slider } from '../../components/primitives/index.js';
import { BRUSH_CATEGORIES, BRUSH_PRESETS, brushPreview, loadCustomTip, type BrushSettings } from './brushes.js';
import type { PaintEngine, PaintTool } from './engine.js';
import { BLEND_OPTIONS, ctx2d, hexToRgb, rgbToHex, type PaintLayer, type PaintBlend } from './model.js';

// ─────────────────────────────────────────────────────────────────────────────
// Tool rail
// ─────────────────────────────────────────────────────────────────────────────

export const TOOLS: { id: PaintTool; label: string; key: string; icon: typeof Paintbrush }[] = [
  { id: 'brush', label: 'Brush', key: 'B', icon: Paintbrush },
  { id: 'eraser', label: 'Eraser', key: 'E', icon: Eraser },
  { id: 'smudge', label: 'Smudge', key: 'S', icon: Fingerprint },
  { id: 'fill', label: 'Fill', key: 'G', icon: PaintBucket },
  { id: 'gradient', label: 'Gradient', key: 'D', icon: Blend },
  { id: 'picker', label: 'Eyedropper', key: 'I', icon: Pipette },
  { id: 'move', label: 'Move / Select', key: 'V', icon: Move },
  { id: 'rect', label: 'Rectangle', key: 'U', icon: Square },
  { id: 'ellipse', label: 'Ellipse', key: 'O', icon: Circle },
  { id: 'line', label: 'Line', key: 'L', icon: Minus },
  { id: 'polygon', label: 'Polygon', key: 'Y', icon: Hexagon },
  { id: 'star', label: 'Star', key: 'R', icon: Star },
  { id: 'pen', label: 'Pen path', key: 'P', icon: PenTool },
  { id: 'text', label: 'Text', key: 'T', icon: Type },
  { id: 'hand', label: 'Hand', key: 'H', icon: Hand },
];

export function ToolRail({ tool, onTool, engine, onSwap }: { tool: PaintTool; onTool: (t: PaintTool) => void; engine: PaintEngine; onSwap: () => void }) {
  return (
    <div className="oc-paint-rail">
      {TOOLS.map((t, i) => (
        <span key={t.id} style={{ display: 'contents' }}>
          {(i === 6 || i === 7 || i === 14) && <span className="oc-paint-rail__sep" />}
          <button className="oc-paint-rail__btn" data-active={tool === t.id} onClick={() => onTool(t.id)} title={`${t.label}  (${t.key})`}>
            <t.icon size={18} />
          </button>
        </span>
      ))}
      <span className="oc-paint-rail__sep" />
      <div className="oc-paint-swatches" title="Primary / secondary colour  (X swaps)">
        <span className="oc-paint-swatches__b" style={{ background: engine.secondary }} />
        <span className="oc-paint-swatches__a" style={{ background: engine.primary }} />
        <button className="oc-paint-swatches__swap" onClick={onSwap} title="Swap colours  (X)">
          <ArrowLeftRight size={10} />
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Options bar
// ─────────────────────────────────────────────────────────────────────────────

function Num({ label, value, min, max, step = 1, onChange, unit }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void }) {
  return (
    <label className="oc-paint-opt">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <input
        className="oc-paint-opt__num"
        type="number"
        min={min}
        max={max}
        step={step}
        value={Math.round(value * 100) / 100}
        onChange={(e) => e.target.value !== '' && onChange(Math.max(min, Math.min(max, Number(e.target.value))))}
      />
      {unit && <em>{unit}</em>}
    </label>
  );
}

function Check({ label, checked, onChange, title }: { label: string; checked: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <label className="oc-paint-check" title={title}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function OptionsBar({
  engine,
  tool,
  brush,
  setBrush,
}: {
  engine: PaintEngine;
  tool: PaintTool;
  brush: BrushSettings;
  setBrush: (patch: Partial<BrushSettings>) => void;
}) {
  const o = engine.opts;
  const set = (patch: Partial<typeof o>) => {
    Object.assign(engine.opts, patch);
    engine.changed(false);
  };
  const isShape = tool === 'rect' || tool === 'ellipse' || tool === 'polygon' || tool === 'star' || tool === 'pen' || tool === 'line';
  return (
    <div className="oc-paint-options">
      <strong className="oc-paint-options__tool">{TOOLS.find((t) => t.id === tool)?.label}</strong>
      {(tool === 'brush' || tool === 'eraser' || tool === 'smudge') && (
        <>
          <span className="oc-paint-options__brush">{brush.name}</span>
          <Num label="Size" value={brush.size} min={1} max={1000} onChange={(v) => setBrush({ size: v })} unit="px" />
          {tool !== 'smudge' ? (
            <>
              <Num label="Opacity" value={Math.round(brush.opacity * 100)} min={1} max={100} onChange={(v) => setBrush({ opacity: v / 100 })} unit="%" />
              <Num label="Flow" value={Math.round(brush.flow * 100)} min={1} max={100} onChange={(v) => setBrush({ flow: v / 100 })} unit="%" />
            </>
          ) : (
            <Num label="Strength" value={Math.round(brush.strength * 100)} min={1} max={100} onChange={(v) => setBrush({ strength: v / 100 })} unit="%" />
          )}
          <Num label="Smoothing" value={Math.round(brush.smoothing * 100)} min={0} max={95} onChange={(v) => setBrush({ smoothing: v / 100 })} unit="%" />
          <Check label="Symmetry" checked={o.symmetry} onChange={(v) => set({ symmetry: v })} title="Mirror strokes across the vertical centre" />
        </>
      )}
      {tool === 'fill' && (
        <>
          <Num label="Tolerance" value={o.fillTolerance} min={0} max={255} onChange={(v) => set({ fillTolerance: v })} />
          <Num label="Expand" value={o.fillExpand} min={0} max={8} onChange={(v) => set({ fillExpand: v })} unit="px" />
          <Check label="Sample all layers" checked={o.fillSampleAll} onChange={(v) => set({ fillSampleAll: v })} title="Fill regions outlined on other layers (line art on its own layer)" />
        </>
      )}
      {tool === 'gradient' && (
        <>
          <select className="oc-paint-select" value={o.gradientKind} onChange={(e) => set({ gradientKind: e.target.value as 'linear' | 'radial' })}>
            <option value="linear">Linear</option>
            <option value="radial">Radial</option>
          </select>
          <Check label="Fade to transparent" checked={o.gradientToTransparent} onChange={(v) => set({ gradientToTransparent: v })} />
        </>
      )}
      {isShape && (
        <>
          {tool !== 'line' && <Check label="Fill" checked={o.shapeFill} onChange={(v) => set({ shapeFill: v })} />}
          <Check label="Outline" checked={o.shapeStroke || tool === 'line'} onChange={(v) => set({ shapeStroke: v })} />
          <Num label="Width" value={o.strokeWidth} min={1} max={200} onChange={(v) => set({ strokeWidth: v })} unit="px" />
          {(tool === 'polygon' || tool === 'star') && <Num label={tool === 'star' ? 'Points' : 'Sides'} value={o.sides} min={3} max={24} onChange={(v) => set({ sides: v })} />}
          {tool === 'pen' && <Check label="Smooth curve" checked={o.penSmooth} onChange={(v) => set({ penSmooth: v })} />}
          <span className="oc-paint-options__hint">
            {tool === 'pen' ? 'Click to add points · click the first point to close · double-click or Enter to finish' : 'Shift: square / 45° · Alt: from centre'}
          </span>
        </>
      )}
      {tool === 'text' && (
        <>
          <select className="oc-paint-select" value={o.fontFamily} onChange={(e) => set({ fontFamily: e.target.value })}>
            {FONTS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          <Num label="Size" value={o.fontSize} min={8} max={800} onChange={(v) => set({ fontSize: v })} unit="px" />
          <select className="oc-paint-select" value={o.fontWeight} onChange={(e) => set({ fontWeight: Number(e.target.value) })}>
            <option value={400}>Regular</option>
            <option value={600}>Semibold</option>
            <option value={800}>Bold</option>
            <option value={900}>Black</option>
          </select>
          <span className="oc-paint-options__hint">Click to place text · click existing text to edit it</span>
        </>
      )}
      {tool === 'move' && <span className="oc-paint-options__hint">Pixel layers: drag to move · Vector layers: click a shape, drag to move, corner handle to resize</span>}
      {tool === 'picker' && <span className="oc-paint-options__hint">Click to pick a colour · Alt-click with the brush does the same</span>}
      {tool === 'hand' && <span className="oc-paint-options__hint">Drag to pan · scroll to zoom · hold Space with any tool</span>}
    </div>
  );
}

export const FONTS = [
  { label: 'Inter / Sans', value: 'Inter, "Segoe UI", sans-serif' },
  { label: 'Impact', value: 'Impact, Haettenschweiler, "Arial Black", sans-serif' },
  { label: 'Arial Black', value: '"Arial Black", "Segoe UI Black", sans-serif' },
  { label: 'Georgia / Serif', value: 'Georgia, "Times New Roman", serif' },
  { label: 'Comic', value: '"Comic Sans MS", "Comic Neue", cursive' },
  { label: 'Trebuchet', value: '"Trebuchet MS", Verdana, sans-serif' },
  { label: 'Courier / Mono', value: 'Consolas, "Courier New", monospace' },
  { label: 'Brush Script', value: '"Brush Script MT", "Segoe Script", cursive' },
];

// ─────────────────────────────────────────────────────────────────────────────
// Colour
// ─────────────────────────────────────────────────────────────────────────────

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max ? d / max : 0, max];
}

function hsvToHex(h: number, s: number, v: number): string {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

const PALETTE = [
  '#000000', '#3a3a3f', '#7a7a80', '#bdbdc2', '#ffffff', '#5b2c1a', '#8b4a2b', '#c98b5a',
  '#f2d1a8', '#e63946', '#ff7b00', '#ffd23f', '#9bd651', '#2a9d4f', '#1f7a8c', '#3a86ff',
  '#4361ee', '#7b2cbf', '#c77dff', '#ff4fa3', '#2b2d42', '#264653', '#e9c46a', '#f4a261',
];

export function ColorPanel({ engine, recent, onColor }: { engine: PaintEngine; recent: string[]; onColor: (hex: string) => void }) {
  const [r, g, b] = hexToRgb(engine.primary);
  const [h0, s0, v0] = rgbToHsv(r, g, b);
  // Keep hue while saturation/value are 0 (grey has no hue of its own).
  const hueRef = useRef(h0);
  if (s0 > 0.01 && v0 > 0.01) hueRef.current = h0;
  const h = hueRef.current;
  const sv = useRef<HTMLDivElement>(null);
  const [hex, setHex] = useState(engine.primary);
  useEffect(() => setHex(engine.primary), [engine.primary]);

  const dragSV = (e: React.PointerEvent) => {
    const el = sv.current!;
    const apply = (cx: number, cy: number) => {
      const rc = el.getBoundingClientRect();
      const s = Math.max(0, Math.min(1, (cx - rc.left) / rc.width));
      const v = Math.max(0, Math.min(1, 1 - (cy - rc.top) / rc.height));
      onColor(hsvToHex(h, s, v));
    };
    apply(e.clientX, e.clientY);
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => apply(ev.clientX, ev.clientY);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  return (
    <div className="oc-paint-color">
      <div className="oc-paint-color__sv" ref={sv} style={{ background: `hsl(${h} 100% 50%)` }} onPointerDown={dragSV}>
        <div className="oc-paint-color__svw" />
        <div className="oc-paint-color__svb" />
        <span className="oc-paint-color__dot" style={{ left: `${s0 * 100}%`, top: `${(1 - v0) * 100}%` }} />
      </div>
      <input
        className="oc-paint-color__hue"
        type="range"
        min={0}
        max={359}
        value={Math.round(h)}
        onChange={(e) => {
          hueRef.current = Number(e.target.value);
          onColor(hsvToHex(Number(e.target.value), Math.max(s0, 0.001), v0));
        }}
      />
      <div className="oc-paint-color__row">
        <input type="color" value={engine.primary} onChange={(e) => onColor(e.target.value)} title="System colour picker" />
        <input
          className="oc-paint-color__hex"
          value={hex}
          onChange={(e) => {
            setHex(e.target.value);
            if (/^#?[0-9a-f]{6}$/i.test(e.target.value)) onColor(e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <span className="oc-paint-color__rgb">
          {r} {g} {b}
        </span>
      </div>
      <div className="oc-paint-color__swatches">
        {PALETTE.map((c) => (
          <button key={c} style={{ background: c }} title={c} onClick={() => onColor(c)} />
        ))}
      </div>
      {recent.length > 0 && (
        <div className="oc-paint-color__swatches oc-paint-color__swatches--recent">
          {recent.map((c) => (
            <button key={c} style={{ background: c }} title={c} onClick={() => onColor(c)} />
          ))}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Brushes
// ─────────────────────────────────────────────────────────────────────────────

function BrushThumb({ brush }: { brush: BrushSettings }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let alive = true;
    const go = () => {
      const c = ref.current;
      if (!c || !alive) return;
      // A mid-grey reads on both light and dark themes (and on the selected row's tint).
      const p = brushPreview({ ...brush, size: Math.min(brush.size, 40), mode: 'paint' }, 150, 34, '#8a8f98');
      const g = ctx2d(c);
      g.clearRect(0, 0, c.width, c.height);
      g.drawImage(p, 0, 0);
    };
    if (brush.customTip) void loadCustomTip(brush.customTip).then(go);
    else go();
    return () => {
      alive = false;
    };
  }, [brush]);
  return <canvas ref={ref} width={150} height={34} className="oc-paint-brush__thumb" />;
}

export function BrushPanel({
  brush,
  custom,
  onSelect,
  setBrush,
  onSaveCustom,
  onDeleteCustom,
}: {
  brush: BrushSettings;
  custom: BrushSettings[];
  onSelect: (b: BrushSettings) => void;
  setBrush: (patch: Partial<BrushSettings>) => void;
  onSaveCustom: () => void;
  onDeleteCustom: (id: string) => void;
}) {
  const categories = useMemo(() => [...BRUSH_CATEGORIES, ...(custom.length ? ['My Brushes'] : [])], [custom.length]);
  const [cat, setCat] = useState(brush.category);
  const [showSettings, setShowSettings] = useState(false);
  const list = cat === 'My Brushes' ? custom : BRUSH_PRESETS.filter((p) => p.category === cat);
  const tipInput = useRef<HTMLInputElement>(null);
  const pct = (k: keyof BrushSettings, label: string, max = 100) => (
    <Slider label={label} value={Math.round((brush[k] as number) * 100)} min={0} max={max} step={1} unit="%" onChange={(v) => setBrush({ [k]: v / 100 } as Partial<BrushSettings>)} />
  );
  return (
    <div className="oc-paint-brushes">
      <div className="oc-paint-chips">
        {categories.map((c) => (
          <button key={c} data-active={c === cat} onClick={() => setCat(c)}>
            {c}
          </button>
        ))}
      </div>
      <div className="oc-paint-brush__list">
        {list.map((b) => (
          <button key={b.id} className="oc-paint-brush" data-active={b.id === brush.id} onClick={() => onSelect(b)} title={b.name}>
            <span className="oc-paint-brush__name">{b.name}</span>
            <BrushThumb brush={b} />
            {cat === 'My Brushes' && (
              <span
                className="oc-paint-brush__del"
                role="button"
                title="Delete this brush"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteCustom(b.id);
                }}
              >
                <Trash2 size={12} />
              </span>
            )}
          </button>
        ))}
      </div>
      <button className="oc-paint-disclosure" onClick={() => setShowSettings((v) => !v)}>
        {showSettings ? '▾' : '▸'} Brush settings & dynamics
      </button>
      {showSettings && (
        <div className="oc-paint-brush__settings">
          <label className="oc-paint-field">
            <span>Tip</span>
            <select className="oc-paint-select" value={brush.tip} onChange={(e) => setBrush({ tip: e.target.value as BrushSettings['tip'] })}>
              {['round', 'square', 'pencil', 'chalk', 'bristle', 'spray', 'watercolor', 'splatter', 'leaf', 'star', 'grass', 'custom'].map((t) => (
                <option key={t} value={t}>
                  {t[0]!.toUpperCase() + t.slice(1)}
                </option>
              ))}
            </select>
          </label>
          <button className="oc-btn oc-btn--sm" onClick={() => tipInput.current?.click()}>
            Import tip image…
          </button>
          <input
            ref={tipInput}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              const reader = new FileReader();
              reader.onload = () => {
                // Shrink to the tip size so the data URL stored with the brush stays small.
                const img = new Image();
                img.onload = () => {
                  const c = document.createElement('canvas');
                  c.width = c.height = 128;
                  const g = ctx2d(c);
                  g.fillStyle = '#fff';
                  g.fillRect(0, 0, 128, 128);
                  const k = Math.min(128 / img.width, 128 / img.height);
                  g.drawImage(img, (128 - img.width * k) / 2, (128 - img.height * k) / 2, img.width * k, img.height * k);
                  const url = c.toDataURL('image/png');
                  void loadCustomTip(url).then(() => setBrush({ tip: 'custom', customTip: url }));
                };
                img.src = String(reader.result);
              };
              reader.readAsDataURL(f);
            }}
          />
          <Slider label="Size" value={brush.size} min={1} max={1000} step={1} unit="px" onChange={(v) => setBrush({ size: v })} />
          {pct('hardness', 'Hardness')}
          {pct('spacing', 'Spacing', 200)}
          {pct('roundness', 'Roundness')}
          <Slider label="Angle" value={brush.angle} min={-180} max={180} step={1} unit="°" onChange={(v) => setBrush({ angle: v })} />
          <div className="oc-paint-section">Dynamics</div>
          {pct('sizeJitter', 'Size jitter')}
          {pct('angleJitter', 'Angle jitter')}
          {pct('opacityJitter', 'Opacity jitter')}
          {pct('colorJitter', 'Colour jitter', 30)}
          {pct('scatter', 'Scatter', 300)}
          <Slider label="Count" value={brush.count} min={1} max={16} step={1} onChange={(v) => setBrush({ count: v })} />
          {pct('minSize', 'Min size (pressure)')}
          <div className="oc-paint-checks">
            <Check label="Pressure → size" checked={brush.pressureSize} onChange={(v) => setBrush({ pressureSize: v })} />
            <Check label="Pressure → opacity" checked={brush.pressureOpacity} onChange={(v) => setBrush({ pressureOpacity: v })} />
            <Check label="Follow stroke" checked={brush.followStroke} onChange={(v) => setBrush({ followStroke: v })} />
            <Check label="Paint drips" checked={brush.drips} onChange={(v) => setBrush({ drips: v })} />
          </div>
          <button className="oc-btn oc-btn--sm oc-btn--primary" onClick={onSaveCustom}>
            Save as new brush
          </button>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Layers
// ─────────────────────────────────────────────────────────────────────────────

function LayerThumb({ engine, layer, version, mask }: { engine: PaintEngine; layer: PaintLayer; version: number; mask?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = ctx2d(c);
    const { width: W, height: H } = engine.doc;
    const k = Math.min(c.width / W, c.height / H);
    g.clearRect(0, 0, c.width, c.height);
    const src = mask ? layer.mask : layer.kind === 'raster' ? layer.cels[Math.min(engine.frame, layer.cels.length - 1)] : null;
    const dx = (c.width - W * k) / 2;
    const dy = (c.height - H * k) / 2;
    if (mask) {
      g.fillStyle = '#000';
      g.fillRect(dx, dy, W * k, H * k);
    }
    if (src) g.drawImage(src, dx, dy, W * k, H * k);
    else if (!mask) g.drawImage(engine.layerCanvas(layer), dx, dy, W * k, H * k);
  }, [engine, layer, version, mask]);
  return <canvas ref={ref} width={44} height={34} className="oc-paint-layer__thumb" />;
}

export function LayersPanel({ engine }: { engine: PaintEngine }) {
  const layers = [...engine.doc.layers].reverse();
  const L = engine.layer;
  const [renaming, setRenaming] = useState<string | null>(null);
  const dragId = useRef<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const v = engine.contentVersion;
  return (
    <div className="oc-paint-layers">
      {L && (
        <div className="oc-paint-layers__props">
          <select
            className="oc-paint-select"
            value={L.blend}
            onChange={(e) => engine.setLayer(L.id, { blend: e.target.value as PaintBlend }, 'Blend Mode')}
            title="Blend mode"
          >
            {BLEND_OPTIONS.map((b) => (
              <option key={b.value} value={b.value}>
                {b.label}
              </option>
            ))}
          </select>
          <Slider
            label="Opacity"
            value={Math.round(L.opacity * 100)}
            min={0}
            max={100}
            step={1}
            unit="%"
            onChange={(val) => engine.setLayer(L.id, { opacity: val / 100 }, 'Layer Opacity', `opacity:${L.id}`)}
          />
          <div className="oc-paint-checks">
            <Check label="Lock alpha" checked={L.alphaLock} onChange={(val) => engine.setLayer(L.id, { alphaLock: val }, 'Lock Alpha')} title="Paint only where this layer already has pixels" />
            <Check label="Clip to below" checked={L.clip} onChange={(val) => engine.setLayer(L.id, { clip: val }, 'Clipping')} title="Show only inside the layer underneath" />
          </div>
          <div className="oc-paint-layers__mask">
            {!L.mask ? (
              <button className="oc-btn oc-btn--sm" onClick={() => engine.addMask()} title="Hide parts of this layer without erasing them">
                <VenetianMask size={13} /> Add mask
              </button>
            ) : (
              <>
                <Check
                  label="Edit mask"
                  checked={engine.editMask}
                  onChange={(val) => {
                    engine.editMask = val;
                    engine.changed(false);
                  }}
                  title="Brush hides, eraser reveals"
                />
                <Check label="Enabled" checked={L.maskEnabled} onChange={(val) => engine.setLayer(L.id, { maskEnabled: val }, 'Toggle Mask')} />
                <button className="oc-btn oc-btn--sm" onClick={() => engine.deleteMask(true)} title="Bake the mask into the pixels">
                  Apply
                </button>
                <button className="oc-btn oc-btn--sm" onClick={() => engine.deleteMask(false)}>
                  Delete
                </button>
              </>
            )}
          </div>
        </div>
      )}
      <ol className="oc-paint-layers__list">
        {layers.map((layer) => (
          <li
            key={layer.id}
            className="oc-paint-layer"
            data-active={layer.id === engine.activeLayerId}
            data-clip={layer.clip || undefined}
            data-over={over === layer.id || undefined}
            draggable={renaming !== layer.id}
            onDragStart={() => (dragId.current = layer.id)}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(layer.id);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={() => {
              setOver(null);
              if (dragId.current && dragId.current !== layer.id) engine.moveLayer(dragId.current, engine.doc.layers.findIndex((l) => l.id === layer.id));
              dragId.current = null;
            }}
            onClick={() => {
              engine.activeLayerId = layer.id;
              engine.editMask = engine.editMask && !!layer.mask;
              engine.changed(false);
            }}
          >
            <button
              className="oc-paint-layer__icon"
              title={layer.visible ? 'Hide' : 'Show'}
              onClick={(e) => {
                e.stopPropagation();
                engine.setLayer(layer.id, { visible: !layer.visible }, layer.visible ? 'Hide Layer' : 'Show Layer');
              }}
            >
              {layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
            <LayerThumb engine={engine} layer={layer} version={v} />
            {layer.mask && (
              <span data-editing={engine.editMask && layer.id === engine.activeLayerId} className="oc-paint-layer__maskthumb">
                <LayerThumb engine={engine} layer={layer} version={v} mask />
              </span>
            )}
            {renaming === layer.id ? (
              <input
                className="oc-paint-layer__rename"
                autoFocus
                defaultValue={layer.name}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') setRenaming(null);
                }}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (name && name !== layer.name) engine.setLayer(layer.id, { name }, 'Rename Layer');
                  setRenaming(null);
                }}
              />
            ) : (
              <span className="oc-paint-layer__name" onDoubleClick={() => setRenaming(layer.id)} title="Double-click to rename">
                {layer.name}
                <em>
                  {layer.kind === 'vector' ? 'Vector' : ''}
                  {layer.blend !== 'source-over' ? ` ${BLEND_OPTIONS.find((b) => b.value === layer.blend)?.label}` : ''}
                  {layer.opacity < 1 ? ` ${Math.round(layer.opacity * 100)}%` : ''}
                </em>
              </span>
            )}
            <button
              className="oc-paint-layer__icon"
              title={layer.locked ? 'Unlock' : 'Lock'}
              data-on={layer.locked || undefined}
              onClick={(e) => {
                e.stopPropagation();
                engine.setLayer(layer.id, { locked: !layer.locked }, layer.locked ? 'Unlock Layer' : 'Lock Layer');
              }}
            >
              {layer.locked ? <Lock size={13} /> : <LockOpen size={13} />}
            </button>
          </li>
        ))}
      </ol>
      <div className="oc-paint-layers__bar">
        <button title="New pixel layer  (Ctrl Shift N)" onClick={() => engine.addLayer('raster')}>
          <Plus size={15} />
        </button>
        <button title="New vector layer" onClick={() => engine.addLayer('vector')}>
          <Shapes size={15} />
        </button>
        <button title="Duplicate layer  (Ctrl J)" onClick={() => engine.duplicateLayer()}>
          <Copy size={15} />
        </button>
        <button title="Merge down  (Ctrl E)" onClick={() => engine.mergeDown()} disabled={engine.doc.layers[0]?.id === engine.activeLayerId}>
          <ArrowDownToLine size={15} />
        </button>
        {L?.kind === 'vector' && (
          <button title="Rasterize (turn shapes into pixels)" onClick={() => engine.rasterize()}>
            <Spline size={15} />
          </button>
        )}
        <button title="Flip horizontal" onClick={() => engine.flipLayer(true)} disabled={L?.kind !== 'raster'}>
          <FlipHorizontal size={15} />
        </button>
        <button title="Flip vertical" onClick={() => engine.flipLayer(false)} disabled={L?.kind !== 'raster'}>
          <FlipVertical size={15} />
        </button>
        <button title="Delete layer" onClick={() => engine.deleteLayer()} disabled={engine.doc.layers.length <= 1}>
          <Trash2 size={15} />
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Selected shape
// ─────────────────────────────────────────────────────────────────────────────

export function ShapePanel({ engine }: { engine: PaintEngine }) {
  const s = engine.selectedShape;
  if (!s) return null;
  const upd = (patch: Parameters<PaintEngine['updateShape']>[1], key?: string) => engine.updateShape(s.id, patch, 'Edit Shape', key);
  return (
    <div className="oc-paint-shape">
      <div className="oc-paint-section">
        {s.type === 'text' ? 'Text' : s.type[0]!.toUpperCase() + s.type.slice(1)}
        <button className="oc-paint-shape__del" title="Delete shape  (Delete)" onClick={() => engine.deleteShape(s.id)}>
          <Trash2 size={13} />
        </button>
      </div>
      {s.type === 'text' && (
        <textarea
          className="oc-paint-shape__text"
          value={s.text ?? ''}
          rows={2}
          onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => upd({ text: e.target.value }, `text:${s.id}`)}
        />
      )}
      <div className="oc-paint-shape__row">
        <label className="oc-paint-check">
          <input type="checkbox" checked={!!s.fill} onChange={(e) => upd({ fill: e.target.checked ? engine.primary : null })} /> Fill
        </label>
        {s.fill && <input type="color" value={s.fill.slice(0, 7)} onChange={(e) => upd({ fill: e.target.value }, `fill:${s.id}`)} />}
        <label className="oc-paint-check">
          <input type="checkbox" checked={!!s.stroke} onChange={(e) => upd({ stroke: e.target.checked ? engine.secondary : null })} /> Outline
        </label>
        {s.stroke && <input type="color" value={s.stroke.slice(0, 7)} onChange={(e) => upd({ stroke: e.target.value }, `stroke:${s.id}`)} />}
      </div>
      {s.stroke && <Slider label="Outline width" value={s.strokeWidth} min={1} max={200} step={1} unit="px" onChange={(v) => upd({ strokeWidth: v }, `sw:${s.id}`)} />}
      {s.type === 'rect' && <Slider label="Corner radius" value={s.radius ?? 0} min={0} max={500} step={1} unit="px" onChange={(v) => upd({ radius: v }, `r:${s.id}`)} />}
      {(s.type === 'polygon' || s.type === 'star') && <Slider label={s.type === 'star' ? 'Points' : 'Sides'} value={s.sides ?? 5} min={3} max={24} step={1} onChange={(v) => upd({ sides: v }, `sides:${s.id}`)} />}
      {s.type === 'path' && (
        <div className="oc-paint-checks">
          <Check label="Smooth" checked={!!s.smooth} onChange={(v) => upd({ smooth: v })} />
          <Check label="Closed" checked={!!s.closed} onChange={(v) => upd({ closed: v })} />
        </div>
      )}
      {s.type === 'text' && (
        <>
          <select className="oc-paint-select" value={s.fontFamily} onChange={(e) => upd({ fontFamily: e.target.value })}>
            {FONTS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          <Slider label="Size" value={s.fontSize ?? 64} min={8} max={1000} step={1} unit="px" onChange={(v) => upd({ fontSize: v }, `fs:${s.id}`)} />
        </>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Animation timeline
// ─────────────────────────────────────────────────────────────────────────────

function FrameThumb({ engine, frame, version }: { engine: PaintEngine; frame: number; version: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = ctx2d(c);
    const { width: W, height: H } = engine.doc;
    const k = Math.min(c.width / W, c.height / H);
    g.clearRect(0, 0, c.width, c.height);
    g.drawImage(engine.flatten(frame), (c.width - W * k) / 2, (c.height - H * k) / 2, W * k, H * k);
  }, [engine, frame, version]);
  return <canvas ref={ref} width={72} height={54} />;
}

export function Timeline({ engine, playing, onPlay }: { engine: PaintEngine; playing: boolean; onPlay: (v: boolean) => void }) {
  const { doc } = engine;
  const v = engine.contentVersion;
  return (
    <div className="oc-paint-timeline">
      <div className="oc-paint-timeline__controls">
        <Film size={15} />
        <button className="oc-btn oc-btn--sm" onClick={() => onPlay(!playing)} title="Play / pause  (Enter)">
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <button className="oc-btn oc-btn--sm" onClick={() => engine.setFrame(engine.frame - 1)} title="Previous frame  (,)">
          <ChevronLeft size={14} />
        </button>
        <span className="oc-paint-timeline__count">
          {engine.frame + 1} / {doc.frameCount}
        </span>
        <button className="oc-btn oc-btn--sm" onClick={() => engine.setFrame(engine.frame + 1)} title="Next frame  (.)">
          <ChevronRight size={14} />
        </button>
        <label className="oc-paint-opt">
          <span>FPS</span>
          <input
            className="oc-paint-opt__num"
            type="number"
            min={1}
            max={60}
            value={doc.fps}
            onKeyDown={(e) => e.stopPropagation()}
            onChange={(e) => e.target.value && engine.setDocProps({ fps: Math.max(1, Math.min(60, Number(e.target.value))) }, 'Frame Rate', 'fps')}
          />
        </label>
        <Check
          label="Onion skin"
          checked={engine.opts.onion}
          onChange={(val) => {
            engine.opts.onion = val;
            engine.changed(false);
          }}
          title="Show the previous frame in red and the next in green"
        />
        <span className="oc-paint-timeline__spacer" />
        <button className="oc-btn oc-btn--sm" onClick={() => engine.addFrame(false)} title="New blank frame">
          <Plus size={13} /> Frame
        </button>
        <button className="oc-btn oc-btn--sm" onClick={() => engine.addFrame(true)} title="Duplicate this frame">
          <Copy size={13} /> Duplicate
        </button>
        <button className="oc-btn oc-btn--sm" onClick={() => engine.moveFrame(-1)} disabled={engine.frame === 0} title="Move frame earlier">
          <ChevronLeft size={13} />
        </button>
        <button className="oc-btn oc-btn--sm" onClick={() => engine.moveFrame(1)} disabled={engine.frame >= doc.frameCount - 1} title="Move frame later">
          <ChevronRight size={13} />
        </button>
        <button className="oc-btn oc-btn--sm" onClick={() => engine.deleteFrame()} disabled={doc.frameCount <= 1} title="Delete frame">
          <Trash2 size={13} />
        </button>
      </div>
      <div className="oc-paint-timeline__frames">
        {Array.from({ length: doc.frameCount }, (_, i) => (
          <button key={i} className="oc-paint-frame" data-active={i === engine.frame} onClick={() => engine.setFrame(i)}>
            <FrameThumb engine={engine} frame={i} version={v} />
            <span>{i + 1}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

