import { describe, expect, it } from 'vitest';
import {
  ENVELOPE_HISTORY_SECONDS,
  EnvelopeHistory,
  GridTracker,
  refinePeriod,
  type BeatObservation,
  type GridTrackerConfig,
  type TrackerOutput,
} from '../../src/dsp/grid-tracker';
import { TempoInducer } from '../../src/dsp/tempo-induction';

const FPS = 48000 / 512; // onset envelope frame rate at 48 kHz
const MS_PER_FRAME = 1000 / FPS;

/** Small deterministic generator in [-1, 1) so the tests need no Math.random. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
}

/** Kick envelope: one impulse per beat at fractional positions (split over two frames), beat jitter in frames. */
function clickEnvelope(period: number, frames: number, jitter: number, seed: number): Float32Array {
  const env = new Float32Array(frames);
  const r = rng(seed);
  for (let k = 0; ; k++) {
    const t = 20.3 + k * period + jitter * r();
    const i = Math.floor(t);
    if (i + 1 >= frames) break;
    const fr = t - i;
    const gain = k % 4 === 0 ? 1 : 0.7;
    env[i]! += gain * (1 - fr);
    env[i + 1]! += gain * fr;
  }
  return env;
}

interface RunOptions {
  period: number;
  seconds: number;
  /** σ of the inducer's per-estimate period error, frames. */
  periodNoise?: number;
  /** Inducer anchor error amplitude, frames. */
  anchorNoise?: number;
  envJitter?: number;
  seed?: number;
  /** Rewrite the observation made at second `sec` (an outlier, an octave flip, …). */
  perturb?: (sec: number, obs: BeatObservation) => BeatObservation;
}

/** Feed an envelope second by second and observe once per second, as the DetectionDriver does. */
function run(opts: RunOptions): { outs: TrackerOutput[]; tracker: GridTracker; hist: EnvelopeHistory } {
  const frames = Math.ceil(opts.seconds * FPS) + 10;
  const env = clickEnvelope(opts.period, frames, opts.envJitter ?? 0.3, opts.seed ?? 1);
  const hist = new EnvelopeHistory(Math.ceil(ENVELOPE_HISTORY_SECONDS * FPS)); // as in production
  const tracker = new GridTracker(FPS);
  const r = rng((opts.seed ?? 1) + 100);
  const outs: TrackerOutput[] = [];
  let fed = 0;
  for (let sec = 1; sec <= opts.seconds; sec++) {
    const upTo = Math.min(frames, Math.floor(sec * FPS));
    hist.push(fed, env.subarray(fed, upTo));
    fed = upTo;
    if (sec < 4) continue; // the inducer needs a few seconds before its first estimate
    // The newest true beat at or before the live edge, with the inducer's phase error.
    const newest = 20.3 + Math.floor((upTo - 20.3) / opts.period) * opts.period;
    const obs: BeatObservation = {
      periodFrames: opts.period + (opts.periodNoise ?? 0.1) * r(),
      anchorFrame: newest + (opts.anchorNoise ?? 1) * r(),
      confidence: 0.8,
    };
    outs.push(tracker.observe(opts.perturb ? opts.perturb(sec, obs) : obs, hist));
  }
  return { outs, tracker, hist };
}

const driftMs4Bars = (periodFrames: number, truth: number): number => 16 * Math.abs(periodFrames - truth) * MS_PER_FRAME;

