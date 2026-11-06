import { describe, expect, it } from 'vitest';
import { BeatGrid } from '../../src/audio/beatgrid';
import { SyncEngine } from '../../src/audio/sync';
import type { DeckTransport } from '../../src/audio/transport';
import { ENVELOPE_HISTORY_SECONDS, EnvelopeHistory, GridTracker } from '../../src/dsp/grid-tracker';
import { ONSET_HOP, ONSET_LATENCY_S } from '../../src/dsp/onset-detect';
import type { DeckId } from '../../src/messaging/protocol';

const SR = 48000;

/**
 * Minimal stand-in for DeckTransport exposing only what SyncEngine.update()
 * touches: grid.state, status, currentPos(ctxNow), inGapNow(), setRate().
 *
 * It models a continuously-advancing playhead, but only publishes a STATUS
 * SNAPSHOT (readPos + the ctx time it was taken) — mimicking the ~20 Hz status
 * messages that reach the main thread stale. `currentPos(ctxNow)` extrapolates
 * that snapshot forward to now; the `extrapolate` flag lets the test compare the
 * fix against the old behaviour (using the raw stale readPos).
 */
class MockDeck {
  bpm: number;
  anchor = 0;
  truePos: number;
  rate = 1; // applied playback rate (what setRate last set)
  syncHeld = false; // set by SyncEngine via grid.setSyncHold()
  downbeat: number | null = null; // detected beat-of-bar of the "1"
  confidence = 1;
  everLocked = true;
  tempoLock: 'searching' | 'locked' = 'locked';
  tempoHint: 'none' | 'refined' | 'changed' = 'none';
  private snapPos = 0;
  private snapCtxTime = 0;
  constructor(bpm: number, startPos: number, private extrapolate: boolean) {
    this.bpm = bpm;
    this.truePos = startPos;
    this.snapPos = startPos;
  }
  /** Advance the true playhead over `dt` seconds at the current rate. */
  advance(dt: number): void {
    this.truePos += this.rate * dt * SR;
  }
  /** Publish a status snapshot that is `age` seconds stale relative to now —
   *  i.e. taken when the playhead was `age` behind its current true position. */
  snapshotAged(now: number, age: number): void {
    this.snapPos = this.truePos - this.rate * age * SR;
    this.snapCtxTime = now - age;
  }
  get grid() {
    return {
      state: {
        bpm: this.bpm,
        anchor: this.anchor,
        confidence: this.confidence,
        source: 'auto' as const,
        phraseBars: null,
        downbeatOffset: this.downbeat,
        tempoLock: this.tempoLock,
        everLocked: this.everLocked,
        userOffsetSamples: 0,
        tempoHint: this.tempoHint,
      },
      // SyncEngine calls this on (dis)engage / master change.
      setSyncHold: (on: boolean) => {
        this.syncHeld = on;
      },
    };
  }
  get status() {
    return {
      mode: 'timeshift' as const,
      gesture: 'none' as const,
      behind: 0,
      rate: this.rate,
      actualRate: this.rate,
      playing: true,
      readPos: this.snapPos,
      written: this.truePos + 10 * SR,
      oldest: 0,
      trackStart: null,
      trackEnd: null,
      loopStart: null,
      loopEnd: null,
      pending: 0,
    };
  }
  currentPos(ctxNow: number): number {
    if (!this.extrapolate) return this.snapPos; // old behaviour: raw stale snapshot
    return this.snapPos + (ctxNow - this.snapCtxTime) * this.rate * SR;
  }
  inGapNow(): boolean {
    return false;
  }
  setRate(r: number): void {
    this.rate = r;
  }
}

/**
 * Run the engine for 16 s. The master snapshot is fresh each tick; the slave
 * snapshot age JITTERS within a tick (status messages don't arrive evenly), so
 * its lag varies tick-to-tick — that varying lag is the disturbance. Reading the
 * raw stale snapshot injects it as phase noise the integral can't remove;
 * extrapolating to a common `ctxNow` cancels it.
 */
