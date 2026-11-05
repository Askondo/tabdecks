// Offline detection evaluator:
//   npm run detect:eval [-- --offsets 0,0.3 --sr 48000 --seconds 90 --decoder-offset -40 --files <substr>]
// Decodes each track in test-data/truth.json, simulates a capture start at each offset (fraction of the
// track; mid-track starts are nudged out of quiet passages), runs the mixer's detection pipeline, prints
// one row per track and offset, writes a JSON report to test-data/reports/ and shows the change against
// the previous full report with the same settings. --files runs a subset and saves nothing.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { OfflineAudioContext } from 'node-web-audio-api';
import { simulateRun } from './simulate';
import { diff, markerSuspects, score, summarize, type Report, type ReportRow, type Summary } from './score';

interface TruthTrack {
  file: string;
  bpm: number;
  gridMarkersMs: number[];
}

const ROOT = resolve(import.meta.dirname, '../..');
const TEST_DATA = join(ROOT, 'test-data');
const REPORTS = join(TEST_DATA, 'reports');
const TOL_MS = 70;
/** Traktor's timeline vs our decode, ms: the harness bias with the owner's markers re-checked by eye on the kick
 *  (2026-11-05), after the detector-latency fix; our decode is sample-accurate. Makes phase/hit20 measure detection
 *  error only. Re-calibrate (`--decoder-offset 0`, take the summary bias) if the test set or Traktor changes. */
const TRUTH_OFFSET_MS = -40;
const KNOWN_GAPS =
  'not simulated: codec loss, tab volume, main-thread jank bunching status ticks; Traktor timeline offset per --decoder-offset';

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

/** 0 → the very start. Otherwise the first start ≥ fraction·length whose next 4 s are clearly audible
 *  (not inside a breakdown), placed deliberately off a second/bar boundary. */
function pickStart(pcm: Float32Array, sr: number, fraction: number): number {
  if (fraction <= 0) return 0;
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
  return Math.round((s + 0.37) * sr);
}

