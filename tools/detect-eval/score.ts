// Pure scoring: grid snapshots over time + Traktor truth → metrics. No file or audio access.
// Every snapshot is judged at the live edge (`atSample`): the grid beat nearest to what is playing,
// which is what the phase meter, loops and quantize use — not the grid's internal anchor.
import type { GridSnapshot } from './simulate';

export interface Truth {
  bpm: number;
  /** Traktor grid marker: always on a "1" (a bar start), in ms from the start of the file. */
  downbeatMs: number;
}

export interface TrackScore {
  /** First snapshot with a grid, seconds after capture start; null = never locked. */
  firstLockS: number | null;
  /** Seconds until BPM (±0.5), beat phase (±tol) and the displayed "1" are right and stay right to the end. */
  lockS: number | null;
  /** Seconds until the tracker reports 'locked' (exact tempo) and stays locked to the end; null = never. */
  tempoLockS: number | null;
  /** Final grid BPM minus truth BPM (null = never locked). */
  bpmErr: number | null;
  /** Final BPM is ~2× or ~½× truth. */
  octave: boolean;
  /** Signed beat-phase error at the live edge after lock, ms (detected − nearest truth beat): median, p90 of |err|. */
  phaseMedMs: number | null;
  phaseP90Ms: number | null;
  /** p90 of |err − median|, ms: small = a constant offset (decoder / marker), large = a wandering grid. */
  phaseSpreadMs: number | null;
  /** Share of post-lock snapshots whose live-edge beat is within ±20 / ±70 ms of a truth beat. */
  hit20: number | null;
  hit70: number | null;
  /** Share of post-lock time the detected "1" is right / absent. */
  oneCorrectShare: number | null;
  oneMissingShare: number | null;
  /** Share of post-lock time the "1" the UI shows (`downbeatOffset ?? 0`) is right. */
  displayedOneShare: number | null;
  /** Detected "1" moves after its first appearance (> moveMs, or null → value). */
  oneChanges: number;
  oneChangesPerMin: number | null;
  /** Snapshots where the detected "1" sits on beat 2/3/4 of the true bar (the right "1" is not listed). */
  wrongBeat: [number, number, number];
  /** Anchor phase moves > moveMs after lock (what makes the phase meter jump), and the largest, ms. */
  gridJumps: number;
  gridJumpsPerMin: number | null;
  maxJumpMs: number | null;
  /** Drift of a 4-bar / 8-bar loop cut from the final grid against truth, ms (signed: + = loop too long). */
  loopDrift4Ms: number | null;
  /** The same 4-bar loop drift from the grid 32 bars (at the true tempo) after capture start: the plan's
   *  measurement point. null when the run is shorter or the grid is not up by then. */
  loopDrift4At32Ms: number | null;
  loopDrift8Ms: number | null;
  /** Mean grid confidence while the displayed "1" is right / wrong (does the number mean anything?). */
  confWhenRight: number | null;
  confWhenWrong: number | null;
}

export interface ScoreOptions {
  /** Phase tolerance for "on the beat", ms. */
  tolMs?: number;
  /** A "1" or anchor moving more than this counts as a change, ms. */
  moveMs?: number;
  /** Constant offset added to truth positions, ms: Traktor's timeline vs our decode (name kept for report
   *  compatibility; the decoder itself is sample-accurate). Default `TRUTH_OFFSET_MS` in run.ts, see
   *  docs/api/webaudio_notes.md "Offline decode in Node". */
  decoderOffsetMs?: number;
}

