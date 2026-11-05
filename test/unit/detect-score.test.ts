// The detection harness (tools/detect-eval) on a synthetic click track with a known BPM and "1".
// Proves the scoring + simulation plumbing; real-track numbers come from `npm run detect:eval`.
import { describe, expect, it } from 'vitest';
import { simulate, simulateRun } from '../../tools/detect-eval/simulate';
import { diff, markerSuspects, score, summarize, type Report, type ReportRow } from '../../tools/detect-eval/score';

const SR = 48000;
const SR48 = SR;

/** 4/4 kick track: a kick on every beat (`accent` × on beats 2–4), off-beat hats, first "1" at `firstOneS`.
 *  `phrased`: bars 8–15 of every 16-bar phrase are half as loud (live detection only reports a "1" when it
 *  also finds phrase structure — see detectPhrase confidence gate in DetectionDriver.updatePhrase). */
function clickTrack(bpm: number, seconds: number, firstOneS: number, accent = 1, phrased = true, SR = SR48): Float32Array {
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
  // Integer BPM here so the "1" and phase tests stay simple; fractional tempos are covered further down.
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
    expect(Math.abs(sc.bpmErr!)).toBeLessThan(0.01); // exact tempo, no longer an integer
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
    expect(Math.abs(sc.bpmErr!)).toBeLessThan(0.02);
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

  it('scores what the UI shows: a missing "1" counts as beat 0 of the grid', () => {
    const sc = score(snaps, truth, SR, 0);
    expect(sc.displayedOneShare).toBeGreaterThanOrEqual(sc.oneCorrectShare!);
    const blind = snaps.map((s) => ({ ...s, downbeatOffset: null }));
    const b = score(blind, truth, SR, 0);
    expect(b.oneCorrectShare).toBe(0);
    expect(b.oneMissingShare).toBe(1);
    expect(b.displayedOneShare).not.toBeNull(); // still scored: the UI shows *some* "1"
  });

  it('measures loop drift from integer-rounded BPM, and grid jumps', () => {
    const rounded = snaps.map((s) => (s.bpm === null ? s : { ...s, bpm: s.bpm + 0.4 }));
    const sc = score(rounded, truth, SR, 0);
    // 16 beats at 125.4 vs 125 BPM ≈ 16·(0.47847 − 0.48) s ≈ −24.5 ms (loop too short)
    expect(sc.loopDrift4Ms!).toBeCloseTo(-24.5, 0);
    expect(sc.loopDrift8Ms!).toBeCloseTo(2 * sc.loopDrift4Ms!, 5);
    const steady = score(snaps, truth, SR, 0);
    expect(Math.abs(steady.loopDrift4Ms!)).toBeLessThan(1); // the tempo criterion of the detection plan
    const jumpy = snaps.map((s, i) => (s.anchor === null ? s : { ...s, anchor: s.anchor + (i % 40 < 20 ? 0 : 0.05 * SR) }));
    expect(score(jumpy, truth, SR, 0).gridJumps).toBeGreaterThan(steady.gridJumps);
  });

  it('a lasting lock has a lock time; a grid that is wrong at the end has none', () => {
    const sc = score(snaps, truth, SR, 0);
    expect(sc.lockS).not.toBeNull();
    expect(sc.lockS!).toBeLessThan(90);
    const period = (60 / bpm) * SR;
    const brokenEnd = snaps.map((s, i) => (i < snaps.length - 10 || s.anchor === null ? s : { ...s, anchor: s.anchor + period / 2 }));
    expect(score(brokenEnd, truth, SR, 0).lockS).toBeNull();
  });

  // Equal kicks on every beat, but with 8-bar loud/quiet halves: real techno has phrase structure and
  // no accented "1" — exactly where QA saw the wrong "1".
  const flatSnaps = simulate(clickTrack(bpm, 100, 0.5, 1, true), SR, { startSample: 0, durationS: 90 });

  it('equal kicks: the pipeline locks on the beat (precondition for the target below)', () => {
    const sc = score(flatSnaps, truth, SR, 0);
    expect(Math.abs(sc.bpmErr!)).toBeLessThan(0.01);
    expect(sc.hit70!).toBeGreaterThan(0.9);
  });

  // TARGET for the "better detection" plan, failing today (baseline 2026-11-05: wrong "1" in ~52 % of
  // snapshots at confidence 1.0). When detection is fixed this starts passing and vitest reports the
  // `it.fails` as an error: then turn it into a plain `it`.
  it.fails('equal kicks: no confident wrong "1"', () => {
    const sc = score(flatSnaps, truth, SR, 0);
    const wrongShare = sc.wrongBeat.reduce((a, b) => a + b, 0) / flatSnaps.length;
    expect(wrongShare > 0.1 && (sc.confWhenWrong ?? 0) > 0.5).toBe(false);
  });
});