describe('grid-tracker', () => {
  it('fractional click converges: 4-bar loop drift < 1 ms within 32 bars', () => {
    const truth = (60 * FPS) / 127.53; // a tempo no integer BPM can express
    const { outs } = run({ period: truth, seconds: 60 });
    const last = outs[outs.length - 1]!;
    expect(last.lock).toBe('locked');
    expect(driftMs4Bars(last.periodFrames!, truth)).toBeLessThan(1);
  });

  it('steady jittered click → no jump after lock', () => {
    const truth = (60 * FPS) / 126.37;
    const { outs } = run({ period: truth, seconds: 90, seed: 7 });
    const locked = outs.filter((o) => o.lock === 'locked');
    expect(locked.length).toBeGreaterThan(20);
    let worst = 0;
    for (let i = 1; i < locked.length; i++) {
      const a = locked[i - 1]!;
      const b = locked[i]!;
      // Compare on a common beat: the period may differ slightly, so project both to b's anchor.
      const d = b.anchorFrame! - a.anchorFrame!;
      const off = d - Math.round(d / a.periodFrames!) * a.periodFrames!;
      worst = Math.max(worst, Math.abs(off) * MS_PER_FRAME);
    }
    expect(worst).toBeLessThan(20);
  });

  it('keeps the beat identity: the anchor never slides by whole beats', () => {
    const truth = (60 * FPS) / 124.9;
    const { outs } = run({ period: truth, seconds: 60, seed: 3 });
    const first = outs.find((o) => o.anchorFrame !== null)!;
    const last = outs[outs.length - 1]!;
    // Difference between anchors is a whole number of beats (within the phase noise), whatever the elapsed time.
    const beats = (last.anchorFrame! - first.anchorFrame!) / truth;
    expect(Math.abs(beats - Math.round(beats))).toBeLessThan(0.1);
  });

  it('places the phase on the true beat within a few ms', () => {
    const truth = (60 * FPS) / 128;
    const { outs } = run({ period: truth, seconds: 60, seed: 5 });
    const last = outs[outs.length - 1]!;
    const off = (last.anchorFrame! - 20.3) / truth;
    expect(Math.abs(off - Math.round(off)) * truth * MS_PER_FRAME).toBeLessThan(5);
  });

  it('one off-beat observation does not move a locked phase', () => {
    const truth = (60 * FPS) / 125;
    const { outs, tracker, hist } = run({ period: truth, seconds: 60, seed: 9 });
    const before = outs[outs.length - 1]!;
    expect(before.lock).toBe('locked');
    // Newest observation half a beat off (an off-beat pick), as the very latest one.
    const after = tracker.observe(
      { periodFrames: truth, anchorFrame: before.anchorFrame! + 200 * truth + truth / 2, confidence: 0.9 },
      hist,
    );
    const d = after.anchorFrame! - before.anchorFrame!;
    const moveMs = Math.abs(d - Math.round(d / truth) * truth) * MS_PER_FRAME;
    expect(moveMs).toBeLessThan(5);
  });

  it('reset forgets the tempo: a new tempo is adopted afterwards', () => {
    const { tracker, hist } = run({ period: (60 * FPS) / 124, seconds: 40 });
    const p140 = (60 * FPS) / 140;
    // Without a reset one 13 % different observation is not a change (a single outlier never re-locks)…
    expect(tracker.observe({ periodFrames: p140, anchorFrame: 4000, confidence: 0.9 }, hist).periodFrames).not.toBeCloseTo(p140, 1);
    tracker.reset();
    hist.reset();
    const o = tracker.observe({ periodFrames: p140, anchorFrame: 4000, confidence: 0.9 }, hist);
    expect(o.periodFrames).toBeCloseTo(p140, 6);
    expect(o.lock).toBe('searching');
  });

  it('aperiodic noise stays searching (steady-noise positive control)', () => {
    const frames = Math.ceil(80 * FPS);
    const r = rng(11);
    const noise = Float32Array.from({ length: frames }, () => Math.abs(r()));
    const hist = new EnvelopeHistory(Math.ceil(60 * FPS));
    const tracker = new GridTracker(FPS);
    let fed = 0;
    let locked = false;
    for (let sec = 1; sec <= 80; sec++) {
      const upTo = Math.floor(sec * FPS);
      hist.push(fed, noise.subarray(fed, upTo));
      fed = upTo;
      // Even a over-confident inducer cannot lock the tracker onto noise: the envelope has no repetition.
      const o = tracker.observe({ periodFrames: 44 + 0.2 * r(), anchorFrame: upTo - 10 * Math.abs(r()), confidence: 0.9 }, hist);
      locked ||= o.lock === 'locked';
    }
    expect(locked).toBe(false);
  });

  it('ignores non-finite input and low-confidence estimates', () => {
    const hist = new EnvelopeHistory(100);
    const t = new GridTracker(FPS);
    expect(t.observe({ periodFrames: NaN, anchorFrame: 5, confidence: 0.9 }, hist).periodFrames).toBeNull();
    expect(t.ignored).toBe(1);
    expect(t.observe({ periodFrames: 44, anchorFrame: 5, confidence: 0.05 }, hist).periodFrames).toBeNull();
  });
});