function run(extrapolate: boolean) {
  const dt = 0.05;
  const master = new MockDeck(120, 0, extrapolate);
  const slave = new MockDeck(120, 0.05 * ((60 / 120) * SR), extrapolate); // small phase offset
  const transports = { A: master, B: slave } as unknown as Record<DeckId, DeckTransport>;
  const engine = new SyncEngine(SR, transports);
  engine.setMaster('A');
  engine.setEngaged('B', true);

  // Deterministic per-tick snapshot-age jitter in [0, dt) — no Math.random.
  const ages = [0.004, 0.041, 0.018, 0.049, 0.027, 0.012, 0.045, 0.033];
  const errors: number[] = [];
  let k = 0;
  // Prime the slave snapshot so currentPos has something before the first update.
  slave.snapshotAged(0, ages[0]!);
  for (let t = 0; t < 16; t += dt) {
    master.advance(dt);
    slave.advance(dt);
    master.snapshotAged(t, 0); // master fresh
    slave.snapshotAged(t, ages[k++ % ages.length]!); // slave stale by a jittered amount
    engine.update(t);
    errors.push(engine.status.error.B);
  }
  return errors;
}

describe('SyncEngine time-alignment', () => {
  it('extrapolating skewed snapshots to a common ctxNow shrinks steady-state wander', () => {
    const raw = run(false).slice(-100); // last 5 s, old behaviour
    const fixed = run(true).slice(-100); // last 5 s, with currentPos extrapolation

    const wander = (xs: number[]) => Math.max(...xs.map(Math.abs));
    const rawWander = wander(raw);
    const fixedWander = wander(fixed);

    // The fix should converge to a tight lock…
    expect(fixedWander).toBeLessThan(0.02);
    // …and be clearly better than reading the raw stale snapshot.
    expect(fixedWander).toBeLessThan(rawWander * 0.5);
  });

  it('publishes per-tick diagnostics for the engaged slave', () => {
    const dt = 0.05;
    const master = new MockDeck(120, 0, true);
    const slave = new MockDeck(124, 1234, true);
    const transports = { A: master, B: slave } as unknown as Record<DeckId, DeckTransport>;
    const engine = new SyncEngine(SR, transports);
    engine.setMaster('A');
    engine.setEngaged('B', true);

    master.advance(dt);
    slave.advance(dt);
    master.snapshotAged(0, 0);
    slave.snapshotAged(0, dt);
    engine.update(0);

    const d = engine.status.diag.B;
    expect(d).not.toBeNull();
    expect(d!.masterBpm).toBe(120);
    expect(d!.deckBpm).toBe(124);
    expect(d!.ratio).toBeCloseTo(120 / 124, 6);
    expect(Number.isFinite(d!.errorBeats)).toBe(true);
    expect(d!.coasting).toBe(false);
    // Master deck has no diagnostics.
    expect(engine.status.diag.A).toBeNull();
  });
});

/**
 * Regression for debug.png: with a correct grid, a periodic anchor SNAP (the
 * 30 ms grid re-correction firing under the loop) is a relay disturbance that
 * makes the PLL limit-cycle. `setSyncHold` freezes the grid while slaved, so the
 * snaps are suppressed and the loop settles. Here `forceSnaps` models the old
 * (pre-hold) behaviour by applying the snap regardless of the hold flag.
 */
