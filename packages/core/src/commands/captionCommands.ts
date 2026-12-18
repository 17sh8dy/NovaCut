/**
 * Captions on the timeline.
 *
 * A caption is an ordinary text clip on a track whose `role` is 'captions'. Building them out of
 * text clips (rather than the older, never-rendered `Sequence.captions` list) means they preview,
 * export, burn in, restyle, trim and undo exactly like every other title — there is no second
 * text renderer to keep in step.
 *
 * The compositor draws one clip per track per frame, so cues that overlap in time (two people
 * talking at once) are spread over as many caption tracks as the overlap needs.
 */

import { newTrackId } from '../model/ids.js';
import { seconds, toSeconds } from '../model/time.js';
import { createTextClip } from '../model/factory.js';
import { findTextPreset } from '../model/textPresets.js';
import { constant, type Clip, type Sequence, type TextStyle, type Track } from '../model/types.js';
import type { SubtitleCue } from '../io/subtitles.js';
import type { Command } from './history.js';
import { updateSequence } from './mutations.js';

export type CaptionLook = 'clean' | 'boxed' | 'bold';

export const CAPTION_LOOKS: readonly { id: CaptionLook; label: string; hint: string }[] = [
  { id: 'clean', label: 'Clean', hint: 'White with a soft shadow' },
  { id: 'boxed', label: 'Boxed', hint: 'On a dark bar, readable over anything' },
  { id: 'bold', label: 'Bold', hint: 'Heavy yellow with an outline' },
];

/** A caption look at the size a 1080-line frame wants; `captionStyle` scales it to the sequence. */
function lookStyle(look: CaptionLook): Partial<TextStyle> {
  const clean = findTextPreset('caption')?.style ?? {};
  switch (look) {
    case 'boxed':
      return { ...clean, fontSize: 44, shadow: undefined, background: { color: '#000000b8', padding: 16, radius: 8 } };
    case 'bold':
      return {
        ...clean,
        fontSize: 52,
        fontWeight: 800,
        color: '#ffe14d',
        stroke: { color: '#000000', width: 5 },
        shadow: { color: '#000000aa', blur: 6, x: 0, y: 3 },
      };
    default:
      return { ...clean };
  }
}

/** The look, scaled so captions are the same share of the frame at 720p, 4K or vertical 1080×1920. */
export function captionStyle(look: CaptionLook, seq: Pick<Sequence, 'width' | 'height'>): Partial<TextStyle> {
  const style = lookStyle(look);
  const k = Math.min(seq.width, seq.height) / 1080;
  return {
    ...style,
    fontSize: Math.round((style.fontSize ?? 46) * k),
    ...(style.stroke ? { stroke: { ...style.stroke, width: Math.max(1, Math.round(style.stroke.width * k)) } } : {}),
    ...(style.background
      ? { background: { ...style.background, padding: Math.round(style.background.padding * k), radius: Math.round(style.background.radius * k) } }
      : {}),
  };
}

/** Vertical offset (from frame centre, +down) that keeps a caption's BOTTOM edge at a fixed margin. */
function captionY(seq: Pick<Sequence, 'height'>, style: Partial<TextStyle>, text: string): number {
  const lines = Math.max(1, text.split('\n').length);
  const block = lines * (style.fontSize ?? 46) * (style.lineHeight ?? 1.25) + 2 * (style.background?.padding ?? 0);
  return Math.round(seq.height / 2 - seq.height * 0.075 - block / 2);
}

export function createCaptionClip(cue: SubtitleCue, style: Partial<TextStyle>, seq: Pick<Sequence, 'height'>): Clip {
  const start = seconds(cue.start);
  const clip = createTextClip(start, cue.text, Math.max(1, seconds(cue.end) - start));
  clip.name = cue.text.replace(/\n/g, ' ').slice(0, 32);
  if (clip.text) clip.text = { ...clip.text, ...style, align: 'center', content: cue.text };
  clip.transform = { ...clip.transform, y: constant(captionY(seq, style, cue.text)) };
  return clip;
}

/** Spread cues over the fewest tracks so that no two on one track overlap. */
function laneCues(cues: readonly SubtitleCue[]): SubtitleCue[][] {
  const lanes: { end: number; cues: SubtitleCue[] }[] = [];
  for (const cue of [...cues].sort((a, b) => a.start - b.start)) {
    const lane = lanes.find((l) => l.end <= cue.start + 1e-6);
    if (lane) {
      lane.cues.push(cue);
      lane.end = cue.end;
    } else lanes.push({ end: cue.end, cues: [cue] });
  }
  return lanes.map((l) => l.cues);
}

