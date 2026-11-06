import { describe, expect, it } from 'vitest';
import { BeatGrid, REFINED_HINT_PHASE_S, REFINED_HINT_REL } from '../../src/audio/beatgrid';
import type { TempoLock, TrackerOutput } from '../../src/dsp/grid-tracker';
import { ONSET_HOP, ONSET_LATENCY_S } from '../../src/dsp/onset-detect';

const SR = 48000;
const FPS = SR / ONSET_HOP;

function manualGrid(bpm = 120, anchor = 1000): BeatGrid {
  const g = new BeatGrid(SR);
  g.setManualBpm(bpm, anchor);
  return g;
}

/** A tracker output for a tempo in BPM (the tracker speaks periods in onset frames). */
function out(
  bpm: number,
  anchorFrame: number,
  confidence = 0.8,
  lock: TempoLock = 'searching',
  extra: Partial<TrackerOutput> = {},
): TrackerOutput {
  return {
    lock,
    periodFrames: (60 * FPS) / bpm,
    anchorFrame,
    relocked: false,
    changeSuspected: false,
    periodStdErr: null,
    confidence,
    ...extra,
  };
}

describe('BeatGrid math', () => {
  it('round-trips beat index ↔ sample', () => {
    const g = manualGrid(120, 1000); // period = 24000
    expect(g.beatSamples).toBe(24000);
    expect(g.beatIndexAt(1000)).toBe(0);
    expect(g.beatIndexAt(1000 + 24000 * 2.5)).toBeCloseTo(2.5, 10);
    expect(g.sampleAtBeat(3)).toBe(1000 + 72000);
  });

  it('nearestBeat snaps both directions', () => {
    const g = manualGrid(120, 0);
    expect(g.nearestBeat(11000)).toBe(0); // < half period
    expect(g.nearestBeat(13000)).toBe(24000);
    expect(g.nearestBeat(24000)).toBe(24000);
  });

  it('nextBoundary is strictly after the position', () => {
    const g = manualGrid(120, 0);
    expect(g.nextBoundary(0, 1)).toBe(24000); // exactly on a boundary → next one
    expect(g.nextBoundary(1, 1)).toBe(24000);
    expect(g.nextBoundary(24000, 1)).toBe(48000);
    // 4-beat (1-bar) quantum
    expect(g.nextBoundary(30000, 4)).toBe(96000);
    // quarter-beat quantum
    expect(g.nextBoundary(3000, 0.25)).toBe(6000);
  });

  it('returns null without a grid', () => {
    const g = new BeatGrid(SR);
    expect(g.beatIndexAt(0)).toBeNull();
    expect(g.nextBoundary(0, 1)).toBeNull();
    expect(g.state.bpm).toBeNull();
  });
});

describe('BeatGrid tap + nudge + modes', () => {
  it('tap tempo sets a manual grid from intervals', () => {
    const g = new BeatGrid(SR);
    const period = (60 / 128) * SR;
    for (let i = 0; i < 4; i++) g.tap(100000 + i * period);
    expect(g.state.source).toBe('manual');
    expect(g.state.bpm).toBeCloseTo(128, 1);
    expect(g.state.anchor).toBeCloseTo(100000 + 3 * period, 0);
    expect(g.state.confidence).toBe(1);
  });

  it('tap is exact, typed and ± BPM are whole numbers', () => {
    const g = new BeatGrid(SR);
    const period = (60 / 127.53) * SR;
    g.tap(0);
    g.tap(period);
    expect(g.state.bpm).toBeCloseTo(127.53, 6); // not 128
    g.setManualBpm(127.53); // typed
    expect(g.state.bpm).toBe(128);
  });

  it('stale taps are discarded (3 s window)', () => {
    const g = new BeatGrid(SR);
    g.tap(0);
    g.tap(SR * 10); // 10 s later — first tap dropped, still only 1 live tap
    expect(g.state.bpm).toBeNull();
  });

  it('nudge shifts the anchor by milliseconds', () => {
    const g = manualGrid(120, 1000);
    g.nudge(10);
    expect(g.state.anchor).toBe(1000 + 480);
    g.nudge(-20);
    expect(g.state.anchor).toBe(1000 - 480);
  });

  it('manual mode ignores the tracker; clearManual re-enables auto', () => {
    const g = manualGrid(120, 0);
    g.updateFromTracker(out(174, 100, 0.9));
    expect(g.state.bpm).toBe(120);
    g.clearManual();
    // clearManual resets to fresh auto → the next confident output is adopted immediately.
    g.updateFromTracker(out(174, 100, 0.9));
    expect(g.state.bpm).toBeCloseTo(174, 6);
    expect(g.state.source).toBe('auto');
  });

  it('low-confidence output decays confidence but keeps the grid', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000, 0.8));
    g.updateFromTracker(out(90, 5, 0.05));
    expect(g.state.bpm).toBeCloseTo(120, 6);
    expect(g.state.confidence).toBeLessThan(0.8);
  });
});

