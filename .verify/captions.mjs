// SRT/VTT parsing and caption import. Run: npm run verify:captions
import { parseSubtitles, formatSrt, importCaptions, listCaptions, clearCaptions, setCaptionLook, createProject, getActiveSequence } from '@opencut/core';
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.error('FAIL', m); } else console.log('ok  ', m); };

const srt = '\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\n<i>Hello</i> there\r\n\r\n2\r\n00:00:03.000 --> 00:00:05,000\r\n{\\an8}Two &amp; lines\r\nsecond line\r\n\r\n\r\n3\r\n00:00:06,000 --> 00:00:05,000\r\nbackwards\r\n\r\n00:00:07,000 --> 00:00:08,000\r\nno index\r\n\r\nstill same cue\r\n4\r\n00:00:09,000 --> 00:00:10,000\r\nmissing blank\r\n';
const cues = parseSubtitles(srt);
ok(cues.length === 4, `parses 4 good cues (got ${cues.length})`);
ok(cues[0].text === 'Hello there' && cues[0].start === 1 && cues[0].end === 3.5, 'strips tags, reads times');
ok(cues[1].text === 'Two & lines\nsecond line', 'multi-line, ASS block and entity');
ok(cues[2].text === 'no index\nstill same cue', 'blank line inside a cue');
ok(cues[3].text === 'missing blank', 'next index without a blank line');
const vtt = parseSubtitles('WEBVTT\n\nNOTE hi\n\n00:01.500 --> 00:02.000 align:start\n<c.yellow>Hi</c>\n');
ok(vtt.length === 1 && vtt[0].start === 1.5 && vtt[0].text === 'Hi', 'VTT with short timestamps and settings');
ok(parseSubtitles(formatSrt(cues)).map((c) => c.text).join('|') === cues.map((c) => c.text).join('|'), 'SRT round-trips');

let p = createProject();
const before = getActiveSequence(p).tracks.length;
p = importCaptions(cues).apply(p);
let seq = getActiveSequence(p);
const capTracks = seq.tracks.filter((t) => t.role === 'captions');
ok(capTracks.length === 2, `overlapping cues spread over 2 tracks (got ${capTracks.length})`);
ok(seq.tracks.findIndex((t) => t.role === 'captions') > seq.tracks.findLastIndex((t) => t.kind === 'video' && !t.role), 'caption tracks above video');
ok(seq.tracks.findLastIndex((t) => t.role === 'captions') < seq.tracks.findIndex((t) => t.kind === 'audio'), 'caption tracks below audio group');
for (const t of capTracks) for (let i = 1; i < t.clips.length; i++) ok(t.clips[i].start >= t.clips[i-1].start + t.clips[i-1].duration, 'no overlap within a track');
ok(listCaptions(seq).length === 4, 'listCaptions finds all 4');
p = importCaptions(cues.slice(0, 1)).apply(p);
ok(listCaptions(getActiveSequence(p)).length === 1, 'replace=true replaces');
p = importCaptions(cues.slice(0, 1), { replace: false }).apply(p);
ok(listCaptions(getActiveSequence(p)).length === 2, 'replace=false adds');
const styled = setCaptionLook('boxed').apply(p);
ok(getActiveSequence(styled).tracks.find((t) => t.role === 'captions').clips[0].text.background, 'restyle applies background');
p = clearCaptions().apply(p);
ok(getActiveSequence(p).tracks.length === before, 'clear removes caption tracks');
ok(clearCaptions().apply(p) === p, 'clear is a no-op when nothing to clear');
if (fail) { console.error(`${fail} failed`); process.exit(1); } else console.log('all passed');
