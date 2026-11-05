import { describe, expect, it } from 'vitest';
import { BeatGrid } from '../../src/audio/beatgrid';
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
function out(bpm: number, anchorFrame: number, confidence = 0.8, lock: TempoLock = 'searching'): TrackerOutput {
  return { lock, periodFrames: (60 * FPS) / bpm, anchorFrame, relocked: false, periodStdErr: null, confidence };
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
