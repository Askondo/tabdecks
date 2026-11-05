import { describe, expect, it } from 'vitest';
import {
  ENVELOPE_HISTORY_SECONDS,
  EnvelopeHistory,
  GridTracker,
  refinePeriod,
  type TrackerOutput,
} from '../../src/dsp/grid-tracker';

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
    outs.push(
      tracker.observe(
        {
          periodFrames: opts.period + (opts.periodNoise ?? 0.1) * r(),
          anchorFrame: newest + (opts.anchorNoise ?? 1) * r(),
          confidence: 0.8,
        },
        hist,
      ),
    );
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
    // Without a reset a 13 % different tempo is ignored (no change test in slice 1)…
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
