import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLL,
  initPllState,
  phaseError,
  phaseOf,
  phaseSnapOffset,
  phaseSnapRatio,
  pllStep,
  type GridSnapshot,
  type PllConfig,
} from '../../src/dsp/pll';

const SR = 48000;

describe('phase math', () => {
  const grid: GridSnapshot = { bpm: 120, anchor: 1000 };

  it('phaseOf wraps correctly', () => {
    expect(phaseOf(1000, grid, SR)).toBe(0);
    expect(phaseOf(1000 + 12000, grid, SR)).toBeCloseTo(0.5, 10);
    expect(phaseOf(1000 - 12000, grid, SR)).toBeCloseTo(0.5, 10); // negative side
  });

  it('phaseError takes the shortest path', () => {
    expect(phaseError(0.1, 0.9)).toBeCloseTo(0.2, 10);
    expect(phaseError(0.9, 0.1)).toBeCloseTo(-0.2, 10);
    expect(phaseError(0.5, 0.5)).toBe(0);
  });

  it('phaseSnapOffset seeks the shortest direction to align phase', () => {
    const period = 24000; // 120 BPM @ 48k
    // deck 0.3 beat behind master → seek forward 0.3 beat.
    expect(phaseSnapOffset(0.5, 0.2, period)).toBeCloseTo(0.3 * period, 6);
    // deck 0.3 beat ahead → seek back 0.3 beat (shortest), not +0.7.
    expect(phaseSnapOffset(0.2, 0.5, period)).toBeCloseTo(-0.3 * period, 6);
    // wrap-around: master 0.05, deck 0.95 → +0.1 beat, not -0.9.
    expect(phaseSnapOffset(0.05, 0.95, period)).toBeCloseTo(0.1 * period, 6);
  });
});

describe('pllStep', () => {
  it('matches tempo (rate = ratio) at zero phase error', () => {
    const out = pllStep(initPllState(), {
      masterGrid: { bpm: 120, anchor: 0 },
      masterPos: 0,
      masterRate: 1.05,
      deckGrid: { bpm: 126, anchor: 0 },
      deckPos: 0,
      sampleRate: SR,
    });
    expect(out.ratio).toBeCloseTo((120 * 1.05) / 126, 10);
    expect(out.errorBeats).toBe(0);
    expect(out.rate).toBeCloseTo(out.ratio, 10); // err 0 → no dev → pure ratio
  });

  it('applies the tempo-match ratio even when it far exceeds the bend limit', () => {
    // 140/120 ≈ 1.167 — well beyond ± maxDev. Sync MUST still match tempo, so the
    // rate follows the ratio; only the phase bend is limited to ± maxDev.
    const out = pllStep(initPllState(), {
      masterGrid: { bpm: 140, anchor: 0 },
      masterPos: 0,
      masterRate: 1,
      deckGrid: { bpm: 120, anchor: 0 },
      deckPos: 0,
      sampleRate: SR,
    });
    expect(out.ratio).toBeCloseTo(140 / 120, 10);
    expect(out.rate).toBeCloseTo(140 / 120, 10); // err 0 → bend 1 → exactly ratio
    expect(out.ratioInRange).toBe(true); // achievable within the [0.5,2] range
  });

  it('reports ratioInRange false (and clamps) only beyond the [0.5,2] range', () => {
    const out = pllStep(initPllState(), {
      masterGrid: { bpm: 174, anchor: 0 },
      masterPos: 0,
      masterRate: 1,
      deckGrid: { bpm: 80, anchor: 0 },
      deckPos: 0,
      sampleRate: SR,
    });
    expect(out.ratio).toBeCloseTo(174 / 80, 10); // 2.175 — too far to sync
    expect(out.ratioInRange).toBe(false);
    expect(out.rate).toBeCloseTo(2, 10); // clamped to the transport varispeed max
  });
});

