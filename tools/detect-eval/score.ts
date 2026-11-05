// Pure scoring: grid snapshots over time + Traktor truth → metrics. No file or audio access.
import type { GridSnapshot } from './simulate';

export interface Truth {
  bpm: number;
  /** Traktor grid marker: always on a "1" (a bar start), in ms from the start of the file. */
  downbeatMs: number;
}

export interface TrackScore {
  /** First snapshot with a grid, seconds after capture start; null = never locked. */
  firstLockS: number | null;
  /** Final locked BPM minus truth BPM (null = never locked). */
  bpmErr: number | null;
  /** Final BPM is ~2× or ~½× truth. */
  octave: boolean;
  /** Median signed beat-phase error after lock, ms (detected − nearest truth beat). */
  phaseMedMs: number | null;
  /** Share of time from first lock to the end where the "1" is on a truth bar start (±tolMs). */
  oneCorrectShare: number | null;
  /** Share of post-lock time with no "1" reported at all. */
  oneMissingShare: number | null;
  /** Detected "1" moves after its first appearance (> moveMs, or null → value). */
  oneChanges: number;
  /** oneChanges per minute of post-lock time. */
  oneChangesPerMin: number | null;
  /** Snapshots where the "1" sits on beat 2/3/4 of the true bar (counts; the right "1" is not listed). */
  wrongBeat: [number, number, number];
}

export interface ScoreOptions {
  /** Tolerance for "the "1" is on the truth bar start", ms. */
  tolMs?: number;
  /** A "1" moving more than this counts as a change, ms. */
  moveMs?: number;
  /** Constant decoder-vs-Traktor offset to add to truth positions, ms (calibrated once). */
  decoderOffsetMs?: number;
}

const mod = (a: number, n: number): number => ((a % n) + n) % n;
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : NaN;
};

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

  const locked = snaps.filter((s) => s.bpm !== null && s.anchor !== null);
  const out: TrackScore = {
    firstLockS: null, bpmErr: null, octave: false, phaseMedMs: null,
    oneCorrectShare: null, oneMissingShare: null, oneChanges: 0, oneChangesPerMin: null, wrongBeat: [0, 0, 0],
  };
  if (!locked.length) return out;

  out.firstLockS = locked[0]!.atSample / sampleRate;
  const last = locked[locked.length - 1]!;
  out.bpmErr = last.bpm! - truth.bpm;
  const ratio = last.bpm! / truth.bpm;
  out.octave = Math.abs(ratio - 2) < 0.06 || Math.abs(ratio - 0.5) < 0.03;

  const phases: number[] = [];
  let correct = 0;
  let missing = 0;
  let prevOne: { d: number; period: number } | null = null;
  let hadOne = false;
  for (const s of locked) {
    const period = (60 / s.bpm!) * sampleRate;
    const rel = s.anchor! - t0;
    const truthIdx = Math.round(rel / truthPeriod);
    const err = rel - truthIdx * truthPeriod; // samples, signed
    phases.push(err * msPerSample);
    if (s.downbeatOffset === null) { missing++; prevOne = null; continue; }

    // The detected "1": a beat whose index ≡ downbeatOffset (mod 4).
    const d = s.anchor! + s.downbeatOffset * period;
    if (prevOne) {
      const bar = 4 * prevOne.period;
      const dd = mod(d - prevOne.d + bar / 2, bar) - bar / 2;
      if (Math.abs(dd) * msPerSample > moveMs) out.oneChanges++;
    } else if (hadOne) {
      out.oneChanges++; // null → value after having had a "1"
    }
    prevOne = { d, period };
    hadOne = true;

    // The detected "1" is truth beat (truthIdx + offset): k = its position in the true bar (0 = right).
    if (Math.abs(err) * msPerSample <= tolMs) {
      const k = mod(truthIdx + s.downbeatOffset, 4);
      if (k === 0) correct++;
      else out.wrongBeat[k - 1]!++;
    }
  }
  out.phaseMedMs = median(phases);
  out.oneCorrectShare = correct / locked.length;
  out.oneMissingShare = missing / locked.length;
  const minutes = (last.atSample - locked[0]!.atSample) / sampleRate / 60;
  out.oneChangesPerMin = minutes > 0 ? out.oneChanges / minutes : null;
  return out;
}

