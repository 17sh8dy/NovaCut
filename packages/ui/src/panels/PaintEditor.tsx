/**
 * Paint Studio — the third workspace, beside Video and Photo: making art from a blank canvas
 * rather than editing footage or photographs.
 *
 * Painting (natural brushes with pressure, scatter and texture), illustration and lettering
 * (vector shapes, pen paths and text on vector layers), a layer studio (blend modes, masks,
 * clipping, alpha lock), a texture creator (tile mode, seamless generators, PBR map baking) and
 * frame-by-frame animation (onion skin, GIF / WebM / sprite-sheet export).
 *
 * The document and every tool live in `paint/engine.ts`; this file is the composition and the
 * glue between menus, panels and the engine.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowLeft,
  Box,
  Download,
  Film,
  FilePlus2,
  FolderOpen,
  Grid3x3,
  ImagePlus,
  Maximize,
  Redo2,
  Save,
  Sparkles,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Button, IconButton } from '../components/primitives/index.js';
import { useAppStore } from '../state/context.js';
import { WindowControls } from './WindowControls.js';
import { BRUSH_PRESETS, loadCustomBrushes, loadCustomTip, saveCustomBrushes, type BrushSettings } from './paint/brushes.js';
import { PaintEngine, type PaintTool } from './paint/engine.js';
import { createDoc, ctx2d, newRasterLayer, type Pt, type VectorShape } from './paint/model.js';
import { imageToCanvas, loadProject, safeName, saveBlob, saveProject } from './paint/io.js';
import { makeSeamless, offsetHalf } from './paint/texture.js';
import { PaintCanvas, type CanvasHandle } from './paint/PaintCanvas.js';
import { BrushPanel, ColorPanel, LayersPanel, OptionsBar, ShapePanel, Timeline, ToolRail, TOOLS } from './paint/PaintPanels.js';
import { ExportDialog, NewCanvasDialog, PbrDialog, TextureDialog } from './paint/PaintDialogs.js';
import './paint/paint.css';

type Dialog = 'new' | 'texture' | 'pbr' | 'export' | null;

const DEFAULT_BRUSH = BRUSH_PRESETS.find((b) => b.id === 'brush-pen')!;

export function PaintEditor() {
  const app = useAppStore();
  const notify = useCallback(
    (title: string, kind?: 'info' | 'success' | 'error', body?: string) => app.getState().notify(title, kind, body),
    [app],
  );
  const engine = useMemo(() => new PaintEngine(createDoc({ width: 2048, height: 2048, background: '#ffffff' }), DEFAULT_BRUSH), []);
  useSyncExternalStore(
    (fn) => engine.subscribe(fn),
    () => engine.version,
  );

  const [tool, setToolState] = useState<PaintTool>('brush');
  const [brush, setBrushState] = useState<BrushSettings>(DEFAULT_BRUSH);
  const [custom, setCustom] = useState<BrushSettings[]>(() => loadCustomBrushes());
  const [dialog, setDialog] = useState<Dialog>(null);
  const [zoom, setZoom] = useState(1);
  const [showTimeline, setShowTimeline] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [textEdit, setTextEdit] = useState<{ doc: Pt; screen: Pt; shape?: VectorShape } | null>(null);
  const [sideTab, setSideTab] = useState<'brushes' | 'color'>('brushes');
  const canvasRef = useRef<CanvasHandle>(null);
  const openInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void Promise.all(custom.filter((b) => b.customTip).map((b) => loadCustomTip(b.customTip!)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setTool = useCallback(
    (t: PaintTool) => {
      if (t !== 'pen') engine.cancelPen();
      setToolState(t);
    },
    [engine],
  );

  // The tool decides how the brush is applied: one library of tips paints, erases and smudges.
  const effectiveBrush = useMemo<BrushSettings>(
    () => (tool === 'eraser' ? { ...brush, mode: 'erase' } : tool === 'smudge' ? { ...brush, mode: 'smudge' } : brush.mode === 'paint' ? brush : { ...brush, mode: 'paint' }),
    [tool, brush],
  );

  const setBrush = (patch: Partial<BrushSettings>) => setBrushState((b) => ({ ...b, ...patch }));
  const selectBrush = (b: BrushSettings) => {
    setBrushState(b);
    if (b.customTip) void loadCustomTip(b.customTip);
    if (b.mode === 'erase') setTool('eraser');
    else if (b.mode === 'smudge') setTool('smudge');
    else if (tool !== 'brush' && tool !== 'eraser') setTool('brush');
  };

  const setColor = (hex: string) => {
    engine.primary = hex;
    engine.changed(false);
  };
  const commitRecent = (hex: string) => setRecent((r) => [hex, ...r.filter((c) => c !== hex)].slice(0, 12));
  const swap = () => {
    [engine.primary, engine.secondary] = [engine.secondary, engine.primary];
    engine.changed(false);
  };

  // Recent colours: what was actually painted with, recorded when a stroke ends.
  const lastPrimary = useRef(engine.primary);
  useEffect(() => {
    if (!engine.stroking && engine.contentVersion > 0 && lastPrimary.current !== engine.primary) {
      lastPrimary.current = engine.primary;
      commitRecent(engine.primary);
    }
  });

  // ── animation playback ──
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => engine.setFrame((engine.frame + 1) % engine.doc.frameCount), 1000 / engine.doc.fps);
    return () => clearInterval(id);
  }, [playing, engine, engine.doc.fps]);
  useEffect(() => {
    if (engine.doc.frameCount > 1) setShowTimeline(true);
  }, [engine.doc]);

  // ── files ──
  const guard = () => !engine.dirty || window.confirm('Discard unsaved changes to this painting?');

  const newDoc = (doc: ReturnType<typeof createDoc>) => {
    engine.replaceDoc(doc);
    setDialog(null);
    setPlaying(false);
    setShowTimeline(doc.frameCount > 1);
    if (doc.tile) notify('Tile mode is on', 'info', 'Strokes wrap around the edges, so the texture repeats with no seam.');
  };

  const save = async () => {
    try {
      saveBlob(await saveProject(engine.doc), `${safeName(engine.doc.name)}.novapaint`);
      engine.dirty = false;
      engine.changed(false);
      notify('Painting saved', 'success', 'Layers, masks, vectors and frames are all kept in the .novapaint file.');
    } catch {
      notify("Couldn't save the painting", 'error');
    }
  };

  const open = async (file: File) => {
    try {
      if (/\.novapaint$/i.test(file.name)) {
        engine.replaceDoc(await loadProject(file));
        notify(`Opened ${file.name}`, 'success');
      } else {
        const c = await imageToCanvas(file);
        const doc = createDoc({ name: file.name.replace(/\.[^.]+$/, ''), width: c.width, height: c.height, background: null });
        ctx2d(doc.layers[0]!.cels[0]!).drawImage(c, 0, 0);
        doc.layers[0]!.name = 'Image';
        engine.replaceDoc(doc);
      }
      setPlaying(false);
    } catch (err) {
      notify(`Couldn't open ${file.name}`, 'error', err instanceof Error ? err.message : undefined);
    }
  };

  const importImage = async (file: File) => {
    try {
      const img = await imageToCanvas(file);
      const { width: W, height: H } = engine.doc;
      const k = Math.min(1, W / img.width, H / img.height);
      const L = newRasterLayer(engine.doc, file.name.replace(/\.[^.]+$/, ''));
      const g = ctx2d(L.cels[engine.frame]!);
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, (W - img.width * k) / 2, (H - img.height * k) / 2, img.width * k, img.height * k);
      engine.insertLayer(L, 'Import Image');
    } catch {
      notify(`Couldn't read ${file.name}`, 'error');
    }
  };

  // Files dropped anywhere on the workspace.
  const onDrop = (e: React.DragEvent) => {
    const file = e.dataTransfer.files[0];
    if (!file) return;
    e.preventDefault();
    if (/\.novapaint$/i.test(file.name)) {
      if (guard()) void open(file);
    } else if (file.type.startsWith('image/')) void importImage(file);
  };

  const goHome = () => {
    if (!guard()) return;
    app.getState().setView('home');
  };

  // ── texture tools ──
  const textureOp = (label: string, fn: (c: HTMLCanvasElement) => HTMLCanvasElement) => {
    const t = engine.paintTarget();
    if ('error' in t) return notify(t.error, 'info');
    const out = fn(t.canvas);
    engine.pixels(label, t.canvas, (g) => {
      g.clearRect(0, 0, t.canvas.width, t.canvas.height);
      g.drawImage(out, 0, 0);
    });
  };

  const filter = (label: string, fn: (d: Uint8ClampedArray, i: number) => void) =>
    engine.filterLayer(label, (img) => {
      for (let i = 0; i < img.data.length; i += 4) fn(img.data, i);
    });

  // ── keyboard ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
      if (dialog || textEdit) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (ctrl && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) engine.redo();
        else engine.undo();
        return;
      }
      if (ctrl && k === 'y') return void (e.preventDefault(), engine.redo());
      if (ctrl && k === 's') return void (e.preventDefault(), save());
      if (ctrl && k === 'o') return void (e.preventDefault(), guard() && openInput.current?.click());
      if (ctrl && k === 'n' && e.shiftKey) return void (e.preventDefault(), engine.addLayer('raster'));
      if (ctrl && k === 'n') return void (e.preventDefault(), setDialog('new'));
      if (ctrl && k === 'j') return void (e.preventDefault(), engine.duplicateLayer());
      if (ctrl && k === 'e' && e.shiftKey) return void (e.preventDefault(), setDialog('export'));
      if (ctrl && k === 'e') return void (e.preventDefault(), engine.mergeDown());
      if (ctrl && k === '0') return void (e.preventDefault(), canvasRef.current?.fit());
      if (ctrl && k === '1') return void (e.preventDefault(), canvasRef.current?.actual());
      if (ctrl && (k === '=' || k === '+')) return void (e.preventDefault(), canvasRef.current?.zoomBy(1.25));
      if (ctrl && k === '-') return void (e.preventDefault(), canvasRef.current?.zoomBy(0.8));
      if (ctrl) return;
      if (k === 'enter') {
        if (tool === 'pen' && engine.penDraft.length) engine.finishPen(false);
        else if (engine.doc.frameCount > 1) setPlaying((p) => !p);
        return;
      }
      if (k === 'escape') return engine.cancelPen();
      if (k === 'delete' || k === 'backspace') {
        if (engine.selectedShapeId) engine.deleteShape(engine.selectedShapeId);
        else engine.clearLayer();
        return;
      }
      if (k === '[') return setBrush({ size: Math.max(1, Math.round(brush.size / 1.15)) });
      if (k === ']') return setBrush({ size: Math.min(1000, Math.round(brush.size * 1.15) + 1) });
      if (k === 'x') return swap();
      if (k === ',') return engine.setFrame(engine.frame - 1);
      if (k === '.') return engine.setFrame(engine.frame + 1);
      if (e.key >= '1' && e.key <= '9' && !e.shiftKey) return setBrush({ opacity: Number(e.key) / 10 });
      if (e.key === '0') return setBrush({ opacity: 1 });
      const t = TOOLS.find((x) => x.key.toLowerCase() === k);
      if (t) setTool(t.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const L = engine.layer;
  const { doc } = engine;

  return (
    <div className="app-shell oc-paint" onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()} onDrop={onDrop}>
      <div className="oc-titlebar oc-photobar">
        <button className="oc-btn" onClick={goHome} title="Back to Home">
          <ArrowLeft size={16} /> Home
        </button>
        <input
          className="oc-photobar__nameinput oc-paint-name"
          value={doc.name}
          onChange={(e) => engine.setDocProps({ name: e.target.value }, 'Rename')}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          title="Painting name"
        />
        {engine.dirty && <span className="oc-paint-dirty" title="Unsaved changes" />}
        <div className="oc-photobar__spacer" />
        <IconButton onClick={() => engine.undo()} disabled={!engine.history.canUndo} title="Undo  (Ctrl Z)">
          <Undo2 size={16} />
        </IconButton>
        <IconButton onClick={() => engine.redo()} disabled={!engine.history.canRedo} title="Redo  (Ctrl Shift Z)">
          <Redo2 size={16} />
        </IconButton>
        <IconButton onClick={() => guard() && setDialog('new')} title="New canvas  (Ctrl N)">
          <FilePlus2 size={16} />
        </IconButton>
        <IconButton onClick={() => guard() && openInput.current?.click()} title="Open painting or image  (Ctrl O)">
          <FolderOpen size={16} />
        </IconButton>
        <IconButton onClick={() => void save()} title="Save layered painting (.novapaint)  (Ctrl S)">
          <Save size={16} />
        </IconButton>
        <IconButton onClick={() => importInput.current?.click()} title="Import image as a layer">
          <ImagePlus size={16} />
        </IconButton>
        <span className="oc-paint-bar-sep" />
        <Button
          size="sm"
          variant={doc.tile ? 'primary' : 'default'}
          onClick={() => engine.setDocProps({ tile: !doc.tile }, doc.tile ? 'Tile Mode Off' : 'Tile Mode On')}
          title="Tile mode: paint seamless textures — strokes wrap around the edges"
        >
          <Grid3x3 size={14} /> Tile
        </Button>
        <Button size="sm" onClick={() => setDialog('texture')} title="Generate a seamless material texture">
          <Sparkles size={14} /> Textures
        </Button>
        <Button size="sm" onClick={() => setDialog('pbr')} title="Bake and export PBR maps (normal, height, roughness, AO)">
          <Box size={14} /> PBR
        </Button>
        <Button size="sm" variant={showTimeline ? 'primary' : 'default'} onClick={() => setShowTimeline((v) => !v)} title="Frame-by-frame animation">
          <Film size={14} /> Animate
        </Button>
        <Button variant="primary" onClick={() => setDialog('export')} title="Export  (Ctrl Shift E)">
          <Download size={16} /> Export
        </Button>
        <WindowControls />
      </div>

      <OptionsBar engine={engine} tool={tool} brush={effectiveBrush} setBrush={setBrush} />

      <div className="oc-paint-body">
        <ToolRail tool={tool} onTool={setTool} engine={engine} onSwap={swap} />

        <div className="oc-paint-center">
          <div className="oc-paint-canvaswrap">
            <PaintCanvas
              ref={canvasRef}
              engine={engine}
              tool={tool}
              brush={effectiveBrush}
              playing={playing}
              onPick={(hex) => {
                setColor(hex);
                commitRecent(hex);
              }}
              onMessage={(m) => notify(m, 'info')}
              onZoom={setZoom}
              onText={(at) => setTextEdit(at)}
            />
            {textEdit && (
              <TextEntry
                at={textEdit}
                onDone={(text) => {
                  const at = textEdit;
                  setTextEdit(null);
                  if (at.shape) {
                    if (!text.trim()) engine.deleteShape(at.shape.id);
                    else if (text !== at.shape.text) engine.updateShape(at.shape.id, { text }, 'Edit Text');
                    return;
                  }
                  if (!text.trim()) return;
                  const o = engine.opts;
                  engine.addShape({
                    ...engine.makeShape('text', at.doc.x, at.doc.y, 0, 0),
                    text,
                    fill: engine.primary,
                    stroke: o.shapeStroke ? engine.secondary : null,
                    strokeWidth: Math.max(1, Math.round(o.fontSize / 24)),
                    fontFamily: o.fontFamily,
                    fontSize: o.fontSize,
                    fontWeight: o.fontWeight,
                  });
                }}
                font={textEdit.shape ? `${textEdit.shape.fontWeight ?? 700} ${(textEdit.shape.fontSize ?? 64) * zoom}px ${textEdit.shape.fontFamily}` : `${engine.opts.fontWeight} ${engine.opts.fontSize * zoom}px ${engine.opts.fontFamily}`}
                color={textEdit.shape?.fill ?? engine.primary}
                initial={textEdit.shape?.text ?? ''}
              />
            )}
            <div className="oc-paint-zoom">
              <button onClick={() => canvasRef.current?.zoomBy(0.8)} title="Zoom out  (Ctrl −)">
                <ZoomOut size={14} />
              </button>
              <button onClick={() => canvasRef.current?.actual()} title="Actual size  (Ctrl 1)">
                {Math.round(zoom * 100)}%
              </button>
              <button onClick={() => canvasRef.current?.zoomBy(1.25)} title="Zoom in  (Ctrl +)">
                <ZoomIn size={14} />
              </button>
              <button onClick={() => canvasRef.current?.fit()} title="Fit to screen  (Ctrl 0)">
                <Maximize size={14} />
              </button>
            </div>
          </div>
          {showTimeline && <Timeline engine={engine} playing={playing} onPlay={setPlaying} />}
        </div>

        <aside className="oc-paint-side">
          <div className="oc-paint-side__tabs">
            <button data-active={sideTab === 'brushes'} onClick={() => setSideTab('brushes')}>
              Brushes
            </button>
            <button data-active={sideTab === 'color'} onClick={() => setSideTab('color')}>
              <span className="oc-paint-side__chip" style={{ background: engine.primary }} /> Colour
            </button>
          </div>
          <div className="oc-paint-side__top">
            {sideTab === 'brushes' ? (
              <BrushPanel
                brush={brush}
                custom={custom}
                onSelect={selectBrush}
                setBrush={setBrush}
                onSaveCustom={() => {
                  const name = `${brush.name.replace(/ \(custom.*\)$/, '')} (custom ${custom.length + 1})`;
                  const b: BrushSettings = { ...brush, id: `custom-${Date.now()}`, name, category: 'My Brushes' };
                  const next = [...custom, b];
                  setCustom(next);
                  saveCustomBrushes(next);
                  setBrushState(b);
                  notify(`Saved “${name}”`, 'success', 'Find it under My Brushes.');
                }}
                onDeleteCustom={(id) => {
                  const next = custom.filter((b) => b.id !== id);
                  setCustom(next);
                  saveCustomBrushes(next);
                }}
              />
            ) : (
              <ColorPanel engine={engine} recent={recent} onColor={setColor} />
            )}
          </div>
          <ShapePanel engine={engine} />
          <div className="oc-paint-side__layers">
            <div className="oc-paint-side__head">
              Layers
              <span className="oc-paint-side__menu">
                <select
                  className="oc-paint-select"
                  value=""
                  onChange={(e) => {
                    const v = e.target.value;
                    e.target.value = '';
                    if (v === 'clear') engine.clearLayer();
                    if (v === 'fill') engine.fillLayer(engine.primary);
                    if (v === 'seamless') textureOp('Make Seamless', (c) => makeSeamless(c));
                    if (v === 'offset') textureOp('Offset Half', offsetHalf);
                    if (v === 'invert') filter('Invert', (d, i) => ((d[i] = 255 - d[i]!), (d[i + 1] = 255 - d[i + 1]!), (d[i + 2] = 255 - d[i + 2]!)));
                    if (v === 'gray')
                      filter('Desaturate', (d, i) => {
                        const l = d[i]! * 0.299 + d[i + 1]! * 0.587 + d[i + 2]! * 0.114;
                        d[i] = d[i + 1] = d[i + 2] = l;
                      });
                    if (v === 'paper') engine.setDocProps({ background: doc.background ? null : '#ffffff' }, 'Paper');
                  }}
                  title="Layer actions"
                >
                  <option value="" disabled>
                    Actions…
                  </option>
                  <option value="fill">Fill with colour</option>
                  <option value="clear">Clear layer</option>
                  <option value="seamless">Make seamless (texture)</option>
                  <option value="offset">Offset by half (check seams)</option>
                  <option value="invert">Invert colours</option>
                  <option value="gray">Desaturate</option>
                  <option value="paper">{doc.background ? 'Transparent paper' : 'White paper'}</option>
                </select>
              </span>
            </div>
            <LayersPanel engine={engine} />
          </div>
        </aside>
      </div>

      <div className="oc-paint-status">
        <span>
          {doc.width} × {doc.height}px
        </span>
        <span>{L ? `${L.name}${engine.editMask ? ' · editing mask' : ''}${L.kind === 'vector' ? ' · vector' : ''}` : 'No layer'}</span>
        {doc.tile && <span>Tile mode</span>}
        {engine.opts.symmetry && <span>Symmetry</span>}
        {doc.frameCount > 1 && (
          <span>
            Frame {engine.frame + 1}/{doc.frameCount} · {doc.fps} fps
          </span>
        )}
        <span className="oc-paint-status__spacer" />
        <span>B brush · E eraser · S smudge · G fill · [ ] size · X swap · Space pan</span>
      </div>

      <input
        ref={openInput}
        type="file"
        hidden
        accept=".novapaint,image/png,image/jpeg,image/webp,image/gif,image/bmp"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void open(f);
        }}
      />
      <input
        ref={importInput}
        type="file"
        hidden
        accept="image/*"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void importImage(f);
        }}
      />

      {dialog === 'new' && <NewCanvasDialog onCreate={newDoc} onClose={() => setDialog(null)} />}
      {dialog === 'texture' && <TextureDialog engine={engine} notify={notify} onClose={() => setDialog(null)} />}
      {dialog === 'pbr' && <PbrDialog engine={engine} notify={notify} onClose={() => setDialog(null)} />}
      {dialog === 'export' && <ExportDialog engine={engine} notify={notify} onClose={() => setDialog(null)} />}
    </div>
  );
}

function TextEntry({ at, onDone, font, color, initial }: { at: { screen: Pt }; onDone: (text: string) => void; font: string; color: string; initial: string }) {
  const [text, setText] = useState(initial);
  const done = useRef(false);
  const finish = () => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };
  return (
    <textarea
      className="oc-paint-textentry"
      autoFocus
      value={text}
      style={{ left: at.screen.x, top: at.screen.y, font, color }}
      rows={Math.max(1, text.split('\n').length)}
      placeholder="Type…"
      onChange={(e) => setText(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          finish();
        }
        if (e.key === 'Escape') {
          done.current = true;
          onDone(initial);
        }
      }}
    />
  );
}