describe('BeatGrid tracker mapping', () => {
  it('updateFromTracker maps anchorFrame to anchorFrame·ONSET_HOP + ONSET_HOP/2 − ONSET_LATENCY_S·sr', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(125, 1000));
    expect(g.state.anchor).toBeCloseTo(1000 * ONSET_HOP + ONSET_HOP / 2 - ONSET_LATENCY_S * SR, 9);
  });

  it('adopts an exact BPM: never rounded', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(127.53, 1000));
    expect(g.state.bpm).toBeCloseTo(127.53, 9);
    expect(g.beatSamples).toBeCloseTo((60 / 127.53) * SR, 6);
  });

  it('follows each new tracker output (the tracker, not the grid, is the smoother)', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000, 0.8, 'searching'));
    expect(g.state.tempoLock).toBe('searching');
    g.updateFromTracker(out(120.2, 1010, 0.8, 'locked'));
    expect(g.state.bpm).toBeCloseTo(120.2, 9);
    expect(g.state.tempoLock).toBe('locked');
  });
});

describe('BeatGrid ever-locked flag', () => {
  function locked(bpm = 120): BeatGrid {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(bpm, 1000));
    return g;
  }

  it('is set on the first confident output', () => {
    const g = new BeatGrid(SR);
    expect(g.state.everLocked).toBe(false);
    g.updateFromTracker(out(120, 1000, 0.1)); // too weak
    expect(g.state.everLocked).toBe(false);
    g.updateFromTracker(out(120, 1000, 0.8));
    expect(g.state.everLocked).toBe(true);
  });

  it('re-adopts after unlockBpmDetection()', () => {
    const g = locked(120);
    g.unlockBpmDetection();
    expect(g.state.everLocked).toBe(false);
    expect(g.state.bpm).toBeNull();
    g.updateFromTracker(out(150, 400));
    expect(g.state.bpm).toBeCloseTo(150, 6);
    expect(g.state.everLocked).toBe(true);
  });

  it('everLocked survives a tracker re-lock (searching again) and a confidence dip, cleared by clearManual', () => {
    const g = locked(120);
    g.updateFromTracker(out(120, 1010, 0.8, 'locked'));
    g.updateFromTracker(out(124, 1500, 0.8, 'searching')); // tracker re-acquiring a changed tempo
    expect(g.state.tempoLock).toBe('searching');
    expect(g.state.everLocked).toBe(true);
    g.updateFromTracker(out(124, 1500, 0.05)); // a dip right after
    expect(g.state.everLocked).toBe(true);
    g.setManualBpm(130);
    g.clearManual();
    expect(g.state.everLocked).toBe(false);
    expect(g.state.tempoLock).toBe('searching');
    g.updateFromTracker(out(140, 500));
    expect(g.state.bpm).toBeCloseTo(140, 6);
    expect(g.state.everLocked).toBe(true);
  });
});

describe('BeatGrid user offset', () => {
  it('nudge in auto mode survives one tracker update and is reported separately', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000));
    const detector = g.state.anchor!;
    g.nudge(10);
    expect(g.state.userOffsetSamples).toBeCloseTo(480, 9);
    expect(g.state.anchor).toBeCloseTo(detector + 480, 9); // effective anchor = detector + offset
    g.updateFromTracker(out(120, 1000)); // the tracker repeats its answer
    expect(g.state.userOffsetSamples).toBeCloseTo(480, 9);
    expect(g.state.anchor).toBeCloseTo(detector + 480, 9);
    g.updateFromTracker(out(120, 1003)); // …and moves a little
    expect(g.state.anchor).toBeCloseTo(detector + 3 * ONSET_HOP + 480, 9);
  });

  it('grid math uses the effective anchor', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000));
    const a = g.state.anchor!;
    g.nudge(5);
    expect(g.sampleAtBeat(0)).toBeCloseTo(a + 240, 9);
    expect(g.beatIndexAt(a + 240)).toBeCloseTo(0, 9);
  });

  it('manual mode: a nudge moves the manual anchor, the offset stays 0', () => {
    const g = manualGrid(120, 1000);
    g.nudge(10);
    expect(g.state.userOffsetSamples).toBe(0);
    expect(g.state.anchor).toBe(1480);
  });

  it('going manual keeps the effective anchor; clearManual clears the offset', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000));
    g.nudge(10);
    const eff = g.state.anchor!;
    g.setManualBpm(121);
    expect(g.state.anchor).toBeCloseTo(eff, 9);
    g.clearManual();
    expect(g.state.userOffsetSamples).toBe(0);
  });
});