describe('exact tempo end to end', () => {
  // A tempo no integer BPM can express. The tracker finds it by repetition and reports tempo lock; a 4-bar
  // loop cut from the final grid then drifts well under 1 ms.
  const bpm = 127.53;
  const pcm = clickTrack(bpm, 100, 0.5, 0.6);
  const run = simulateRun(pcm, SR, { startSample: 0, durationS: 90 });
  const sc = score(run.snaps, { bpm, downbeatMs: 500 }, SR, 0);

  it('finds the fractional BPM; 4-bar loop drift < 1 ms', () => {
    expect(Math.abs(sc.bpmErr!)).toBeLessThan(0.05);
    expect(Math.abs(sc.loopDrift4Ms!)).toBeLessThan(1);
    expect(Math.abs(sc.loopDrift4At32Ms!)).toBeLessThan(1); // already at the plan's measurement point
  });

  it('reports a tempo lock that holds to the end, and the detection cost', () => {
    expect(sc.tempoLockS).not.toBeNull();
    expect(sc.tempoLockS!).toBeLessThan(60);
    expect(run.snaps[0]!.tempoLock).toBe('searching');
    expect(run.detectMs).toBeGreaterThan(0);
    expect(run.audioS).toBeCloseTo(90, 5);
  });

  it('summarizes loop drift p90 / worst, tempo lock and cost', () => {
    const row = (drift: number | null, lock: number | null, cost?: number): ReportRow => ({
      file: 'x.mp3', offset: 0, startS: 0, detectMsPerMin: cost,
      score: { ...score([], { bpm: 120, downbeatMs: 0 }, SR, 0), firstLockS: 1, bpmErr: 0, loopDrift4At32Ms: drift, tempoLockS: lock },
    });
    const rows = [0.1, -0.2, 0.3, -0.4, 0.5, 0.6, -0.7, 0.8, -0.9, 5].map((d, i) => row(d, 10 + i, 100 + i));
    const sum = summarize([...rows, row(null, null)]);
    expect(sum.loopDrift4WorstMs).toBeNull(); // the track with no grid at 32 bars counts as infinite
    expect(sum.driftUnder1Ms).toBe(9);
    expect(summarize(rows).loopDrift4WorstMs).toBe(5);
    // A wrong tempo class (3:2 pick) fails the headline but not the within-class view.
    const wrong = { ...row(3000, 10), score: { ...row(3000, 10).score!, bpmErr: 40 } };
    const withWrong = summarize([...rows, wrong]);
    expect(withWrong.loopDrift4WorstMs).toBe(3000);
    expect(withWrong.inClassDrift4P90Ms).toBe(5);
    expect(withWrong.inClassDriftUnder1Ms).toBe(9);
    expect(summarize(rows).loopDrift4P90Ms).toBe(5); // 10 values: the 90th percentile index is the last
    expect(sum.tempoLocked).toBe(10);
    expect(sum.meanTempoLockS).toBeCloseTo(14.5, 9);
    expect(sum.detectMsPerMin).toBeCloseTo(104.5, 9);
    expect(summarize([row(0.1, null)]).detectMsPerMin).toBeNull();
  });
});