/** Kick envelope in segments: each beats at `t0 + k·period` until the next segment starts. */
function segmentEnvelope(segs: { t0: number; period: number }[], frames: number, jitter: number, seed: number): Float32Array {
  const env = new Float32Array(frames);
  const r = rng(seed);
  segs.forEach((seg, si) => {
    const end = si + 1 < segs.length ? segs[si + 1]!.t0 : frames;
    for (let k = 0; ; k++) {
      const nominal = seg.t0 + k * seg.period;
      const t = nominal + jitter * r();
      if (nominal >= end || Math.floor(t) + 1 >= frames) break;
      const i = Math.floor(t);
      const fr = t - i;
      const gain = k % 4 === 0 ? 1 : 0.7;
      env[i]! += gain * (1 - fr);
      env[i + 1]! += gain * fr;
    }
  });
  return env;
}

/** The real chain: envelope → TempoInducer (12 s window, ~1 estimate per second) → GridTracker. */
function runChain(env: Float32Array, seconds: number, cfg: Partial<GridTrackerConfig> = {}): { sec: number; out: TrackerOutput }[] {
  const hist = new EnvelopeHistory(Math.ceil(ENVELOPE_HISTORY_SECONDS * FPS));
  const inducer = new TempoInducer(FPS);
  const tracker = new GridTracker(FPS, cfg);
  const outs: { sec: number; out: TrackerOutput }[] = [];
  let fed = 0;
  for (let sec = 1; sec <= seconds; sec++) {
    const upTo = Math.min(env.length, Math.floor(sec * FPS));
    const chunk = env.subarray(fed, upTo);
    hist.push(fed, chunk);
    inducer.addFrames(chunk, fed);
    fed = upTo;
    const est = inducer.estimate();
    if (!est) continue;
    outs.push({
      sec,
      out: tracker.observe(
        { periodFrames: est.periodFrames ?? (60 * FPS) / est.bpm, anchorFrame: est.anchorFrame, confidence: est.confidence },
        hist,
      ),
    });
  }
  return outs;
}

const periodOf = (bpm: number): number => (60 * FPS) / bpm;

/** New material (another tempo, unrelated phase) appended to an existing history. Each call of the returned
 *  function adds one second of it and observes once, as the driver would. */
function newMaterial(tracker: GridTracker, hist: EnvelopeHistory, pNew: number): () => TrackerOutput {
  const start = hist.lastFrame + 1;
  const firstBeat = start + 7.3;
  const env = segmentEnvelope([{ t0: 7.3, period: pNew }], Math.ceil(60 * FPS) + 5, 0.3, 11);
  let fed = 0;
  let sec = 0;
  return () => {
    sec++;
    const upTo = Math.floor(sec * FPS);
    hist.push(start + fed, env.subarray(fed, upTo));
    fed = upTo;
    const edge = start + upTo - 1;
    const beat = firstBeat + Math.floor((edge - firstBeat) / pNew) * pNew;
    return tracker.observe({ periodFrames: pNew, anchorFrame: beat, confidence: 0.8 }, hist);
  };
}