describe('BeatGrid sync-hold', () => {
  it('sync-hold freezes the detector layer: anchor + BPM stay, confidence is still tracked', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000));
    const anchor0 = g.state.anchor!;
    g.setSyncHold(true);
    g.updateFromTracker(out(150, 99999, 0.4, 'locked'));
    expect(g.state.bpm).toBeCloseTo(120, 6); // BPM frozen
    expect(g.state.anchor).toBe(anchor0); // anchor frozen (no relay snap)
    expect(g.state.tempoLock).toBe('searching'); // lock state frozen with it
    expect(g.state.confidence).toBeCloseTo(0.4, 5); // confidence still tracked
  });

  it('sync-hold freezes a searching grid too, and the refined grid applies after release', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120.4, 1000, 0.8, 'searching'));
    g.setSyncHold(true);
    g.updateFromTracker(out(120, 1000, 0.8, 'locked'));
    expect(g.state.bpm).toBeCloseTo(120.4, 6);
    g.setSyncHold(false);
    g.updateFromTracker(out(120, 1000, 0.8, 'locked'));
    expect(g.state.bpm).toBeCloseTo(120, 6);
    expect(g.state.tempoLock).toBe('locked');
  });

  it('a nudge still applies while held (the user layer is not the detector layer)', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000));
    g.setSyncHold(true);
    const a = g.state.anchor!;
    g.nudge(10);
    expect(g.state.anchor).toBeCloseTo(a + 480, 9);
  });

  it('freezes phrase/downbeat while sync-held (bar reference must not jump)', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000));
    g.setPhrase(1, 16);
    expect(g.state.downbeatOffset).toBe(1);
    g.setSyncHold(true);
    g.setPhrase(3, 32); // would shift the "1" by 2 beats — must be ignored while held
    expect(g.state.downbeatOffset).toBe(1);
    expect(g.state.phraseBars).toBe(16);
    g.setSyncHold(false);
    g.setPhrase(3, 32); // re-detection allowed again once unheld
    expect(g.state.downbeatOffset).toBe(3);
  });

  it('resumes following the tracker after setSyncHold(false)', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000));
    const anchor0 = g.state.anchor!;
    g.setSyncHold(true);
    g.updateFromTracker(out(120, 5000));
    expect(g.state.anchor).toBe(anchor0); // still frozen while held
    g.setSyncHold(false);
    g.updateFromTracker(out(120, 5000));
    expect(g.state.anchor).not.toBe(anchor0);
  });
});

