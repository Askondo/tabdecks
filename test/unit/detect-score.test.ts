// The detection harness (tools/detect-eval) on a synthetic click track with a known BPM and "1".
// Proves the scoring + simulation plumbing; real-track numbers come from `npm run detect:eval`.
import { describe, expect, it } from 'vitest';
import { simulate } from '../../tools/detect-eval/simulate';
import { score } from '../../tools/detect-eval/score';

const SR = 48000;

/** 4/4 kick track: a kick on every beat (`accent` × on beats 2–4), off-beat hats, first "1" at `firstOneS`.
 *  `phrased`: bars 8–15 of every 16-bar phrase are half as loud (live detection only reports a "1" when it
 *  also finds phrase structure — see detectPhrase confidence gate in DetectionDriver.updatePhrase). */
function clickTrack(bpm: number, seconds: number, firstOneS: number, accent = 1, phrased = true): Float32Array {
  const pcm = new Float32Array(Math.round(seconds * SR));
  const period = (60 / bpm) * SR;
  let seed = 1;
  const rnd = (): number => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  for (let k = 0; ; k++) {
    const pos = Math.round(firstOneS * SR + k * period);
    if (pos >= pcm.length) break;
    const phraseGain = phrased && Math.floor(k / 4) % 16 >= 8 ? 0.5 : 1;
    const amp = (k % 4 === 0 ? 1 : accent) * phraseGain;
    for (let i = 0; i < 0.12 * SR && pos + i < pcm.length; i++) {
      pcm[pos + i]! += amp * Math.exp(-i / (0.03 * SR)) * Math.sin((2 * Math.PI * 55 * i) / SR);
    }
    const hat = Math.round(pos + period / 2);
    for (let i = 0; i < 0.01 * SR && hat + i < pcm.length; i++) pcm[hat + i]! += 0.15 * rnd() * (1 - i / (0.01 * SR));
  }
  return pcm;
}

describe('detect-eval on a synthetic click track', () => {
  // Integer BPM on purpose: the grid rounds BPM on lock, and a fractional tempo drifts off the beat grid
  // quickly enough that no "1" is found at all (a baseline finding of this harness, fixed by the detection plan).
  const bpm = 125;
  const pcm = clickTrack(bpm, 100, 0.5, 0.6);
  const snaps = simulate(pcm, SR, { startSample: 0, durationS: 90 });
  const truth = { bpm, downbeatMs: 500 };

  it('locks, with a snapshot per status tick', () => {
    expect(snaps.length).toBeGreaterThan(1500);
    expect(snaps.some((s) => s.bpm !== null)).toBe(true);
  });

  it('finds the BPM, the beat phase and a correct, steady "1"', () => {
    const sc = score(snaps, truth, SR, 0);
    expect(sc.bpmErr).toBe(0);
    expect(sc.octave).toBe(false);
    expect(Math.abs(sc.phaseMedMs!)).toBeLessThan(20);
    expect(sc.oneCorrectShare).toBeGreaterThan(0.4);
    expect(sc.oneMissingShare! + sc.oneCorrectShare!).toBeCloseTo(1, 5); // whenever a "1" is reported it is right
    expect(sc.oneChanges).toBe(0);
  });

  it('scores a grid shifted by one beat as a wrong "1" on beat 2', () => {
    const period = (60 / bpm) * SR;
    const shifted = snaps.map((s) => (s.anchor === null ? s : { ...s, anchor: s.anchor + period }));
    const good = score(snaps, truth, SR, 0);
    const bad = score(shifted, truth, SR, 0);
    expect(good.oneCorrectShare).toBeGreaterThan(0.4);
    expect(bad.oneCorrectShare).toBe(0);
    expect(bad.wrongBeat[0]).toBeGreaterThan(0); // the "1" sits on beat 2 of the true bar
  });

  it('maps a mid-track capture start into the truth frame', () => {
    const start = Math.round(20.3 * SR);
    const s2 = simulate(pcm, SR, { startSample: start, durationS: 60 });
    const sc = score(s2, truth, SR, start);
    expect(sc.bpmErr).toBe(0);
    expect(Math.abs(sc.phaseMedMs!)).toBeLessThan(20);
    expect(sc.oneCorrectShare).toBeGreaterThan(0.3);
    // Once settled (last 10 s), the "1" maps onto the truth bar start with a non-zero capture start.
    // (Earlier, the live detector briefly picks beat 3 after a mid-phrase start — QA's "shifting 1".)
    expect(score(s2.slice(-200), truth, SR, start).oneCorrectShare).toBe(1);
  });

  it('flags a double-time grid as an octave error', () => {
    const doubled = snaps.map((s) => (s.bpm === null ? s : { ...s, bpm: s.bpm * 2 }));
    expect(score(doubled, truth, SR, 0).octave).toBe(true);
  });

  it('reports "never locked" for silence', () => {
    const sc = score(simulate(new Float32Array(SR * 10), SR, { startSample: 0, durationS: 10 }), truth, SR, 0);
    expect(sc.firstLockS).toBeNull();
    expect(sc.oneCorrectShare).toBeNull();
  });
});