describe('grid-tracker change test', () => {
  it('tempo step re-locks once, within a bounded time (124 → 128 BPM)', () => {
    const stepS = 40;
    const p1 = periodOf(124);
    const p2 = periodOf(128);
    const env = segmentEnvelope([{ t0: 20.3, period: p1 }, { t0: stepS * FPS, period: p2 }], Math.ceil(110 * FPS), 0.3, 1);
    const outs = runChain(env, 105);

    const before = outs.filter((o) => o.sec < stepS - 2).at(-1)!.out;
    expect(before.lock).toBe('locked'); // precondition: the first tempo was exact
    expect(Math.abs(before.periodFrames! / p1 - 1)).toBeLessThan(2e-3);

    const relocks = outs.filter((o) => o.out.relocked);
    expect(relocks).toHaveLength(1);
    expect(relocks[0]!.sec).toBeGreaterThan(stepS);
    expect(relocks[0]!.sec).toBeLessThan(stepS + 50); // bounded: inducer window turnover + the longer run a locked model needs
    const last = outs.at(-1)!.out;
    expect(Math.abs(last.periodFrames! / p2 - 1)).toBeLessThan(5e-3);
  });

  it('needs a run: a searching model re-locks on the 6th coherent supported observation, a locked one on the 16th', () => {
    for (const [seconds, lock, needed] of [[9, 'searching', 6], [60, 'locked', 16]] as const) {
      const { tracker, hist, outs } = run({ period: periodOf(124), seconds, seed: 21 });
      expect(outs.at(-1)!.lock).toBe(lock); // precondition
      const feed = newMaterial(tracker, hist, periodOf(133));
      let n = 0;
      let at = 0;
      while (n < 40 && !at) {
        n++;
        if (feed().relocked) at = n;
      }
      expect(at).toBe(needed);
    }
  });

  it('a phase step at the same tempo (seek within the track) is not a re-lock: the phase window follows it', () => {
    const p = periodOf(126);
    const stepS = 40;
    // After the step the beats sit 0.37 of a beat later: same tempo, different phase.
    const newT0 = 20.3 + Math.ceil((stepS * FPS - 20.3) / p) * p + 0.37 * p;
    const env = segmentEnvelope([{ t0: 20.3, period: p }, { t0: newT0, period: p }], Math.ceil(130 * FPS), 0.3, 2);
    const onNewBeats = (o: TrackerOutput): boolean => {
      const d = (o.anchorFrame! - newT0) / p;
      return Math.abs(d - Math.round(d)) * p * MS_PER_FRAME < 25;
    };
    /** Seconds after the step until the grid sits on the new beats and stays there. */
    const followDelay = (outs: { sec: number; out: TrackerOutput }[]): number => {
      let i = outs.length;
      while (i > 0 && onNewBeats(outs[i - 1]!.out)) i--;
      return i < outs.length ? outs[i]!.sec - stepS : Infinity;
    };

    const outs = runChain(env, 125);
    expect(outs.some((o) => o.out.relocked)).toBe(false);
    expect(outs.some((o) => o.out.changeSuspected)).toBe(false);
    // Bounded: the new cluster has to outweigh the old one in the observation window (about half a minute).
    const delay = followDelay(outs);
    expect(delay).toBeLessThan(35);
    // Control: a stickier phase selection is measurably slower, so the bound above pins `phaseSwitchRatio`.
    expect(followDelay(runChain(env, 125, { phaseSwitchRatio: 3 }))).toBeGreaterThanOrEqual(35);
  });

  it('steady music with isolated outliers never re-locks (octave flip, off-beat pick, garbage period)', () => {
    const truth = periodOf(125);
    const { outs, tracker } = run({
      period: truth,
      seconds: 100,
      seed: 4,
      perturb: (sec, obs) => {
        if (sec === 30) return { ...obs, periodFrames: obs.periodFrames * 2 }; // octave flip
        if (sec === 45) return { ...obs, anchorFrame: obs.anchorFrame + truth / 2 }; // off-beat pick
        if (sec === 60) return { ...obs, periodFrames: obs.periodFrames * 1.3 };
        // Two outliers in a row that disagree with each other: still not one coherent change.
        if (sec === 75) return { ...obs, periodFrames: obs.periodFrames * 1.08 };
        if (sec === 76) return { ...obs, periodFrames: obs.periodFrames * 0.93 };
        return obs;
      },
    });
    expect(outs.some((o) => o.relocked)).toBe(false);
    expect(outs.some((o) => o.changeSuspected)).toBe(false);
    expect(tracker.rejected).toBeGreaterThanOrEqual(4); // the four period outliers were seen and kept out of the model
    expect(outs.at(-1)!.lock).toBe('locked');
  });

  it('the inducer reads a shifted phase for 20 s on a steady grid (another instrument): no re-lock, the phase stays', () => {
    const truth = periodOf(125);
    const { outs } = run({
      period: truth,
      seconds: 90,
      seed: 12,
      perturb: (sec, obs) => (sec >= 40 && sec < 60 ? { ...obs, anchorFrame: obs.anchorFrame + 0.3 * truth } : obs),
    });
    expect(outs.some((o) => o.relocked)).toBe(false);
    expect(outs.some((o) => o.changeSuspected)).toBe(false);
    const last = outs.at(-1)!;
    expect(last.lock).toBe('locked');
    const off = (last.anchorFrame! - 20.3) / truth;
    expect(Math.abs(off - Math.round(off)) * truth * MS_PER_FRAME).toBeLessThan(5); // still on the true beats
  });

  it('a period run the envelope does not support never re-locks (the beats of the steady model still fit the kicks)', () => {
    const truth = periodOf(125);
    const { outs, tracker } = run({
      period: truth,
      seconds: 90,
      seed: 13,
      // A 4:3 reading of the same music for 25 s: a coherent run on its own beat lattice, long enough to be
      // considered, but only every fourth of its beats meets a kick while the model's beats all do.
      perturb: (sec, obs) => {
        if (sec < 40 || sec >= 65) return obs;
        const pRun = truth * 0.75;
        return { periodFrames: pRun, anchorFrame: 20.3 + Math.floor((sec * FPS - 20.3) / pRun) * pRun, confidence: 0.8 };
      },
    });
    expect(outs.some((o) => o.relocked)).toBe(false);
    expect(tracker.unsupported).toBeGreaterThan(0); // the run was long enough; the envelope did not back it
    expect(outs.at(-1)!.lock).toBe('locked');
  });

  it('a stretch of low-confidence junk (a breakdown) never re-locks', () => {
    const truth = periodOf(125);
    const { outs } = run({
      period: truth,
      seconds: 90,
      seed: 6,
      perturb: (sec, obs) =>
        sec >= 40 && sec < 52
          ? { periodFrames: obs.periodFrames * 1.7, anchorFrame: obs.anchorFrame + sec, confidence: 0.1 }
          : obs,
    });
    expect(outs.some((o) => o.relocked)).toBe(false);
    expect(outs.at(-1)!.lock).toBe('locked');
  });

  it('held: a confirmed change is only reported, the model does not move; released: it re-locks on the next observation', () => {
    const truth = periodOf(124);
    const { tracker, hist, outs } = run({ period: truth, seconds: 60, seed: 8 });
    const last = outs.at(-1)!;
    expect(last.lock).toBe('locked');
    const modelBefore = last.periodFrames!;

    tracker.setHold(true);
    const pNew = periodOf(132);
    const feed = newMaterial(tracker, hist, pNew);
    let held: TrackerOutput | null = null;
    for (let i = 0; i < 20; i++) {
      held = feed();
      expect(held.relocked).toBe(false);
    }
    expect(held!.changeSuspected).toBe(true);
    expect(tracker.changeSuspected).toBe(true);
    expect(held!.periodFrames).toBeCloseTo(modelBefore, 6); // the model did not move
    expect(held!.lock).toBe('locked');

    tracker.setHold(false);
    const released = feed();
    expect(released.relocked).toBe(true);
    expect(released.changeSuspected).toBe(false);
    expect(released.periodFrames).toBeCloseTo(pNew, 3);
    expect(released.lock).toBe('searching'); // earns its lock again
    expect(tracker.relocks).toBe(1);
  });

  it('held: the suspicion clears when the observations agree with the model again', () => {
    const truth = periodOf(124);
    const { tracker, hist, outs } = run({ period: truth, seconds: 60, seed: 8 });
    const last = outs.at(-1)!;
    tracker.setHold(true);
    const pNew = periodOf(132);
    const feed = newMaterial(tracker, hist, pNew);
    for (let i = 0; i < 20; i++) feed();
    expect(tracker.changeSuspected).toBe(true);
    const back = tracker.observe({ periodFrames: truth, anchorFrame: last.anchorFrame! + 500 * truth, confidence: 0.8 }, hist);
    expect(back.changeSuspected).toBe(false);
    tracker.setHold(false);
    const next = tracker.observe({ periodFrames: truth, anchorFrame: last.anchorFrame! + 502 * truth, confidence: 0.8 }, hist);
    expect(next.relocked).toBe(false); // the earlier run was forgotten, nothing is waiting
  });
});