describe('closed-loop PLL simulation', () => {
  /** Simulate the real control loop: 20 Hz rate updates, playheads advance. */
  function simulate(opts: {
    masterBpm: number;
    deckBpm: number;
    startOffsetBeats: number;
    seconds: number;
    masterRateAt?: (t: number) => number;
    cfg?: PllConfig;
  }) {
    const dt = 0.05; // 20 Hz status cadence
    const masterGrid: GridSnapshot = { bpm: opts.masterBpm, anchor: 0 };
    const deckGrid: GridSnapshot = { bpm: opts.deckBpm, anchor: 0 };
    const deckPeriod = (60 / opts.deckBpm) * SR;
    const state = initPllState();
    let masterPos = 0;
    let deckPos = opts.startOffsetBeats * deckPeriod;
    // Start at the tempo-match ratio (as SyncEngine pre-sets on engage).
    let rate = opts.masterBpm / opts.deckBpm;
    const errors: number[] = [];
    const rates: number[] = [];
    for (let t = 0; t < opts.seconds; t += dt) {
      const masterRate = opts.masterRateAt?.(t) ?? 1;
      masterPos += masterRate * dt * SR;
      deckPos += rate * dt * SR;
      const out = pllStep(state, { masterGrid, masterPos, masterRate, deckGrid, deckPos, sampleRate: SR }, opts.cfg);
      rate = out.rate;
      errors.push(out.errorBeats);
      rates.push(rate);
    }
    return { errors, rates };
  }

  it('converges phase error below 10 ms from a 0.4-beat offset (gentle loop — slower pull-in)', () => {
    // The gentle gains (flat, low-hunt lock) absorb a big offset slowly; engage
    // hard-snaps phase, so the loop rarely has to pull in from this far in practice.
    const { errors } = simulate({ masterBpm: 120, deckBpm: 120, startOffsetBeats: 0.4, seconds: 20 });
    const tail = errors.slice(-20); // last 1 s; 10 ms = 0.02 beats
    for (const e of tail) expect(Math.abs(e)).toBeLessThan(0.02);
  });

  it('converges across a tempo difference (126 → synced to 120)', () => {
    const { errors } = simulate({ masterBpm: 120, deckBpm: 126, startOffsetBeats: -0.3, seconds: 10 });
    const tail = errors.slice(-20);
    for (const e of tail) expect(Math.abs(e)).toBeLessThan(0.02);
  });

  it('holds lock through master rate wobble (±0.5 BPM equivalent)', () => {
    const { errors } = simulate({
      masterBpm: 120,
      deckBpm: 120,
      startOffsetBeats: 0.1,
      seconds: 20,
      masterRateAt: (t) => 1 + (0.5 / 120) * Math.sin(t * 0.7),
    });
    const tail = errors.slice(-200); // last 10 s
    for (const e of tail) expect(Math.abs(e)).toBeLessThan(0.05);
  });

  it('never exceeds the rate clamp during convergence', () => {
    const { rates } = simulate({ masterBpm: 120, deckBpm: 120, startOffsetBeats: 0.5, seconds: 8 });
    for (const r of rates) {
      expect(r).toBeGreaterThanOrEqual(1 - DEFAULT_PLL.maxDev);
      expect(r).toBeLessThanOrEqual(1 + DEFAULT_PLL.maxDev);
    }
  });

  it('settles to a STEADY rate — no "ramping up and down" limit cycle', () => {
    // Constant grid-BPM mismatch (deck 120.5 vs master 120): the loop must
    // settle to a steady corrected rate, not hunt. This is the deck-B wobble.
    const { errors, rates } = simulate({
      masterBpm: 120,
      deckBpm: 120.5,
      startOffsetBeats: 0,
      seconds: 20,
    });
    const tailRates = rates.slice(-100); // last 5 s
    const range = Math.max(...tailRates) - Math.min(...tailRates);
    expect(range).toBeLessThan(0.004); // < 0.4% rate wander — steady, not ramping
    const tailErr = errors.slice(-100);
    for (const e of tailErr) expect(Math.abs(e)).toBeLessThan(0.03);
  });

  /**
   * Drive the loop with injected phase-MEASUREMENT noise (inter-deck status
   * jitter) and report the TRUE steady-state phase wander — i.e. how much the
   * loop's noisy rate corrections perturb the real deck phase. Lower kP + heavier
   * error smoothing should reject more of it.
   */
  function huntUnderNoise(cfg: PllConfig) {
    const dt = 0.05;
    const masterGrid: GridSnapshot = { bpm: 130, anchor: 0 };
    const deckGrid: GridSnapshot = { bpm: 127, anchor: 0 };
    const period = (60 / 127) * SR; // deck samples per beat
    const masterPeriod = (60 / 130) * SR;
    const state = initPllState();
    let masterPos = 0;
    let deckPosTrue = 0;
    let rate = 130 / 127;
    const trueErr: number[] = [];
    for (let i = 0; i < 600; i++) {
      masterPos += dt * SR;
      deckPosTrue += rate * dt * SR;
      // Deterministic measurement noise (~±0.02 beat) — no Math.random.
      const noiseBeats = 0.013 * Math.sin(i * 1.3) + 0.009 * Math.sin(i * 0.37 + 1);
      const out = pllStep(
        state,
        { masterGrid, masterPos, masterRate: 1, deckGrid, deckPos: deckPosTrue + noiseBeats * period, sampleRate: SR },
        cfg,
      );
      rate = out.rate;
      // TRUE phase error (noise-free).
      const mp = ((masterPos / masterPeriod) % 1 + 1) % 1;
      const dp = ((deckPosTrue / period) % 1 + 1) % 1;
      let e = (mp - dp) % 1;
      if (e >= 0.5) e -= 1;
      if (e < -0.5) e += 1;
      trueErr.push(e);
    }
    const tail = trueErr.slice(-200);
    return Math.max(...tail.map(Math.abs));
  }

  it('gentler gains reject phase-measurement noise — flatter steady-state lock', () => {
    const hot = huntUnderNoise({ ...DEFAULT_PLL, kP: 0.6, errLp: 0.45 }); // pre-detune
    const calm = huntUnderNoise(DEFAULT_PLL); // shipped (gentle) gains
    expect(calm).toBeLessThan(hot); // the detune measurably reduces the hunt
    expect(calm).toBeLessThan(0.01); // and stays well inside the green band
  });

  it('locks a large tempo gap (134↔127) even with a tiny ±2% bend — debug.png', () => {
    // The bug: the absolute-rate clamp pinned the rate at 1+maxDev (1.02) so the
    // deck (needing 134/127≈1.055) never reached tempo and phase slipped forever.
    const cfg: PllConfig = { ...DEFAULT_PLL, maxDev: 0.02 };
    const { errors, rates } = simulate({
      masterBpm: 134,
      deckBpm: 127,
      startOffsetBeats: 0.2,
      seconds: 24,
      cfg,
    });
    const ratio = 134 / 127;
    const tailRates = rates.slice(-40);
    // Rate tracks the tempo-match ratio (≈1.055), impossible if pinned at 1.02.
    expect(Math.max(...tailRates)).toBeGreaterThan(1.03);
    for (const r of tailRates) expect(Math.abs(r - ratio)).toBeLessThan(ratio * cfg.maxDev + 1e-6);
    // And phase locks tight.
    const tailErr = errors.slice(-40);
    for (const e of tailErr) expect(Math.abs(e)).toBeLessThan(0.02);
  });
});

