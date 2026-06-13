import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLL,
  initPllState,
  phaseError,
  phaseOf,
  phaseSnapOffset,
  pllStep,
  type GridSnapshot,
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

  it('clamps to 1 ± maxDev and reports out-of-range ratios', () => {
    const out = pllStep(initPllState(), {
      masterGrid: { bpm: 174, anchor: 0 },
      masterPos: 0,
      masterRate: 1,
      deckGrid: { bpm: 120, anchor: 0 },
      deckPos: 0,
      sampleRate: SR,
    });
    expect(out.ratioInRange).toBe(false);
    expect(out.rate).toBe(1 + DEFAULT_PLL.maxDev);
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
  }) {
    const dt = 0.05; // 20 Hz status cadence
    const masterGrid: GridSnapshot = { bpm: opts.masterBpm, anchor: 0 };
    const deckGrid: GridSnapshot = { bpm: opts.deckBpm, anchor: 0 };
    const deckPeriod = (60 / opts.deckBpm) * SR;
    const state = initPllState();
    let masterPos = 0;
    let deckPos = opts.startOffsetBeats * deckPeriod;
    let rate = 1;
    const errors: number[] = [];
    const rates: number[] = [];
    for (let t = 0; t < opts.seconds; t += dt) {
      const masterRate = opts.masterRateAt?.(t) ?? 1;
      masterPos += masterRate * dt * SR;
      deckPos += rate * dt * SR;
      const out = pllStep(state, { masterGrid, masterPos, masterRate, deckGrid, deckPos, sampleRate: SR });
      rate = out.rate;
      errors.push(out.errorBeats);
      rates.push(rate);
    }
    return { errors, rates };
  }

  it('converges phase error below 10 ms within 4 bars at 120 BPM', () => {
    const { errors } = simulate({ masterBpm: 120, deckBpm: 120, startOffsetBeats: 0.4, seconds: 8 });
    const tail = errors.slice(-20); // 4 bars = 8 s; 10 ms = 0.02 beats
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
});