function runWithAnchorSnaps(forceSnaps: boolean) {
  const dt = 0.05;
  const master = new MockDeck(120, 0, true);
  const slave = new MockDeck(120, 0.03 * ((60 / 120) * SR), true);
  const transports = { A: master, B: slave } as unknown as Record<DeckId, DeckTransport>;
  const engine = new SyncEngine(SR, transports);
  engine.setMaster('A'); // engaging B below sets slave.syncHeld = true via applyHolds
  engine.setEngaged('B', true);

  const snap = Math.round(0.03 * SR); // ~30 ms — just over the grid's re-correct threshold
  const errors: number[] = [];
  let tick = 0;
  master.snapshotAged(0, 0);
  slave.snapshotAged(0, 0);
  for (let t = 0; t < 16; t += dt) {
    master.advance(dt);
    slave.advance(dt);
    // Every ~1 s, detection would re-snap the anchor by ±30 ms (alternating =
    // relay). The fix suppresses it while held; forceSnaps replays the old bug.
    if (tick > 0 && tick % 20 === 0 && (forceSnaps || !slave.syncHeld)) {
      slave.anchor += tick % 40 === 0 ? snap : -snap;
    }
    master.snapshotAged(t, 0);
    slave.snapshotAged(t, 0);
    engine.update(t);
    errors.push(engine.status.error.B);
    tick++;
  }
  return errors;
}

describe('SyncEngine sync-hold (anchor-snap limit cycle)', () => {
  it('freezes BOTH the slave and the chased master deck grid', () => {
    const master = new MockDeck(130, 0, true);
    const slave = new MockDeck(128, 0, true);
    const transports = { A: master, B: slave } as unknown as Record<DeckId, DeckTransport>;
    const engine = new SyncEngine(SR, transports);
    engine.setMaster('A');
    engine.setEngaged('B', true);
    expect(slave.syncHeld).toBe(true); // slave: PLL owns its phase
    expect(master.syncHeld).toBe(true); // master: frozen while chased, so its
    //                                     anchor can't jump under the slave
    engine.setEngaged('B', false);
    expect(slave.syncHeld).toBe(false);
    expect(master.syncHeld).toBe(false); // both released when sync ends
  });

  it('freezing the grid while slaved collapses the anchor-snap limit cycle', () => {
    const held = runWithAnchorSnaps(false).slice(-120); // fix: snaps suppressed
    const relay = runWithAnchorSnaps(true).slice(-120); // old: anchor snaps under the loop

    const wander = (xs: number[]) => Math.max(...xs.map(Math.abs));
    const heldWander = wander(held);
    const relayWander = wander(relay);

    expect(heldWander).toBeLessThan(0.02); // settles to a tight lock
    expect(heldWander).toBeLessThan(relayWander * 0.5); // clearly better than the relay
  });
});

describe('SyncEngine phase-snap (bar vs beat alignment)', () => {
  const PERIOD = (60 / 120) * SR; // 24000 samples/beat @ 120 BPM

  function rig(slaveOffsetBeats: number, downbeatsKnown: boolean) {
    const master = new MockDeck(120, 0, true); // on its downbeat (bar phase 0)
    const slave = new MockDeck(120, slaveOffsetBeats * PERIOD, true);
    if (downbeatsKnown) {
      master.downbeat = 0;
      slave.downbeat = 0;
    }
    const transports = { A: master, B: slave } as unknown as Record<DeckId, DeckTransport>;
    const engine = new SyncEngine(SR, transports);
    engine.setMaster('A');
    master.snapshotAged(0, 0);
    slave.snapshotAged(0, 0);
    return engine.phaseSnapTarget('B', 0);
  }

  it('aligns the DOWNBEAT (whole bar) when both decks know their "1"', () => {
    // Slave sits 2 beats into the bar → snap back a whole 2 beats onto the master's "1".
    const target = rig(2, true);
    expect(target).not.toBeNull();
    expect(Math.abs(target!)).toBeLessThan(1); // lands on pos 0 = master downbeat
  });

  it('falls back to nearest-BEAT align when the downbeat is unknown', () => {
    // 2.3 beats off, no downbeat: corrects the 0.3 fractional beat but LEAVES the
    // 2-beat bar offset — i.e. beat-locked (green) yet a bar out, the old behaviour.
    const target = rig(2.3, false);
    expect(target).not.toBeNull();
    expect(Math.abs(target! - 2 * PERIOD)).toBeLessThan(1);
  });
});

