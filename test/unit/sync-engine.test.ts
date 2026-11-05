import { describe, expect, it } from 'vitest';
import { SyncEngine } from '../../src/audio/sync';
import type { DeckTransport } from '../../src/audio/transport';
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