describe('BeatGrid re-lock and tempo hint', () => {
  it('user offset survives updates, cleared on re-lock', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000));
    g.nudge(10);
    const nudge = g.state.userOffsetSamples;
    expect(nudge).toBeCloseTo(480, 6);

    g.updateFromTracker(out(120, 1010, 0.8, 'locked')); // an ordinary update: the nudge stays
    expect(g.state.userOffsetSamples).toBe(nudge);

    g.updateFromTracker(out(124, 5000, 0.8, 'searching', { relocked: true })); // new material: the nudge is gone
    expect(g.state.userOffsetSamples).toBe(0);
    expect(g.state.anchor).toBeCloseTo(5000 * ONSET_HOP + ONSET_HOP / 2 - ONSET_LATENCY_S * SR, 6);
    expect(g.state.bpm).toBeCloseTo(124, 6);
    expect(g.state.tempoLock).toBe('searching');
  });

  it('a re-lock keeps everLocked: a confidence dip right after it still coasts', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000, 0.8, 'locked'));
    g.updateFromTracker(out(124, 5000, 0.8, 'searching', { relocked: true }));
    expect(g.state.everLocked).toBe(true);
  });

  it('isSyncHeld follows setSyncHold', () => {
    const g = new BeatGrid(SR);
    expect(g.isSyncHeld).toBe(false);
    g.setSyncHold(true);
    expect(g.isSyncHeld).toBe(true);
  });

  it('held: a refined tempo raises the "refined" hint, a confirmed change raises "changed", the grid never moves', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120.4, 1000));
    const frozen = g.state;
    g.setSyncHold(true);
    expect(g.state.tempoHint).toBe('none');

    g.updateFromTracker(out(120, 1000, 0.8, 'locked')); // 0.33 % off the frozen grid: audible in a loop
    expect(g.state.tempoHint).toBe('refined');

    g.updateFromTracker(out(120, 1000, 0.8, 'locked', { changeSuspected: true }));
    expect(g.state.tempoHint).toBe('changed'); // a change outranks a refinement

    expect(g.state.bpm).toBe(frozen.bpm);
    expect(g.state.anchor).toBe(frozen.anchor);
    expect(g.state.tempoLock).toBe('searching');
  });

  it('held: a tempo that differs by less than the hint threshold raises no hint', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000));
    g.setSyncHold(true);
    g.updateFromTracker(out(120 * (1 + REFINED_HINT_REL / 2), 1000, 0.8, 'locked'));
    expect(g.state.tempoHint).toBe('none');
  });

  it('release clears the hint and applies the waiting grid at once (a quick re-SYNC syncs on it)', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120.4, 1000));
    g.setSyncHold(true);
    g.updateFromTracker(out(120, 1000, 0.8, 'locked'));
    expect(g.state.tempoHint).toBe('refined');
    expect(g.state.bpm).toBeCloseTo(120.4, 6);

    let changes = 0;
    g.onChange = () => changes++;
    g.setSyncHold(false);
    expect(g.state.tempoHint).toBe('none');
    expect(changes).toBeGreaterThanOrEqual(1); // listeners (the UI) hear it
    expect(g.state.bpm).toBeCloseTo(120, 6); // no estimate needed in between
    expect(g.state.tempoLock).toBe('locked');

    g.setSyncHold(true); // re-SYNC on the refined grid: nothing left to tell
    g.updateFromTracker(out(120, 1000, 0.8, 'locked'));
    expect(g.state.tempoHint).toBe('none');
  });

  it('held: a phase that moved by more than the hint threshold at the same tempo raises "refined"', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000, 0.8, 'locked'));
    g.setSyncHold(true);
    const ms = (m: number) => (m / 1000) * FPS; // ms → onset frames
    g.updateFromTracker(out(120, 1000 + ms(REFINED_HINT_PHASE_S * 1000 * 0.5), 0.8, 'locked'));
    expect(g.state.tempoHint).toBe('none'); // half the threshold: inaudible
    g.updateFromTracker(out(120, 1000 + ms(80), 0.8, 'locked')); // the tracker followed a seek: 80 ms later
    expect(g.state.tempoHint).toBe('refined');
    g.updateFromTracker(out(120, 1000 + (60 / 120) * FPS * 3, 0.8, 'locked')); // whole beats later: same phase
    expect(g.state.tempoHint).toBe('none');
  });

  it('a re-lock clears the bar "1" (it belonged to the old lattice)', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000, 0.8, 'locked'));
    g.setPhrase(2, 16);
    g.updateFromTracker(out(121, 1200, 0.8, 'locked')); // an ordinary update keeps it
    expect(g.state.downbeatOffset).toBe(2);
    g.updateFromTracker(out(128, 5000, 0.8, 'searching', { relocked: true }));
    expect(g.state.downbeatOffset).toBeNull();
    expect(g.state.phraseBars).toBeNull();
  });

  it('clearManual drops a waiting grid: releasing the hold afterwards does not bring the old tempo back', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120, 1000, 0.8, 'locked'));
    g.setSyncHold(true);
    g.updateFromTracker(out(121, 1000, 0.8, 'locked')); // waiting
    g.clearManual(); // AUTO pressed while synced
    g.setSyncHold(false);
    expect(g.state.bpm).toBeNull();
  });

  it('clearManual and a typed BPM clear any hint', () => {
    const g = new BeatGrid(SR);
    g.updateFromTracker(out(120.4, 1000));
    g.setSyncHold(true);
    g.updateFromTracker(out(120, 1000, 0.8, 'locked', { changeSuspected: true }));
    g.setManualBpm(121);
    expect(g.state.tempoHint).toBe('none');
    g.clearManual();
    expect(g.state.tempoHint).toBe('none');
  });
});