describe('SyncEngine trust gate (everLocked, not tempoLock)', () => {
  function dip(everLocked: boolean) {
    const master = new MockDeck(120, 0, true);
    const slave = new MockDeck(120, 0, true);
    slave.confidence = 0.1; // a confidence dip on the synced deck
    slave.tempoLock = 'searching'; // tempo not yet exact
    slave.everLocked = everLocked;
    const transports = { A: master, B: slave } as unknown as Record<DeckId, DeckTransport>;
    const engine = new SyncEngine(SR, transports);
    engine.setMaster('A');
    engine.setEngaged('B', true);
    slave.rate = 1.05; // the PLL's current rate (after engaging, which starts from 1×)
    master.snapshotAged(0, 0);
    slave.snapshotAged(0, 0);
    engine.update(0);
    return { slave, engine };
  }

  it('confidence dip on a synced deck before tempo lock → coasts, no reset to 1×', () => {
    const { slave, engine } = dip(true);
    expect(slave.rate).toBe(1.05);
    expect(engine.status.diag.B?.coasting).toBe(true);
  });

  it('a deck that never had a confident estimate is released to 1×', () => {
    const { slave } = dip(false);
    expect(slave.rate).toBe(1);
  });
});

describe('SyncEngine tempo hint', () => {
  it('passes both frozen grids\' hints (slave and chased master) through to the scope; none under release', () => {
    const master = new MockDeck(120, 0, true);
    const slave = new MockDeck(120, 0, true);
    const transports = { A: master, B: slave } as unknown as Record<DeckId, DeckTransport>;
    const engine = new SyncEngine(SR, transports);
    engine.setMaster('A');
    engine.setEngaged('B', true);
    const tick = (t: number) => {
      master.snapshotAged(t, 0);
      slave.snapshotAged(t, 0);
      engine.update(t);
    };

    tick(0);
    expect(engine.status.diag.B!.tempoHint).toBe('none');
    slave.tempoHint = 'refined';
    tick(0.05);
    expect(engine.status.diag.B!.tempoHint).toBe('refined');
    slave.tempoHint = 'changed';
    tick(0.1);
    expect(engine.status.diag.B!.tempoHint).toBe('changed');
    expect(engine.status.diag.B!.masterTempoHint).toBe('none');

    // The chased master is frozen too: its source moving to another tempo must reach the scope as well.
    slave.tempoHint = 'none';
    master.tempoHint = 'changed';
    tick(0.15);
    expect(engine.status.diag.B!.masterTempoHint).toBe('changed');

    engine.setEngaged('B', false); // release: no loop telemetry, so no hint on the scope
    expect(engine.status.diag.B).toBeNull();
  });
});

// ── Closed loop: real BeatGrid + real GridTracker on both decks, as the mixer runs them ───────────────

const FPS = SR / ONSET_HOP;
const T0 = 20.3; // first beat of every synthetic track, in onset-envelope frames

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
}

/** Click-track onset envelope: a kick per beat at fractional frame positions. */
function clicks(periodFrames: number, frames: number, seed: number): Float32Array {
  const env = new Float32Array(frames);
  const r = lcg(seed);
  for (let k = 0; ; k++) {
    const t = T0 + k * periodFrames + 0.3 * r();
    const i = Math.floor(t);
    if (i + 1 >= frames) break;
    const fr = t - i;
    const gain = k % 4 === 0 ? 1 : 0.7;
    env[i]! += gain * (1 - fr);
    env[i + 1]! += gain * fr;
  }
  return env;
}

/**
 * A deck whose beat grid is a real BeatGrid fed by a real GridTracker with one jittered observation per second of
 * a steady click track (the DetectionDriver's job in the mixer), on top of the MockDeck playhead. `periodBias` makes
 * the inducer's rough tempo wrong by that fraction (the long-lag refinement then has something to correct).
 */