const mod = (a: number, n: number): number => ((a % n) + n) % n;
const quantile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : NaN;
};
const medianOrNull = (xs: number[]): number | null => (xs.length ? quantile(xs, 0.5) : null);
const meanOf =(xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function emptyScore(): TrackScore {
  return {
    firstLockS: null, lockS: null, tempoLockS: null, bpmErr: null, octave: false,
    phaseMedMs: null, phaseP90Ms: null, phaseSpreadMs: null, hit20: null, hit70: null,
    oneCorrectShare: null, oneMissingShare: null, displayedOneShare: null,
    oneChanges: 0, oneChangesPerMin: null, wrongBeat: [0, 0, 0],
    gridJumps: 0, gridJumpsPerMin: null, maxJumpMs: null,
    loopDrift4Ms: null, loopDrift4At32Ms: null, loopDrift8Ms: null, confWhenRight: null, confWhenWrong: null,
  };
}

/** `startSample`: where capture started in the file's own timeline (samples). */
export function score(
  snaps: GridSnapshot[],
  truth: Truth,
  sampleRate: number,
  startSample: number,
  opts: ScoreOptions = {},
): TrackScore {
  const tolMs = opts.tolMs ?? 70;
  const moveMs = opts.moveMs ?? 20;
  const msPerSample = 1000 / sampleRate;
  const truthPeriod = (60 / truth.bpm) * sampleRate;
  // Truth "1" in capture-relative samples (may be negative: the marker lies before the capture start).
  const t0 = ((truth.downbeatMs + (opts.decoderOffsetMs ?? 0)) / 1000) * sampleRate - startSample;

  const out = emptyScore();
  const locked = snaps.filter((s) => s.bpm !== null && s.anchor !== null);
  if (!locked.length) return out;

  out.firstLockS = locked[0]!.atSample / sampleRate;
  const last = locked[locked.length - 1]!;
  out.bpmErr = last.bpm! - truth.bpm;
  const ratio = last.bpm! / truth.bpm;
  out.octave = Math.abs(ratio - 2) < 0.06 || Math.abs(ratio - 0.5) < 0.03;
  const lastPeriod = (60 / last.bpm!) * sampleRate;
  out.loopDrift4Ms = 16 * (lastPeriod - truthPeriod) * msPerSample;
  out.loopDrift8Ms = 32 * (lastPeriod - truthPeriod) * msPerSample;
  const at32 = snaps.find((s) => s.atSample >= 128 * truthPeriod);
  if (at32 && at32.bpm !== null) out.loopDrift4At32Ms = 16 * ((60 / at32.bpm) * sampleRate - truthPeriod) * msPerSample;

  const phases: number[] = [];
  const good = new Set<GridSnapshot>();
  const confRight: number[] = [];
  const confWrong: number[] = [];
  let correct = 0;
  let missing = 0;
  let displayed = 0;
  let hit20 = 0;
  let hit70 = 0;
  let prevOne: { d: number; period: number } | null = null;
  let hadOne = false;
  let prevAnchor: { a: number; period: number } | null = null;
  let maxJump = 0;

  for (const s of locked) {
    const period = (60 / s.bpm!) * sampleRate;
    // The grid beat nearest the live edge, and the truth beat nearest to it.
    const i = Math.round((s.atSample - s.anchor!) / period);
    const rel = s.anchor! + i * period - t0;
    const truthIdx = Math.round(rel / truthPeriod);
    const errMs = (rel - truthIdx * truthPeriod) * msPerSample;
    const onBeat = Math.abs(errMs) <= tolMs;
    phases.push(errMs);
    if (Math.abs(errMs) <= 20) hit20++;
    if (onBeat) hit70++;

    // Where a "1" with this offset sits in the true bar (0 = right): grid beat i has bar position
    // (i − offset) mod 4, so the grid's "1" is truth beat truthIdx − that position.
    const oneOn = (offset: number): number => mod(truthIdx - mod(i - offset, 4), 4);

    const shown = onBeat && oneOn(s.downbeatOffset ?? 0) === 0;
    if (shown) displayed++;
    (shown ? confRight : confWrong).push(s.confidence);
    if (shown && Math.abs(s.bpm! - truth.bpm) < 0.5) good.add(s);

    if (prevAnchor) {
      const dd = mod(s.anchor! - prevAnchor.a + prevAnchor.period / 2, prevAnchor.period) - prevAnchor.period / 2;
      const ddMs = Math.abs(dd) * msPerSample;
      if (ddMs > moveMs) out.gridJumps++;
      maxJump = Math.max(maxJump, ddMs);
    }
    prevAnchor = { a: s.anchor!, period };

    if (s.downbeatOffset === null) { missing++; prevOne = null; continue; }
    const d = s.anchor! + s.downbeatOffset * period; // a beat the grid calls "1"
    if (prevOne) {
      const bar = 4 * prevOne.period;
      const dd = mod(d - prevOne.d + bar / 2, bar) - bar / 2;
      if (Math.abs(dd) * msPerSample > moveMs) out.oneChanges++;
    } else if (hadOne) {
      out.oneChanges++; // null → value after having had a "1"
    }
    prevOne = { d, period };
    hadOne = true;
    if (onBeat) {
      const k = oneOn(s.downbeatOffset);
      if (k === 0) correct++;
      else out.wrongBeat[k - 1]!++;
    }
  }

  const n = locked.length;
  const med = quantile(phases, 0.5);
  out.phaseMedMs = med;
  out.phaseP90Ms = quantile(phases.map(Math.abs), 0.9);
  out.phaseSpreadMs = quantile(phases.map((p) => Math.abs(p - med)), 0.9);
  out.hit20 = hit20 / n;
  out.hit70 = hit70 / n;
  out.oneCorrectShare = correct / n;
  out.oneMissingShare = missing / n;
  out.displayedOneShare = displayed / n;
  out.maxJumpMs = maxJump;
  out.confWhenRight = meanOf(confRight);
  out.confWhenWrong = meanOf(confWrong);
  // Lock = start of the final run of all-good snapshots up to the end (none if the last one is bad);
  // a snapshot where the grid dropped out (bpm/anchor null) breaks the run.
  let k = snaps.length;
  while (k > 0 && good.has(snaps[k - 1]!)) k--;
  out.lockS = k < snaps.length ? snaps[k]!.atSample / sampleRate : null;
  let j = snaps.length;
  while (j > 0 && snaps[j - 1]!.tempoLock === 'locked') j--;
  out.tempoLockS = j < snaps.length ? snaps[j]!.atSample / sampleRate : null;
  const minutes = (last.atSample - locked[0]!.atSample) / sampleRate / 60;
  out.oneChangesPerMin = minutes > 0 ? out.oneChanges / minutes : null;
  out.gridJumpsPerMin = minutes > 0 ? out.gridJumps / minutes : null;
  return out;
}

// ── Reports ────────────────────────────────────────────────────────────────

export interface ReportRow {
  file: string;
  /** Capture start as a fraction of the track (the requested offset), and where it actually landed. */
  offset: number;
  startS: number;
  score: TrackScore | null;
  /** Main-thread detection ms per minute of audio for this run (not part of the score). */
  detectMsPerMin?: number;
  skipped?: string;
}

/** Per-offset summary: the numbers the next detection plan has to beat. */
export interface Summary {
  tracks: number;
  locked: number;
  bpmWithin1: number;
  octave: number;
  /** Mean over all scored tracks (never-locked = 0); same for hit20 / hit70. */
  displayedOne: number | null;
  oneCorrect: number | null;
  oneMissing: number | null;
  oneMovesPerMin: number | null;
  gridJumpsPerMin: number | null;
  /** Median |4-bar loop drift|, ms (median: a few wrong-BPM tracks would swamp a mean). */
  absLoopDrift4Ms: number | null;
  /** The tempo criterion (plan L1): |4-bar loop drift| 32 bars after capture start, ms, over ALL scored
   *  tracks (no grid by then counts as infinite): p90, worst, and how many tracks drift less than 1 ms. */
  loopDrift4P90Ms: number | null;
  loopDrift4WorstMs: number | null;
  driftUnder1Ms: number;
  /** The same over the tracks whose final BPM is within ±1 of truth only: how exact the tempo is once the
   *  tempo class is right (wrong classes, e.g. a 3:2 pick by the inducer, show up in bpmWithin1). */
  inClassDrift4P90Ms: number | null;
  inClassDriftUnder1Ms: number;
  /** Tracks whose tracker reached and kept 'locked', and the mean time to it, s. */
  tempoLocked: number;
  meanTempoLockS: number | null;
  /** Mean detection cost, ms of main-thread time per minute of audio (null when not measured). */
  detectMsPerMin: number | null;
  hit20: number | null;
  hit70: number | null;
  /** Median of per-track median phase errors: the constant decoder/marker bias estimate. */
  phaseBiasMs: number | null;
  /** Tracks that reach a lasting lock, and the mean time to it. */
  lockedFully: number;
  meanLockS: number | null;
}

export interface Report {
  createdAt: string;
  commit: string;
  settings: { sampleRate: number; seconds: number; offsets: number[]; tolMs: number; decoderOffsetMs: number };
  rows: ReportRow[];
  summary: Record<string, Summary>;
}

export function summarize(rows: ReportRow[]): Summary {
  const scored = rows.map((r) => r.score).filter((s): s is TrackScore => s !== null);
  const locked = scored.filter((s) => s.firstLockS !== null);
  const vals = (f: (s: TrackScore) => number | null): number[] =>
    locked.map(f).filter((v): v is number => v !== null && Number.isFinite(v));
  const all = (f: (s: TrackScore) => number | null): number[] => scored.map((s) => f(s) ?? 0);
  const phaseMeds = vals((s) => s.phaseMedMs);
  const lockTimes = vals((s) => s.lockS);
  const tempoLockTimes = vals((s) => s.tempoLockS);
  const at32 = (s: TrackScore): number => (s.loopDrift4At32Ms === null ? Infinity : Math.abs(s.loopDrift4At32Ms));
  const absDrift = scored.map(at32);
  const inClass = locked.filter((s) => !s.octave && s.bpmErr !== null && Math.abs(s.bpmErr) < 1).map(at32);
  const finiteOrNull = (v: number): number | null => (Number.isFinite(v) ? v : null);
  const costs = rows.map((r) => r.detectMsPerMin).filter((v): v is number => v !== undefined && Number.isFinite(v));
  return {
    tracks: scored.length,
    locked: locked.length,
    bpmWithin1: locked.filter((s) => !s.octave && Math.abs(s.bpmErr!) < 1).length,
    octave: locked.filter((s) => s.octave).length,
    // Never-locked tracks count as 0 here, so a track that stops locking can't raise the headline.
    displayedOne: meanOf(all((s) => s.displayedOneShare)),
    oneCorrect: meanOf(vals((s) => s.oneCorrectShare)),
    oneMissing: meanOf(vals((s) => s.oneMissingShare)),
    oneMovesPerMin: meanOf(vals((s) => s.oneChangesPerMin)),
    gridJumpsPerMin: meanOf(vals((s) => s.gridJumpsPerMin)),
    absLoopDrift4Ms: medianOrNull(vals((s) => (s.loopDrift4Ms === null ? null : Math.abs(s.loopDrift4Ms)))),
    loopDrift4P90Ms: absDrift.length ? finiteOrNull(quantile(absDrift, 0.9)) : null,
    loopDrift4WorstMs: absDrift.length ? finiteOrNull(Math.max(...absDrift)) : null,
    driftUnder1Ms: absDrift.filter((v) => v < 1).length,
    inClassDrift4P90Ms: inClass.length ? finiteOrNull(quantile(inClass, 0.9)) : null,
    inClassDriftUnder1Ms: inClass.filter((v) => v < 1).length,
    tempoLocked: tempoLockTimes.length,
    meanTempoLockS: meanOf(tempoLockTimes),
    detectMsPerMin: meanOf(costs),
    hit20: meanOf(all((s) => s.hit20)),
    hit70: meanOf(all((s) => s.hit70)),
    phaseBiasMs: phaseMeds.length ? quantile(phaseMeds, 0.5) : null,
    lockedFully: lockTimes.length,
    meanLockS: meanOf(lockTimes),
  };
}

/** Tracks whose phase sits at a steady offset far from the run's bias: likely a misplaced Traktor marker. */
export function markerSuspects(rows: ReportRow[], biasMs: number, offMs = 40, steadyMs = 15): string[] {
  return rows
    .filter((r) => r.score?.phaseMedMs != null && r.score.phaseSpreadMs != null)
    .filter((r) => Math.abs(r.score!.phaseMedMs! - biasMs) > offMs && r.score!.phaseSpreadMs! < steadyMs)
    .map((r) => `${r.file} @ ${r.offset}`);
}

export type SummaryDelta = Partial<Record<keyof Summary, number>>;

export interface ReportDelta {
  /** Per offset: current − previous for every numeric summary field present in both. */
  summary: Record<string, SummaryDelta>;
  /** Tracks whose displayed-"1" share moved by more than `minShare`, keyed `file @ offset`. */
  tracks: { key: string; displayedOne: number }[];
}

export function diff(prev: Report, cur: Report, minShare = 0.05): ReportDelta {
  const out: ReportDelta = { summary: {}, tracks: [] };
  for (const [offset, c] of Object.entries(cur.summary)) {
    const p = prev.summary[offset];
    if (!p) continue;
    const d: SummaryDelta = {};
    for (const key of Object.keys(c) as (keyof Summary)[]) {
      const a = p[key];
      const b = c[key];
      if (typeof a === 'number' && typeof b === 'number') d[key] = b - a;
    }
    out.summary[offset] = d;
  }
  const prevByKey = new Map(prev.rows.map((r) => [`${r.file} @ ${r.offset}`, r]));
  for (const r of cur.rows) {
    const key = `${r.file} @ ${r.offset}`;
    const a = prevByKey.get(key)?.score?.displayedOneShare;
    const b = r.score?.displayedOneShare;
    if (a != null && b != null && Math.abs(b - a) > minShare) out.tracks.push({ key, displayedOne: b - a });
  }
  return out;
}
