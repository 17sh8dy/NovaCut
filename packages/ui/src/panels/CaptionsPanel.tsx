/**
 * The Captions browser: import an SRT / WebVTT file onto the timeline, read and correct the
 * captions in a list, restyle them all at once, and write them back out as an SRT.
 *
 * Captions are text clips on 'captions' tracks (see core's captionCommands.ts), so everything
 * else — preview, export, burn-in, trimming one on the timeline, undo — already works on them.
 * This panel is a list view over those clips, not a second copy of them.
 */

import { useMemo, useRef, useState } from 'react';
import { Captions, Download, FileUp, Trash2 } from 'lucide-react';
import {
  CAPTION_LOOKS,
  clearCaptions,
  formatSrt,
  formatTimestamp,
  importCaptions,
  listCaptions,
  parseSubtitles,
  seconds,
  setCaptionLook,
  toSeconds,
  updateClip,
  type CaptionLook,
  type ClipId,
} from '@opencut/core';
import { useAppStore, useStore } from '../state/context.js';
import { Button, EmptyState, Segmented } from '../components/primitives/index.js';
import './captions.css';

const SUBTITLE_EXT = /\.(srt|vtt)$/i;

/** `00:01:02,500` → `1:02.5`: the list needs to be scannable, not a file format. */
function shortTime(s: number): string {
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return `${m}:${sec.toFixed(1).padStart(4, '0')}`;
}

export function CaptionsPanel() {
  const store = useAppStore();
  const project = useStore((s) => s.project);
  const playhead = useStore((s) => s.playhead);
  const selected = useStore((s) => s.selectedClipIds);
  const [look, setLook] = useState<CaptionLook>('clean');
  const [replace, setReplace] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const seq = useMemo(
    () => project.sequences.find((s) => s.id === project.activeSequenceId),
    [project],
  );
  const captions = useMemo(() => (seq ? listCaptions(seq) : []), [seq]);
  const now = toSeconds(playhead);

  const importFile = async (file: File) => {
    if (!SUBTITLE_EXT.test(file.name)) {
      store.getState().notify('Not a subtitle file', 'error', 'Choose an .srt or .vtt file.');
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      store.getState().notify(`Couldn't read ${file.name}`, 'error');
      return;
    }
    const cues = parseSubtitles(text);
    if (cues.length === 0) {
      store.getState().notify('No captions found', 'error', `${file.name} has no timed captions Nova Cut can read.`);
      return;
    }
    store.getState().dispatch(importCaptions(cues, { look, replace }));
    const last = cues[cues.length - 1]!;
    store
      .getState()
      .notify(
        `Imported ${cues.length} caption${cues.length === 1 ? '' : 's'}`,
        'success',
        `${file.name} · runs to ${formatTimestamp(last.end).slice(0, 8)}`,
      );
  };

  const exportSrt = () => {
    if (captions.length === 0) return;
    const blob = new Blob([formatSrt(captions)], { type: 'application/x-subrip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.name || 'captions'}.srt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const seekTo = (clipId: ClipId, start: number) => {
    store.getState().setPlayhead(seconds(start));
    store.getState().selectClip(clipId);
  };

  const editText = (clipId: ClipId, content: string) => {
    if (!seq) return;
    store.getState().dispatch({
      label: 'Edit Caption',
      coalesceKey: `caption:${clipId}`,
      apply: (p) =>
        updateClip(p, seq.id, clipId, (c) =>
          c.text ? { ...c, text: { ...c.text, content }, name: content.replace(/\n/g, ' ').slice(0, 32) } : c,
        ),
    });
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = [...e.dataTransfer.files].find((f) => SUBTITLE_EXT.test(f.name));
    if (file) void importFile(file);
    else store.getState().notify('Drop an .srt or .vtt file here', 'info');
  };

  return (
    <div
      className="oc-browser oc-captions"
      data-dragover={dragOver || undefined}
      onDragOver={(e) => {
        if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <input
        ref={fileRef}
        type="file"
        accept=".srt,.vtt"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void importFile(f);
        }}
      />

      <div className="oc-captions__controls">
        <Button variant="primary" icon={<FileUp size={14} />} onClick={() => fileRef.current?.click()}>
          Import SRT / VTT
        </Button>
        <div className="oc-captions__row">
          <span className="oc-captions__label">Style</span>
          <Segmented
            options={CAPTION_LOOKS.map((l) => ({ value: l.id, label: l.label }))}
            value={look}
            onChange={(v) => {
              setLook(v);
              // Restyle what's already there too: picking a look and seeing nothing change reads as broken.
              if (captions.length > 0) store.getState().dispatch(setCaptionLook(v));
            }}
          />
        </div>
        <label className="oc-captions__check" title="Off: add the file as a second set of captions (another language, say)">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          Replace existing captions on import
        </label>
      </div>

      {captions.length === 0 ? (
        <EmptyState
          icon={<Captions size={36} />}
          title="No captions yet"
          hint="Import an .srt or .vtt file, or drop one here. Each caption becomes a text clip on a Captions track."
        />
      ) : (
        <>
          <div className="oc-section-title">
            <span>
              {captions.length} caption{captions.length === 1 ? '' : 's'}
            </span>
            <span className="oc-captions__actions">
              <button className="oc-captions__icon" title="Export as SRT" onClick={exportSrt}>
                <Download size={14} />
              </button>
              <button
                className="oc-captions__icon"
                title="Remove all captions"
                onClick={() => store.getState().dispatch(clearCaptions())}
              >
                <Trash2 size={14} />
              </button>
            </span>
          </div>
          <ol className="oc-captions__list">
            {captions.map((c) => {
              const live = now >= c.start && now < c.end;
              return (
                <li
                  key={c.clipId}
                  className="oc-caption"
                  data-live={live || undefined}
                  data-selected={selected.includes(c.clipId) || undefined}
                >
                  <button className="oc-caption__time" onClick={() => seekTo(c.clipId, c.start)} title="Go to this caption">
                    {shortTime(c.start)}
                    <span>→ {shortTime(c.end)}</span>
                  </button>
                  <textarea
                    className="oc-caption__text"
                    value={c.text}
                    rows={Math.min(3, c.text.split('\n').length)}
                    onFocus={() => store.getState().selectClip(c.clipId)}
                    onChange={(e) => editText(c.clipId, e.target.value)}
                    onKeyDown={(e) => e.stopPropagation() /* keep Space/Delete from driving the timeline */}
                  />
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}