describe('disturbance robustness (real-world effects the basic sim misses)', () => {
  // The basic closed-loop sim above passes even when the live system drifts,
  // because it omits two real disturbances: (1) the commanded rate doesn't take
  // effect instantly — the playhead smooths toward it over ~10 ms; (2) every
  // ~1 s the grid anchor steps when tempo detection re-locks the phase. This sim
  // injects both and asserts the loop stays bounded and recovers rather than
  // accumulating / running away.
  function simulateWithDisturbance(opts: {
    masterBpm: number;
    deckBpm: number;
    seconds: number;
    /** Periodic grid-anchor step (samples) applied to the deck grid. */
    anchorStepSamples: number;
    anchorStepEverySec: number;
  }) {
    const dt = 0.05; // 20 Hz
    const masterGrid: GridSnapshot = { bpm: opts.masterBpm, anchor: 0 };
    const deckGrid: GridSnapshot = { bpm: opts.deckBpm, anchor: 0 };
    const state = initPllState();
    // ~10 ms rate smoothing, evaluated per 50 ms tick.
    const alpha = 1 - Math.exp(-dt / 0.01);
    let masterPos = 0;
    let deckPos = 0;
    let commanded = 1;
    let actual = 1; // lags `commanded`
    let lastStep = 0;
    const errors: number[] = [];
    const rates: number[] = [];
    for (let t = 0; t < opts.seconds; t += dt) {
      // Playhead advances at the ACTUAL (smoothed) rate, not the command.
      actual += (commanded - actual) * alpha;
      masterPos += 1 * dt * SR;
      deckPos += actual * dt * SR;
      // Periodic anchor step (tempo re-lock phase jitter).
      if (t - lastStep >= opts.anchorStepEverySec) {
        deckGrid.anchor += opts.anchorStepSamples;
        lastStep = t;
      }
      const out = pllStep(state, {
        masterGrid,
        masterPos,
        masterRate: 1,
        deckGrid,
        deckPos,
        sampleRate: SR,
      });
      commanded = out.rate;
      errors.push(out.errorBeats);
      rates.push(actual);
    }
    return { errors, rates };
  }

  it('stays bounded and in-clamp under rate-lag + periodic anchor steps', () => {
    const { errors, rates } = simulateWithDisturbance({
      masterBpm: 120,
      deckBpm: 120,
      seconds: 30,
      anchorStepSamples: Math.round(0.02 * SR), // ±20 ms phase nudge
      anchorStepEverySec: 1,
    });
    // No runaway: every error stays well within half a beat.
    for (const e of errors) expect(Math.abs(e)).toBeLessThan(0.5);
    // Rate never escapes the vinyl clamp.
    for (const r of rates) {
      expect(r).toBeGreaterThanOrEqual(1 - DEFAULT_PLL.maxDev - 1e-9);
      expect(r).toBeLessThanOrEqual(1 + DEFAULT_PLL.maxDev + 1e-9);
    }
    // The loop recovers between disturbances rather than accumulating: the tail
    // error magnitude is no worse than the anchor step itself (~0.04 beat).
    const tail = errors.slice(-100);
    const tailMax = Math.max(...tail.map(Math.abs));
    expect(tailMax).toBeLessThan(0.08);
  });
});

describe('phaseSnapRatio', () => {
  it('engine phaseSnap: exact ratio — master / deck BPM, unrounded', () => {
    expect(phaseSnapRatio(127.53, 126.9)).toBeCloseTo(127.53 / 126.9, 12);
    expect(phaseSnapRatio(127.53, 126.9)).not.toBeCloseTo(128 / 127, 4); // the old rounded ratio
  });

  it('is limited to the varispeed range', () => {
    expect(phaseSnapRatio(200, 90)).toBe(2);
    expect(phaseSnapRatio(70, 180)).toBe(0.5);
  });
});