class TrackedDeck extends MockDeck {
  readonly beatGrid = new BeatGrid(SR);
  readonly truthPeriodFrames: number;
  private readonly tracker = new GridTracker(FPS);
  private readonly hist = new EnvelopeHistory(Math.ceil(ENVELOPE_HISTORY_SECONDS * FPS));
  private readonly env: Float32Array;
  private readonly rand: (() => number);
  private fed = 0;

  constructor(truthBpm: number, startFrac: number, seed: number, private readonly periodBias = 0) {
    super(truthBpm, TrackedDeck.beatSample(truthBpm, 40) + startFrac * ((60 / truthBpm) * SR), true);
    this.truthPeriodFrames = (60 * FPS) / truthBpm;
    this.env = clicks(this.truthPeriodFrames, Math.ceil(140 * FPS), seed);
    this.rand = lcg(seed + 100);
  }

  /** Absolute sample of true beat k (what the grid's anchor is when the tracker is exact). */
  static beatSample(truthBpm: number, k: number): number {
    return (T0 + k * ((60 * FPS) / truthBpm)) * ONSET_HOP + ONSET_HOP / 2 - ONSET_LATENCY_S * SR;
  }

  override get grid(): MockDeck['grid'] {
    return this.beatGrid as unknown as MockDeck['grid'];
  }

  /** The recording reaches `sec` seconds: add the envelope and, from 4 s on, observe once. */
  feed(sec: number): void {
    const upTo = Math.floor(sec * FPS);
    this.hist.push(this.fed, this.env.subarray(this.fed, upTo));
    this.fed = upTo;
    if (sec < 4) return;
    const pf = this.truthPeriodFrames;
    const newest = T0 + Math.floor((upTo - T0) / pf) * pf;
    this.tracker.setHold(this.beatGrid.isSyncHeld);
    this.beatGrid.updateFromTracker(
      this.tracker.observe(
        { periodFrames: pf * (1 + this.periodBias) + 0.1 * this.rand(), anchorFrame: newest + this.rand(), confidence: 0.8 },
        this.hist,
      ),
    );
  }
}

interface Tick {
  t: number;
  err: number;
  anchorA: number | null;
  anchorB: number | null;
  bpmB: number | null;
  lockB: string;
  hint: string | null;
}

/** Master A (126 BPM) and slave B (128 BPM), trackers fed every second; B's SYNC toggled at the given times. */
function closedLoop(opts: { on: number[]; off?: number[]; end: number; bBias?: number }): { trace: Tick[]; a: TrackedDeck; b: TrackedDeck } {
  const dt = 0.05;
  const a = new TrackedDeck(126, 0.3, 1);
  const b = new TrackedDeck(128, 0.4, 2, opts.bBias ?? 0);
  const engine = new SyncEngine(SR, { A: a, B: b } as unknown as Record<DeckId, DeckTransport>);
  engine.setMaster('A');
  const trace: Tick[] = [];
  const pending = [...opts.on.map((t) => [t, true] as const), ...(opts.off ?? []).map((t) => [t, false] as const)].sort((x, y) => x[0] - y[0]);
  for (let i = 0; i * dt < opts.end; i++) {
    const t = i * dt;
    while (pending.length && pending[0]![0] <= t) {
      const on = pending.shift()![1];
      engine.setEngaged('B', on);
      if (!on) continue;
      // As engine.phaseSnap does on SYNC: seek the slave's playhead onto the master's phase, then reset the loop.
      b.snapshotAged(t, 0);
      a.snapshotAged(t, 0);
      const target = engine.phaseSnapTarget('B', t);
      if (target !== null) b.truePos = target;
      engine.resetLoop('B');
    }
    a.advance(dt);
    b.advance(dt);
    if (i % 20 === 0 && t >= 1) {
      a.feed(Math.round(t));
      b.feed(Math.round(t));
    }
    a.snapshotAged(t, 0);
    b.snapshotAged(t, 0);
    engine.update(t);
    trace.push({
      t,
      err: engine.status.error.B,
      anchorA: a.beatGrid.state.anchor,
      anchorB: b.beatGrid.state.anchor,
      bpmB: b.beatGrid.state.bpm,
      lockB: b.beatGrid.state.tempoLock,
      hint: engine.status.diag.B?.tempoHint ?? null,
    });
  }
  return { trace, a, b };
}

