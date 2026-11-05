// Offline detection evaluator: `npm run detect:eval [-- --offset 0.3 --sr 48000 --seconds 90 --files <substr>]`.
// Decodes each track in test-data/truth.json, simulates a capture start at --offset (fraction of the
// track, nudged out of quiet passages), runs the mixer's detection pipeline and prints one row per track.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { OfflineAudioContext } from 'node-web-audio-api';
import { simulate } from './simulate';
import { score, type TrackScore } from './score';

interface TruthTrack {
  file: string;
  bpm: number;
  gridMarkersMs: number[];
}

const ROOT = resolve(import.meta.dirname, '../..');
const TEST_DATA = join(ROOT, 'test-data');

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

async function decodeMono(path: string, sampleRate: number): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(2, 1, sampleRate);
  const buf = await ctx.decodeAudioData(readFileSync(path).buffer.slice(0) as ArrayBuffer);
  const l = buf.getChannelData(0);
  const r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l;
  const mono = new Float32Array(l.length);
  for (let i = 0; i < l.length; i++) mono[i] = (l[i]! + r[i]!) * 0.5; // as the worklet's mono mix
  return mono;
}

/** First start ≥ fraction·length whose next 4 s are all clearly audible (not inside a breakdown). */
function pickStart(pcm: Float32Array, sr: number, fraction: number): number {
  const sec = Math.floor(pcm.length / sr);
  const rms: number[] = [];
  for (let s = 0; s < sec; s++) {
    let e = 0;
    for (let i = s * sr; i < (s + 1) * sr; i++) e += pcm[i]! * pcm[i]!;
    rms.push(Math.sqrt(e / sr));
  }
  const med = [...rms].sort((a, b) => a - b)[Math.floor(rms.length / 2)] ?? 0;
  let s = Math.floor(fraction * sec);
  while (s < sec - 100 && rms.slice(s, s + 4).some((v) => v < 0.5 * med)) s++;
  return Math.round((s + 0.37) * sr); // deliberately off a second/bar boundary
}

const f = (v: number | null, d = 1): string => (v === null ? '—' : v.toFixed(d));
const pct = (v: number | null): string => (v === null ? '—' : `${Math.round(v * 100)}%`);

async function main(): Promise<void> {
  const truthPath = join(TEST_DATA, 'truth.json');
  if (!existsSync(truthPath)) {
    console.error(`detect:eval needs ${truthPath} (private test data, see docs/ideas/detection-first.md)`);
    process.exit(1);
  }
  const offset = Number(arg('offset', '0.3'));
  const sr = Number(arg('sr', '48000'));
  const seconds = Number(arg('seconds', '90'));
  const only = arg('files', '').toLowerCase();
  const tracks = (JSON.parse(readFileSync(truthPath, 'utf8')) as { tracks: TruthTrack[] }).tracks;

  console.log(`detect:eval · offset ${offset} · ${sr} Hz · ${seconds} s window · tol ±70 ms`);
  console.log('track'.padEnd(44) + 'BPMerr  oct  lock s  phase ms   "1" ok  "1" none  1-moves/min  wrong 2/3/4');
  const rows: TrackScore[] = [];
  const t0 = Date.now();
  for (const t of tracks) {
    if (only && !t.file.toLowerCase().includes(only)) continue;
    const name = t.file.replace(/\.mp3$/i, '').slice(0, 42).padEnd(44);
    if (t.gridMarkersMs.length !== 1) { console.log(`${name}skipped: ${t.gridMarkersMs.length} grid markers`); continue; }
    const path = join(TEST_DATA, 'tracks', t.file);
    if (!existsSync(path)) { console.log(`${name}skipped: file missing`); continue; }
    try {
      const pcm = await decodeMono(path, sr);
      const start = pickStart(pcm, sr, offset);
      const snaps = simulate(pcm, sr, { startSample: start, durationS: seconds });
      const sc = score(snaps, { bpm: t.bpm, downbeatMs: t.gridMarkersMs[0]! }, sr, start);
      rows.push(sc);
      console.log(
        name + `${f(sc.bpmErr, 2).padStart(6)}  ${sc.octave ? 'OCT' : ' - '}  ${f(sc.firstLockS).padStart(6)}  ${f(sc.phaseMedMs).padStart(8)}` +
          `   ${pct(sc.oneCorrectShare).padStart(5)}   ${pct(sc.oneMissingShare).padStart(6)}   ${f(sc.oneChangesPerMin).padStart(10)}   ${sc.wrongBeat.join('/')}`,
      );
    } catch (e) {
      console.log(`${name}skipped: ${(e as Error).message}`);
    }
  }
  const ok = rows.filter((r) => r.oneCorrectShare !== null);
  const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const phases = rows.map((r) => r.phaseMedMs).filter((v): v is number => v !== null);
  const bpmOk = rows.filter((r) => r.bpmErr !== null && !r.octave && Math.abs(r.bpmErr) < 1).length;
  console.log(
    `SUMMARY ${rows.length} tracks · locked ${ok.length} · BPM within ±1: ${bpmOk} · octave: ${rows.filter((r) => r.octave).length}` +
      ` · mean "1" ok ${pct(mean(ok.map((r) => r.oneCorrectShare!)))} · mean 1-moves/min ${f(mean(ok.map((r) => r.oneChangesPerMin ?? 0)))}` +
      ` · phase bias (mean of medians) ${f(mean(phases))} ms · ${((Date.now() - t0) / 1000).toFixed(0)} s`,
  );
}

void main();