const f = (v: number | null | undefined, d = 1): string => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d));
const pct = (v: number | null | undefined): string => (v == null ? '—' : `${Math.round(v * 100)}%`);
const signed = (v: number | undefined, d = 1): string => (v === undefined ? '' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}`);

const HEADER =
  'track'.padEnd(36) +
  'BPMerr  lock s  phase  hit20  shown1  1 ok  1 none  1mv/m  jmp/m  drift4  conf ok/bad  wrong 2/3/4';

function rowLine(r: ReportRow): string {
  const name = r.file.replace(/\.mp3$/i, '').slice(0, 34).padEnd(36);
  if (!r.score) return `${name}skipped: ${r.skipped}`;
  const s = r.score;
  return (
    name +
    `${f(s.bpmErr, 2).padStart(6)}${s.octave ? '×' : ' '} ${f(s.lockS).padStart(6)}  ${f(s.phaseMedMs).padStart(5)}` +
    `  ${pct(s.hit20).padStart(5)}  ${pct(s.displayedOneShare).padStart(6)}  ${pct(s.oneCorrectShare).padStart(4)}` +
    `  ${pct(s.oneMissingShare).padStart(6)}  ${f(s.oneChangesPerMin).padStart(5)}  ${f(s.gridJumpsPerMin).padStart(5)}` +
    `  ${f(s.loopDrift4Ms).padStart(6)}  ${f(s.confWhenRight, 2).padStart(5)}/${f(s.confWhenWrong, 2).padEnd(5)}` +
    `  ${s.wrongBeat.join('/')}`
  );
}

function summaryLine(label: string, s: Summary): string {
  return (
    `SUMMARY @${label} · ${s.tracks} tracks · locked ${s.locked} · BPM ±1 ${s.bpmWithin1} · octave ${s.octave}` +
    ` · shown "1" ${pct(s.displayedOne)} · "1" ok ${pct(s.oneCorrect)} · "1" none ${pct(s.oneMissing)}` +
    ` · 1-moves/min ${f(s.oneMovesPerMin)} · jumps/min ${f(s.gridJumpsPerMin)} · median |drift4| ${f(s.absLoopDrift4Ms)} ms` +
    ` · hit20 ${pct(s.hit20)} · hit70 ${pct(s.hit70)} · bias ${f(s.phaseBiasMs)} ms` +
    ` · full lock ${s.lockedFully} (mean ${f(s.meanLockS)} s)` +
    ` · tempo lock ${s.tempoLocked} (mean ${f(s.meanTempoLockS)} s) · |drift4|@32 bars p90 ${f(s.loopDrift4P90Ms, 2)} worst ${f(s.loopDrift4WorstMs, 2)} ms, <1 ms on ${s.driftUnder1Ms}/${s.tracks}` +
    ` (within ±1 BPM: p90 ${f(s.inClassDrift4P90Ms, 2)} ms, <1 ms on ${s.inClassDriftUnder1Ms}/${s.bpmWithin1})` +
    ` · detect ${f(s.detectMsPerMin, 0)} ms/min`
  );
}

function previousReport(settings: Report['settings']): Report | null {
  if (!existsSync(REPORTS)) return null;
  const files = readdirSync(REPORTS).filter((n) => n.endsWith('.json')).sort().reverse();
  for (const n of files) {
    try {
      const r = JSON.parse(readFileSync(join(REPORTS, n), 'utf8')) as Report;
      if (JSON.stringify(r.settings) === JSON.stringify(settings)) return r;
    } catch {
      // unreadable report: ignore
    }
  }
  return null;
}

async function main(): Promise<void> {
  const truthPath = join(TEST_DATA, 'truth.json');
  if (!existsSync(truthPath)) {
    console.error(`detect:eval needs ${truthPath} (private test data, see docs/ideas/detection-first.md)`);
    process.exit(1);
  }
  const offsets = arg('offsets', '0,0.3').split(',').map(Number).filter((v) => Number.isFinite(v));
  const sr = Number(arg('sr', '48000'));
  const seconds = Number(arg('seconds', '90'));
  const decoderOffsetMs = Number(arg('decoder-offset', String(TRUTH_OFFSET_MS)));
  const only = arg('files', '').toLowerCase();
  const settings: Report['settings'] = { sampleRate: sr, seconds, offsets, tolMs: TOL_MS, decoderOffsetMs };
  const tracks = (JSON.parse(readFileSync(truthPath, 'utf8')) as { tracks: TruthTrack[] }).tracks;

  console.log(`detect:eval · offsets ${offsets.join(', ')} · ${sr} Hz · ${seconds} s window · tol ±${TOL_MS} ms`);
  console.log(`  ${KNOWN_GAPS}`);
  const t0 = Date.now();
  const rows: ReportRow[] = [];
  for (const t of tracks) {
    if (only && !t.file.toLowerCase().includes(only)) continue;
    const skip = (why: string): void => { for (const o of offsets) rows.push({ file: t.file, offset: o, startS: 0, score: null, skipped: why }); };
    if (t.gridMarkersMs.length !== 1) { skip(`${t.gridMarkersMs.length} grid markers`); continue; }
    const path = join(TEST_DATA, 'tracks', t.file);
    if (!existsSync(path)) { skip('file missing'); continue; }
    let pcm: Float32Array;
    try {
      pcm = await decodeMono(path, sr);
    } catch (e) {
      skip(`decode failed: ${(e as Error).message}`);
      continue;
    }
    for (const o of offsets) {
      const start = pickStart(pcm, sr, o);
      const { snaps, detectMs, audioS } = simulateRun(pcm, sr, { startSample: start, durationS: seconds });
      const sc = score(snaps, { bpm: t.bpm, downbeatMs: t.gridMarkersMs[0]! }, sr, start, { tolMs: TOL_MS, decoderOffsetMs });
      rows.push({ file: t.file, offset: o, startS: start / sr, score: sc, detectMsPerMin: audioS > 0 ? detectMs / (audioS / 60) : undefined });
    }
  }

  const summary: Record<string, Summary> = {};
  for (const o of offsets) {
    const mine = rows.filter((r) => r.offset === o);
    console.log(`\n── capture start ${o === 0 ? '0:00' : `${Math.round(o * 100)} % in`} ──`);
    console.log(HEADER);
    for (const r of mine) console.log(rowLine(r));
    summary[String(o)] = summarize(mine);
  }
  console.log('');
  for (const o of offsets) console.log(summaryLine(String(o), summary[String(o)]!));

  const biases = Object.values(summary).map((s) => s.phaseBiasMs).filter((v): v is number => v !== null);
  if (biases.length) {
    const bias = biases.reduce((a, b) => a + b, 0) / biases.length;
    const suspects = markerSuspects(rows, bias);
    console.log(`marker suspect (steady phase > 40 ms from the ${f(bias)} ms bias): ${suspects.length ? suspects.join(' · ') : 'none'}`);
  }

  let commit = 'unknown';
  try {
    commit = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim();
  } catch {
    // not a git checkout
  }
  const report: Report = { createdAt: new Date().toISOString(), commit, settings, rows, summary };
  if (only) {
    console.log(`(--files: subset run, no report saved) · ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    return;
  }
  const prev = previousReport(settings);
  if (prev) {
    const d = diff(prev, report);
    console.log(`\nΔ vs ${prev.createdAt} (${prev.commit}):`);
    for (const [o, ds] of Object.entries(d.summary)) {
      const parts = Object.entries(ds)
        .filter(([, v]) => v !== undefined && Math.abs(v) > 1e-9)
        .map(([k, v]) => `${k} ${signed(v, k.endsWith('Ms') || k.endsWith('S') || k.endsWith('Min') ? 1 : 3)}`);
      console.log(`  @${o}: ${parts.length ? parts.join(' · ') : 'no change'}`);
    }
    for (const t of d.tracks) console.log(`  ${t.key}: shown "1" ${signed(t.displayedOne * 100, 0)} pts`);
  } else {
    console.log('\nno previous report with these settings: this run is the baseline');
  }
  mkdirSync(REPORTS, { recursive: true });
  const out = join(REPORTS, `${report.createdAt.replace(/[:.]/g, '-')}.json`);
  writeFileSync(out, JSON.stringify(report, null, 1));
  console.log(`report: ${out} · ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

void main();