describe('refinePeriod', () => {
  it('long lag beats one window: the refined period is closer to the truth than the inducer estimate', () => {
    const truth = (60 * FPS) / 127.53;
    const env = clickEnvelope(truth, Math.ceil(60 * FPS), 0.3, 2);
    const hist = new EnvelopeHistory(Math.ceil(60 * FPS));
    hist.push(0, env);
    for (const seedErr of [0.12, -0.12, 0.05]) {
      const out = refinePeriod(hist, truth + seedErr);
      expect(out).not.toBeNull();
      expect(Math.abs(out!.periodFrames - truth)).toBeLessThan(Math.abs(seedErr) / 4);
      expect(out!.lagBeats).toBeGreaterThanOrEqual(16);
    }
  });

  it('reaches the 128-beat lag with the production history and gets more exact than at 64 beats', () => {
    const truth = (60 * FPS) / 126.21;
    const hist = new EnvelopeHistory(Math.ceil(ENVELOPE_HISTORY_SECONDS * FPS));
    hist.push(0, clickEnvelope(truth, Math.ceil(110 * FPS), 0.3, 4));
    const long = refinePeriod(hist, truth + 0.1)!;
    const short = refinePeriod(hist, truth + 0.1, [8, 16, 32, 64])!;
    expect(long.lagBeats).toBe(128);
    expect(short.lagBeats).toBe(64);
    expect(Math.abs(long.periodFrames - truth)).toBeLessThan(Math.abs(short.periodFrames - truth) + 1e-4);
    expect(driftMs4Bars(long.periodFrames, truth)).toBeLessThan(0.2);
  });

  it('returns null without history', () => {
    expect(refinePeriod(new EnvelopeHistory(100), 44)).toBeNull();
  });
});

describe('EnvelopeHistory', () => {
  it('reads back what was pushed and refuses frames it does not hold', () => {
    const h = new EnvelopeHistory(10);
    h.push(0, [1, 2, 3, 4, 5]);
    expect(Array.from(h.read(1, 3)!)).toEqual([2, 3, 4]);
    expect(h.read(3, 7)).toBeNull();
    h.push(5, [6, 7, 8, 9, 10, 11, 12]); // wraps: frames 0..1 fell out of the 10-frame ring
    expect(h.lastFrame).toBe(11);
    expect(h.read(0, 4)).toBeNull();
    expect(Array.from(h.read(2, 4)!)).toEqual([3, 4, 5]);
  });

  it('zero-fills a forward gap', () => {
    const h = new EnvelopeHistory(20);
    h.push(0, [1, 1]);
    h.push(5, [2]);
    expect(Array.from(h.read(0, 5)!)).toEqual([1, 1, 0, 0, 0, 2]);
  });
});