describe('beat anchor timing', () => {
  // The grid beat must sit on the kick attack, not where the onset frame registers it. Averaged over
  // kick positions across one 512-sample onset frame so frame quantization (±5 ms) cancels and only a
  // systematic latency remains. Before the fix the detector was ~+4.8 ms late (anchor = frame centre).
  // 48 kHz only: the mixer's AudioContext is pinned to 48 kHz (docs/api/webaudio_notes.md). At 44.1 kHz half the
  // phases lock to an integer-rounded wrong BPM (125 → 126), a tempo error better detection A removes.
  it.each([48000])('places beats on the kick attack within ±1.5 ms on average across frame phases at %i Hz', (sr) => {
    const bpm = 125;
    const errs: number[] = [];
    for (let j = 0; j < 8; j++) {
      const firstOneS = 0.5 + (j * 64) / sr; // 8 phases, 64 samples apart = one onset frame
      const pcm = clickTrack(bpm, 30, firstOneS, 1, false, sr);
      const sc = score(simulate(pcm, sr, { startSample: 0, durationS: 30 }), { bpm, downbeatMs: firstOneS * 1000 }, sr, 0);
      errs.push(sc.phaseMedMs!);
    }
    const mean = errs.reduce((a, b) => a + b, 0) / errs.length;
    expect(Math.abs(mean)).toBeLessThan(1.5);
  });
});

describe('detect-eval reports', () => {
  const s = (displayed: number, phaseMedMs: number, spread: number) =>
    ({ ...score([], { bpm: 120, downbeatMs: 0 }, SR, 0), firstLockS: 1, bpmErr: 0, displayedOneShare: displayed, oneCorrectShare: displayed,
       oneMissingShare: 0, phaseMedMs, phaseSpreadMs: spread, hit20: 1, hit70: 1, lockS: 5 });
  const rows: ReportRow[] = [
    { file: 'a.mp3', offset: 0.3, startS: 10, score: s(0.5, -30, 5) },
    { file: 'b.mp3', offset: 0.3, startS: 10, score: s(1, -32, 5) },
    { file: 'c.mp3', offset: 0.3, startS: 10, score: s(0, 40, 4) }, // steady and 70 ms off the bias
    { file: 'd.mp3', offset: 0.3, startS: 0, score: null, skipped: 'file missing' },
  ];
  const report = (r: ReportRow[]): Report => ({
    createdAt: 'x', commit: 'y', settings: { sampleRate: SR, seconds: 90, offsets: [0.3], tolMs: 70, decoderOffsetMs: 0 },
    rows: r, summary: { '0.3': summarize(r) },
  });

  it('summarizes scored tracks only and takes the median phase as the bias', () => {
    const sum = summarize(rows);
    expect(sum.tracks).toBe(3);
    expect(sum.displayedOne).toBeCloseTo(0.5, 9);
    // A never-locked track counts as 0 in the headline share (it must not raise the mean).
    const never = { ...score([], { bpm: 120, downbeatMs: 0 }, SR, 0) };
    expect(summarize([...rows, { file: 'e.mp3', offset: 0.3, startS: 0, score: never }]).displayedOne).toBeCloseTo(1.5 / 4, 9);
    expect(sum.phaseBiasMs).toBe(-30);
  });

  it('lists a steady far-off track as marker suspect', () => {
    expect(markerSuspects(rows, -30)).toEqual(['c.mp3 @ 0.3']);
  });

  it('diffs two reports: zero for identical runs, the change otherwise', () => {
    const a = report(rows);
    const same = diff(a, report(rows));
    expect(Object.values(same.summary['0.3']!).every((v) => v === 0)).toBe(true);
    expect(same.tracks).toEqual([]);
    const better = rows.map((r) => (r.file === 'a.mp3' ? { ...r, score: s(0.9, -30, 5) } : r));
    const d = diff(a, report(better));
    expect(d.summary['0.3']!.displayedOne!).toBeCloseTo(0.4 / 3, 9);
    expect(d.tracks).toEqual([{ key: 'a.mp3 @ 0.3', displayedOne: expect.closeTo(0.4, 9) }]);
  });
});
