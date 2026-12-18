/**
 * The Paint Studio canvas: draws the composite at the current zoom and pan, and turns pointer
 * input into engine calls in document coordinates.
 *
 * Drawing runs on requestAnimationFrame off the engine's change signal, not through React, so a
 * stroke is one composite per display frame however many pointer events arrive.
 */

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { drawShape, shapeBounds, SHAPE_TOOLS, type PaintEngine, type PaintTool } from './engine.js';
import type { BrushSettings } from './brushes.js';
import type { Pt, VectorShape } from './model.js';

export interface CanvasHandle {
  fit(): void;
  actual(): void;
  zoomBy(k: number): void;
}

interface Props {
  engine: PaintEngine;
  tool: PaintTool;
  /** The brush the current tool paints with (mode already set for eraser/smudge). */
  brush: BrushSettings;
  onPick: (hex: string) => void;
  onMessage: (text: string) => void;
  onZoom: (z: number) => void;
  /** Text tool: ask the editor to place / edit a text shape at a screen and doc position. */
  onText: (at: { doc: Pt; screen: Pt; shape?: VectorShape }) => void;
  playing: boolean;
}

function checker(g: CanvasRenderingContext2D): CanvasPattern | null {
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const k = c.getContext('2d')!;
  k.fillStyle = '#d8d8d8';
  k.fillRect(0, 0, 16, 16);
  k.fillStyle = '#f4f4f4';
  k.fillRect(0, 0, 8, 8);
  k.fillRect(8, 8, 8, 8);
  return g.createPattern(c, 'repeat');
}