export const isCaptionTrack = (t: Track): boolean => t.role === 'captions';

export interface ImportCaptionsOptions {
  look?: CaptionLook;
  /** Replace the clips on existing caption tracks instead of adding a new set. Default true. */
  replace?: boolean;
  /** Shift every cue by this many seconds (negative = earlier). Cues pushed before 0 are dropped. */
  offset?: number;
  /** Track name; extra lanes get " 2", " 3"… Default "Captions". */
  name?: string;
}

/**
 * Put subtitle cues on the timeline as caption clips — one undo step however many cues there are.
 */
export function importCaptions(cues: readonly SubtitleCue[], opts: ImportCaptionsOptions = {}): Command {
  const { look = 'clean', replace = true, offset = 0, name = 'Captions' } = opts;
  return {
    label: cues.length === 1 ? 'Import Caption' : `Import ${cues.length} Captions`,
    apply: (project) => {
      const shifted = cues
        .map((c) => ({ ...c, start: c.start + offset, end: c.end + offset }))
        .filter((c) => c.end > 0)
        .map((c) => ({ ...c, start: Math.max(0, c.start) }));
      if (shifted.length === 0) return project;
      return updateSequence(project, project.activeSequenceId, (seq) => {
        const style = captionStyle(look, seq);
        const lanes = laneCues(shifted).map((lane) => lane.map((c) => createCaptionClip(c, style, seq)));
        const kept = replace ? seq.tracks.filter((t) => !isCaptionTrack(t)) : seq.tracks;
        const existing = kept.filter(isCaptionTrack).length;
        const newTracks: Track[] = lanes.map((clips, i) => ({
          id: newTrackId(),
          kind: 'video',
          name: existing + i === 0 ? name : `${name} ${existing + i + 1}`,
          clips,
          transitions: [],
          muted: false,
          hidden: false,
          locked: false,
          solo: false,
          height: 56,
          color: 'yellow',
          role: 'captions',
        }));
        // Caption tracks sit above every other video track, so they draw over the footage.
        const videos = kept.filter((t) => t.kind === 'video');
        const audios = kept.filter((t) => t.kind === 'audio');
        return { ...seq, tracks: [...videos, ...newTracks, ...audios] };
      });
    },
  };
}

/** Restyle every caption clip in one undo step, keeping each clip's text and timing. */
export function setCaptionLook(look: CaptionLook): Command {
  return {
    label: 'Caption Style',
    apply: (project) => {
      const seq = project.sequences.find((s) => s.id === project.activeSequenceId);
      if (!seq || !seq.tracks.some((t) => isCaptionTrack(t) && t.clips.length > 0)) return project;
      return updateSequence(project, seq.id, (s) => {
        const style = captionStyle(look, s);
        return {
          ...s,
          tracks: s.tracks.map((t) =>
            !isCaptionTrack(t)
              ? t
              : {
                  ...t,
                  clips: t.clips.map((c) => {
                    if (c.kind !== 'text' || !c.text) return c;
                    const text = c.text.content;
                    return {
                      ...c,
                      text: { ...c.text, stroke: undefined, background: undefined, shadow: undefined, ...style, content: text },
                      transform: { ...c.transform, y: constant(captionY(s, style, text)) },
                    };
                  }),
                },
          ),
        };
      });
    },
  };
}

/** Remove every caption track. */
export function clearCaptions(): Command {
  return {
    label: 'Clear Captions',
    apply: (project) => {
      const seq = project.sequences.find((s) => s.id === project.activeSequenceId);
      if (!seq || !seq.tracks.some(isCaptionTrack)) return project;
      return updateSequence(project, seq.id, (s) => ({ ...s, tracks: s.tracks.filter((t) => !isCaptionTrack(t)) }));
    },
  };
}

/** A caption on the timeline, as the Captions panel lists it. */
export interface CaptionEntry {
  clipId: Clip['id'];
  trackId: Track['id'];
  start: number;
  end: number;
  text: string;
}

/** Every caption clip in time order (seconds), for listing and for writing an SRT. */
export function listCaptions(seq: Sequence): CaptionEntry[] {
  const out: CaptionEntry[] = [];
  for (const t of seq.tracks) {
    if (!isCaptionTrack(t)) continue;
    for (const c of t.clips) {
      if (c.kind !== 'text' || !c.text || !c.enabled) continue;
      out.push({ clipId: c.id, trackId: t.id, start: toSeconds(c.start), end: toSeconds(c.start + c.duration), text: c.text.content });
    }
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}
