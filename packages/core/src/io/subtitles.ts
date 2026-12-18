/**
 * Subtitle files: reading SRT / WebVTT into cues, and writing cues back out as SRT.
 *
 * Pure text in, plain data out — no DOM, no file system — so the same code runs in the renderer
 * (a file picked or dropped on the Captions panel), in a test, or on a server.
 *
 * The parser is deliberately forgiving, because subtitle files in the wild are: Windows and Unix
 * line endings, a byte-order mark, missing or out-of-order cue numbers, `.` instead of `,` before
 * the milliseconds, hours left off, blank lines inside a cue, HTML-ish styling tags (<i>, <b>,
 * <font color=…>) and ASS override blocks ({\an8}). Whatever it cannot read as a cue it skips,
 * rather than failing the whole file over one bad block.
 */

export interface SubtitleCue {
  /** Seconds from the start of the video. */
  start: number;
  /** Seconds from the start of the video; always greater than `start`. */
  end: number;
  /** The cue's text, lines separated by "\n", styling tags removed. */
  text: string;
}

export type SubtitleFormat = 'srt' | 'vtt';

/** `01:02:03,456`, `02:03.456`, `1:02:03.4` → seconds. NaN when it isn't a timestamp. */
export function parseTimestamp(value: string): number {
  const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?\s*$/.exec(value);
  if (!m) return NaN;
  const [, h, min, s, frac] = m;
  const ms = frac ? Number(frac.padEnd(3, '0')) : 0;
  return Number(h ?? 0) * 3600 + Number(min) * 60 + Number(s) + ms / 1000;
}

/** Seconds → `HH:MM:SS,mmm` (SRT) or `HH:MM:SS.mmm` (VTT). */
export function formatTimestamp(secondsValue: number, format: SubtitleFormat = 'srt'): string {
  const totalMs = Math.max(0, Math.round(secondsValue * 1000));
  const ms = totalMs % 1000;
  const totalS = Math.floor(totalMs / 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const hms = `${pad(Math.floor(totalS / 3600))}:${pad(Math.floor(totalS / 60) % 60)}:${pad(totalS % 60)}`;
  return `${hms}${format === 'srt' ? ',' : '.'}${pad(ms, 3)}`;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Remove styling markup a text clip can't show, and tidy whitespace line by line. */
export function cleanCueText(raw: string): string {
  return raw
    .replace(/\{\\[^}]*\}/g, '') // ASS/SSA override blocks: {\an8}, {\i1}
    .replace(/<[^>]+>/g, '') // <i>, </b>, <font color="…">, VTT <c.yellow>, <00:01.000>
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e: string) => ENTITIES[e] ?? _)
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter((l) => l.length > 0)
    .join('\n');
}

const ARROW = /^\s*(\S+)\s*-->\s*(\S+)/;

/**
 * Parse SRT or WebVTT text into cues sorted by start time.
 *
 * Works on the timing line ("start --> end") rather than on the cue number, so files with
 * missing, duplicated or renumbered indices read the same. Cues with no text or with an end
 * at or before their start are dropped.
 */
export function parseSubtitles(input: string): SubtitleCue[] {
  const lines = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const cues: SubtitleCue[] = [];
  let i = 0;
  while (i < lines.length) {
    const timing = ARROW.exec(lines[i]!);
    if (!timing) {
      i++;
      continue;
    }
    const start = parseTimestamp(timing[1]!);
    const end = parseTimestamp(timing[2]!);
    i++;
    // The cue's text runs until a blank line followed by another cue (or the end). A blank line
    // inside a cue is tolerated as long as the next non-blank line isn't a new cue.
    const body: string[] = [];
    while (i < lines.length) {
      const line = lines[i]!;
      if (line.trim() === '') {
        let j = i + 1;
        while (j < lines.length && lines[j]!.trim() === '') j++;
        const next = lines[j];
        const after = lines[j + 1];
        const nextIsCue =
          next === undefined || ARROW.test(next) || (/^\s*\d+\s*$/.test(next) && after !== undefined && ARROW.test(after));
        if (nextIsCue || /^(NOTE|STYLE|REGION)\b/.test(next ?? '')) break;
        i = j;
        continue;
      }
      if (ARROW.test(line)) break; // a timing line with no blank before it: a new cue
      body.push(line);
      i++;
    }
    // A trailing bare number in the body is the NEXT cue's index when the blank line was missing.
    if (body.length > 0 && /^\s*\d+\s*$/.test(body[body.length - 1]!) && ARROW.test(lines[i] ?? '')) body.pop();
    const text = cleanCueText(body.join('\n'));
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) cues.push({ start, end, text });
  }
  return cues.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Write cues as an SRT file (CRLF line endings, numbered from 1). */
export function formatSrt(cues: readonly SubtitleCue[]): string {
  return (
    [...cues]
      .sort((a, b) => a.start - b.start)
      .map((c, n) => `${n + 1}\r\n${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\r\n${c.text.replace(/\n/g, '\r\n')}`)
      .join('\r\n\r\n') + '\r\n'
  );
}

/** Write cues as a WebVTT file. */
export function formatVtt(cues: readonly SubtitleCue[]): string {
  const body = [...cues]
    .sort((a, b) => a.start - b.start)
    .map((c) => `${formatTimestamp(c.start, 'vtt')} --> ${formatTimestamp(c.end, 'vtt')}\n${c.text}`)
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}