export const PaintCanvas = forwardRef<CanvasHandle, Props>(function PaintCanvas(
  { engine, tool, brush, onPick, onMessage, onZoom, onText, playing },
  ref,
) {
  const wrap = useRef<HTMLDivElement>(null);
  const cvs = useRef<HTMLCanvasElement>(null);
  const view = useRef({ zoom: 1, x: 0, y: 0 });
  const pointer = useRef<{ x: number; y: number; inside: boolean }>({ x: 0, y: 0, inside: false });
  const action = useRef<'paint' | 'drag' | 'pan' | 'pick' | null>(null);
  const panStart = useRef({ x: 0, y: 0, vx: 0, vy: 0 });
  const space = useRef(false);
  const frameReq = useRef(0);
  const [cursor, setCursor] = useState('crosshair');
  const props = useRef({ tool, brush, onPick, onMessage, onZoom, onText, playing });
  props.current = { tool, brush, onPick, onMessage, onZoom, onText, playing };

  const toDoc = (sx: number, sy: number): Pt => ({ x: (sx - view.current.x) / view.current.zoom, y: (sy - view.current.y) / view.current.zoom });

  const schedule = () => {
    if (frameReq.current) return;
    frameReq.current = requestAnimationFrame(() => {
      frameReq.current = 0;
      draw();
    });
  };

  const setZoom = (z: number, cx: number, cy: number) => {
    const v = view.current;
    const nz = Math.max(0.02, Math.min(32, z));
    const before = toDoc(cx, cy);
    v.zoom = nz;
    v.x = cx - before.x * nz;
    v.y = cy - before.y * nz;
    props.current.onZoom(nz);
    schedule();
  };

  const fit = () => {
    const el = wrap.current;
    if (!el) return;
    const { width: W, height: H } = engine.doc;
    const z = Math.min((el.clientWidth - 64) / W, (el.clientHeight - 64) / H, 4);
    view.current = { zoom: z, x: (el.clientWidth - W * z) / 2, y: (el.clientHeight - H * z) / 2 };
    props.current.onZoom(z);
    schedule();
  };

  useImperativeHandle(ref, () => ({
    fit,
    actual: () => {
      const el = wrap.current;
      if (el) setZoom(1, el.clientWidth / 2, el.clientHeight / 2);
    },
    zoomBy: (k: number) => {
      const el = wrap.current;
      if (el) setZoom(view.current.zoom * k, el.clientWidth / 2, el.clientHeight / 2);
    },
  }));

  // Fit whenever a different document arrives.
  const docRef = useRef(engine.doc);
  useEffect(() => {
    fit();
    return engine.subscribe(() => {
      if (docRef.current !== engine.doc) {
        docRef.current = engine.doc;
        fit();
      }
      schedule();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const c = cvs.current;
      if (!c) return;
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(el.clientWidth * dpr);
      c.height = Math.round(el.clientHeight * dpr);
      c.style.width = `${el.clientWidth}px`;
      c.style.height = `${el.clientHeight}px`;
      schedule();
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(schedule, [tool, brush, playing]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) {
        space.current = true;
        setCursor('grab');
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        space.current = false;
        setCursor(cursorFor(props.current.tool));
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  useEffect(() => setCursor(cursorFor(tool)), [tool]);

  function draw() {
    const c = cvs.current;
    if (!c) return;
    const g = c.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    const { zoom, x, y } = view.current;
    const { doc } = engine;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, c.width, c.height);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const composite = engine.refreshDisplay();
    const W = doc.width * zoom;
    const H = doc.height * zoom;
    g.imageSmoothingEnabled = zoom < 2;
    g.imageSmoothingQuality = 'high';
    const tiles = doc.tile && !props.current.playing ? [-1, 0, 1] : [0];
    for (const ox of tiles)
      for (const oy of tiles) {
        const tx = x + ox * W;
        const ty = y + oy * H;
        g.save();
        if (!doc.background) {
          g.fillStyle = checker(g) ?? '#eee';
          g.translate(tx, ty);
          g.fillRect(0, 0, W, H);
          g.translate(-tx, -ty);
        }
        g.drawImage(composite, tx, ty, W, H);
        if (ox !== 0 || oy !== 0) {
          g.fillStyle = 'rgba(0,0,0,0.28)';
          g.fillRect(tx, ty, W, H);
        }
        g.restore();
      }
    // Onion skin: neighbouring frames, tinted, under nothing — just over the paper.
    if (engine.opts.onion && doc.frameCount > 1 && !props.current.playing) {
      g.save();
      g.globalAlpha = 0.3;
      const prev = engine.onionFrame(engine.frame - 1, '#ff3b5c');
      if (prev) g.drawImage(prev, x, y, W, H);
      const next = engine.onionFrame(engine.frame + 1, '#1fb36b');
      if (next) g.drawImage(next, x, y, W, H);
      g.restore();
    }
    g.strokeStyle = 'rgba(0,0,0,0.35)';
    g.lineWidth = 1;
    g.strokeRect(x - 0.5, y - 0.5, W + 1, H + 1);
    if (doc.tile) {
      g.setLineDash([4, 4]);
      g.strokeStyle = 'rgba(255,255,255,0.55)';
      g.strokeRect(x, y, W, H);
      g.setLineDash([]);
    }

    // Overlays in document space.
    g.save();
    g.translate(x, y);
    g.scale(zoom, zoom);
    const t = props.current.tool;
    const draft = SHAPE_TOOLS.includes(t) ? engine.draftShape(t) : null;
    if (draft) drawShape(g, draft);
    if (engine.drag?.kind === 'gradient') {
      g.strokeStyle = '#fff';
      g.lineWidth = 2 / zoom;
      g.setLineDash([6 / zoom, 4 / zoom]);
      g.beginPath();
      g.moveTo(engine.drag.start.x, engine.drag.start.y);
      g.lineTo(engine.drag.current.x, engine.drag.current.y);
      g.stroke();
      g.setLineDash([]);
    }
    if (engine.penDraft.length > 0) {
      g.strokeStyle = '#2f80ff';
      g.lineWidth = 2 / zoom;
      g.beginPath();
      engine.penDraft.forEach((p, i) => (i === 0 ? g.moveTo(p.x, p.y) : g.lineTo(p.x, p.y)));
      if (pointer.current.inside) {
        const p = toDoc(pointer.current.x, pointer.current.y);
        g.lineTo(p.x, p.y);
      }
      g.stroke();
      for (const p of engine.penDraft) {
        g.fillStyle = '#fff';
        g.fillRect(p.x - 4 / zoom, p.y - 4 / zoom, 8 / zoom, 8 / zoom);
        g.strokeRect(p.x - 4 / zoom, p.y - 4 / zoom, 8 / zoom, 8 / zoom);
      }
    }
    const sel = engine.selectedShape;
    if (sel && (t === 'move' || t === 'text' || SHAPE_TOOLS.includes(t) || t === 'pen')) {
      const bb = shapeBounds(sel);
      g.strokeStyle = '#2f80ff';
      g.lineWidth = 1.5 / zoom;
      g.setLineDash([5 / zoom, 3 / zoom]);
      g.strokeRect(bb.x, bb.y, bb.w, bb.h);
      g.setLineDash([]);
      if (t === 'move') {
        const r = 6 / zoom;
        g.fillStyle = '#fff';
        g.fillRect(bb.x + bb.w - r, bb.y + bb.h - r, r * 2, r * 2);
        g.strokeRect(bb.x + bb.w - r, bb.y + bb.h - r, r * 2, r * 2);
      }
    }
    g.restore();

    // Brush outline.
    const b = props.current.brush;
    if (pointer.current.inside && (t === 'brush' || t === 'eraser' || t === 'smudge') && !space.current) {
      const r = Math.max(1.5, (b.size * zoom) / 2);
      g.save();
      g.translate(pointer.current.x, pointer.current.y);
      g.rotate((b.angle * Math.PI) / 180);
      g.scale(1, b.roundness);
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 2);
      g.lineWidth = 1 / Math.max(0.2, b.roundness);
      g.strokeStyle = 'rgba(0,0,0,0.6)';
      g.stroke();
      g.beginPath();
      g.arc(0, 0, Math.max(0.5, r - 1), 0, Math.PI * 2);
      g.strokeStyle = 'rgba(255,255,255,0.8)';
      g.stroke();
      g.restore();
      if (engine.opts.symmetry) {
        g.save();
        g.setLineDash([4, 4]);
        g.strokeStyle = 'rgba(47,128,255,0.6)';
        g.beginPath();
        g.moveTo(x + W / 2, y);
        g.lineTo(x + W / 2, y + H);
        g.stroke();
        g.restore();
      }
    }
  }

  const localXY = (e: React.PointerEvent | PointerEvent): { x: number; y: number } => {
    const r = cvs.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const pressureOf = (e: PointerEvent | React.PointerEvent) => (e.pointerType === 'pen' ? Math.max(0.02, e.pressure || 0.5) : 1);

  const onPointerDown = (e: React.PointerEvent) => {
    if (props.current.playing) return;
    const p = localXY(e);
    const d = toDoc(p.x, p.y);
    const tool = props.current.tool;
    engine.handleRadius = 10 / view.current.zoom;
    try {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* a pointer the browser no longer tracks: painting still works, just without capture */
    }
    if (e.button === 1 || space.current || tool === 'hand') {
      action.current = 'pan';
      panStart.current = { x: p.x, y: p.y, vx: view.current.x, vy: view.current.y };
      setCursor('grabbing');
      return;
    }
    if (e.button !== 0) return;
    const say = (msg: string | null) => msg && props.current.onMessage(msg);
    if ((tool === 'brush' && e.altKey) || tool === 'picker') {
      action.current = 'pick';
      const hex = engine.pick(d.x, d.y);
      if (hex) props.current.onPick(hex);
      return;
    }
    switch (tool) {
      case 'brush':
      case 'eraser':
      case 'smudge': {
        const err = engine.beginStroke({ ...d, pressure: pressureOf(e) }, props.current.brush, engine.primary);
        if (err) say(err);
        else action.current = 'paint';
        return;
      }
      case 'fill':
        say(engine.fill(d.x, d.y, engine.primary));
        return;
      case 'pen':
        if (e.detail >= 2) engine.finishPen(false);
        else engine.penClick(d);
        return;
      case 'text': {
        const L = engine.layer;
        const hit = L?.kind === 'vector' ? [...L.shapes].reverse().find((s) => {
          if (s.type !== 'text') return false;
          const bb = shapeBounds(s);
          return d.x >= bb.x && d.x <= bb.x + bb.w && d.y >= bb.y && d.y <= bb.y + bb.h;
        }) : undefined;
        props.current.onText({ doc: hit ? { x: hit.x, y: hit.y } : d, screen: hit ? { x: view.current.x + hit.x * view.current.zoom, y: view.current.y + hit.y * view.current.zoom } : p, shape: hit });
        return;
      }
      default: {
        const err = engine.beginDrag(tool, d, e.shiftKey, e.altKey);
        if (err) say(err);
        else action.current = 'drag';
      }
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = localXY(e);
    pointer.current = { ...p, inside: true };
    const a = action.current;
    if (a === 'pan') {
      view.current.x = panStart.current.vx + p.x - panStart.current.x;
      view.current.y = panStart.current.vy + p.y - panStart.current.y;
      schedule();
      return;
    }
    if (a === 'paint') {
      const native = e.nativeEvent;
      const events = typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [];
      const list = events.length ? events : [native];
      engine.moveStroke(list.map((ev) => ({ ...toDoc(localXY(ev).x, localXY(ev).y), pressure: pressureOf(ev) })));
      return;
    }
    if (a === 'pick') {
      const d = toDoc(p.x, p.y);
      const hex = engine.pick(d.x, d.y);
      if (hex) props.current.onPick(hex);
      return;
    }
    if (a === 'drag') {
      engine.moveDrag(toDoc(p.x, p.y), e.shiftKey, e.altKey);
      return;
    }
    schedule(); // brush outline / pen rubber band follow the pointer
  };

  const onPointerUp = () => {
    const a = action.current;
    action.current = null;
    if (a === 'pan') setCursor(space.current ? 'grab' : cursorFor(props.current.tool));
    if (a === 'paint') engine.endStroke();
    if (a === 'drag') engine.endDrag(props.current.tool);
  };

  const onWheel = (e: React.WheelEvent) => {
    const p = localXY(e as unknown as PointerEvent);
    if (e.shiftKey && !e.ctrlKey) {
      view.current.x -= e.deltaY;
      schedule();
      return;
    }
    setZoom(view.current.zoom * Math.exp(-e.deltaY * 0.0015), p.x, p.y);
  };

  return (
    <div className="oc-paint-stage" ref={wrap} style={{ cursor }}>
      <canvas
        ref={cvs}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => {
          pointer.current.inside = false;
          schedule();
        }}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
      />
    </div>
  );
});

function cursorFor(tool: PaintTool): string {
  switch (tool) {
    case 'hand':
      return 'grab';
    case 'move':
      return 'move';
    case 'text':
      return 'text';
    case 'brush':
    case 'eraser':
    case 'smudge':
      return 'none';
    case 'picker':
      return 'copy';
    default:
      return 'crosshair';
  }
}