const worst = (xs: number[]): number => Math.max(...xs.map(Math.abs));

describe('SyncEngine closed loop with a real grid and tracker', () => {
  it('locked decks: jittered estimates on both decks while synced → no grid step reaches the PLL, error stays in band', () => {
    const { trace } = closedLoop({ on: [40], end: 110 });
    const before = trace.filter((x) => x.t < 40);
    expect(before.at(-1)!.lockB).toBe('locked'); // precondition: the grid was exact when SYNC went on
    // Positive control: without SYNC the grid does follow the tracker (the anchor moves with each estimate).
    expect(new Set(before.filter((x) => x.t > 20).map((x) => x.anchorB)).size).toBeGreaterThan(3);

    const held = trace.filter((x) => x.t > 40.1);
    expect(new Set(held.map((x) => x.anchorB)).size).toBe(1); // slave grid frozen: no phase step from detection
    expect(new Set(held.map((x) => x.anchorA)).size).toBe(1); // …and the chased master's too
    expect(worst(trace.filter((x) => x.t > 80).map((x) => x.err))).toBeLessThan(0.03);
    expect(held.every((x) => x.hint === 'none')).toBe(true); // a steady track has nothing to tell the DJ
  });

  it('SYNC while the slave is still searching (rough BPM 0.33 % off): frozen grid, PLL in band, hint, refined grid after re-SYNC', () => {
    const { trace, b } = closedLoop({ on: [6, 75], off: [70], end: 125, bBias: 0.0033 });
    const engageState = trace.find((x) => x.t >= 6)!;
    expect(engageState.lockB).toBe('searching'); // precondition

    const held = trace.filter((x) => x.t > 6.1 && x.t < 70);
    expect(new Set(held.map((x) => x.anchorB)).size).toBe(1); // no phase step while the tracker locks underneath
    expect(new Set(held.map((x) => x.bpmB)).size).toBe(1);
    expect(held.every((x) => x.lockB === 'searching')).toBe(true); // the displayed state is frozen with the grid
    expect(worst(held.filter((x) => x.t > 40).map((x) => x.err))).toBeLessThan(0.03);
    expect(held.some((x) => x.hint === 'refined')).toBe(true); // the DJ is told a better tempo exists
    expect(held.at(-1)!.hint).toBe('refined');

    // Release at 70 s: the scope has nothing to show; the refined grid is adopted on the next estimates.
    const released = trace.filter((x) => x.t > 70.2 && x.t < 75);
    expect(released.every((x) => x.hint === null)).toBe(true);
    const adopted = released.at(-1)!;
    expect(Math.abs(adopted.bpmB! - 128)).toBeLessThan(0.05);
    const periodSamples = (60 / 128) * SR;
    const off = (adopted.anchorB! - TrackedDeck.beatSample(128, 0)) / periodSamples;
    expect(Math.abs(off - Math.round(off)) * (60 / 128) * 1000).toBeLessThan(15); // on the true beats, ms

    // Re-SYNC at 75 s on the refined grid: one bounded pull-in (settles within 20 s and never rings back out of
    // the band afterwards), and nothing left to hint.
    const resynced = trace.filter((x) => x.t > 75.1);
    expect(resynced.every((x) => x.hint === 'none')).toBe(true);
    const settled = resynced.find((x) => Math.abs(x.err) < 0.03)!;
    expect(settled.t).toBeLessThan(95);
    expect(worst(resynced.filter((x) => x.t >= settled.t).map((x) => x.err))).toBeLessThan(0.05);
    expect(worst(resynced.filter((x) => x.t > 105).map((x) => x.err))).toBeLessThan(0.03);
    expect(b.beatGrid.state.tempoHint).toBe('none');
  });
});

