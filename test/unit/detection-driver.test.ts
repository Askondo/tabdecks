// Refactor parity: DetectionDriver must make exactly the grid calls the pre-extraction DeckTransport
// handler made (cadence, gates, call order). `LegacyHandler` is that handler, copied from
// src/audio/transport.ts as of commit 4c96573; do not "improve" it — change the driver deliberately and
// update both together.
import { describe, expect, it } from 'vitest';
import { BeatGrid } from '../../src/audio/beatgrid';
import { DetectionDriver } from '../../src/audio/detection-driver';
import { BandStore } from '../../src/audio/transport';
import { OnsetDetector, ONSET_HOP } from '../../src/dsp/onset-detect';
import { detectPhrase } from '../../src/dsp/phrase';
import { TempoInducer, type TempoEstimate } from '../../src/dsp/tempo-induction';

const SR = 48000;

class LegacyHandler {
  private readonly inducer = new TempoInducer(SR / ONSET_HOP);
  private statusCount = 0;
  private reacquire = false;
  /** Estimates made on the fast re-lock path (peaks bursts after a gap). */
  relockEstimates = 0;
  constructor(private grid: BeatGrid, private bands: BandStore, private onEstimate: (e: TempoEstimate) => void) {}

  status(written: number): void {
    if (++this.statusCount % 20 === 0) {
      const est = this.inducer.estimate();
      if (est) {
        this.grid.updateFromDetection(est, written);
        this.onEstimate(est);
      }
    }
    if (this.statusCount % 40 === 0) this.updatePhrase(written);
  }

  peaks(firstFrame: number, onsets: Float32Array, written: number): void {
    if (!onsets.length) return;
    this.inducer.addFrames(onsets, firstFrame);
    if (this.inducer.consumeGapEnded()) this.reacquire = true;
    if (this.reacquire) {
      const est = this.inducer.estimate();
      if (est) {
        this.relockEstimates++;
        this.onEstimate(est);
        if (est.confidence >= 0.25) {
          this.grid.updateFromDetection(est, written);
          this.reacquire = false;
        }
      }
    }
  }

  private updatePhrase(written: number): void {
    const g = this.grid.state;
    if (g.bpm === null || g.anchor === null) return;
    const beatSamples = (60 / g.bpm) * SR;
    const lastBeat = this.grid.beatIndexAt(written);
    if (lastBeat === null) return;
    const last = Math.floor(lastBeat);
    const first = Math.max(0, last - 256);
    const energies: number[] = [];
    for (let b = first; b <= last; b++) {
      const pos = this.grid.sampleAtBeat(b);
      if (pos === null) continue;
      energies.push(this.bands.between(pos, pos + beatSamples).low);
    }
    if (energies.length < 16) return;
    const r = detectPhrase(energies);
    if (r && r.confidence > 0.1) this.grid.setPhrase(r.downbeatOffset, r.phraseBars);
  }
}

/** 125 BPM phrased kick track with a 4 s break (silence) in the middle, to exercise the gap/re-lock path. */
function track(): Float32Array {
  const pcm = new Float32Array(70 * SR);
  const period = (60 / 125) * SR;
  for (let k = 0; ; k++) {
    const pos = Math.round(0.5 * SR + k * period);
    if (pos >= pcm.length) break;
    if (pos > 30 * SR && pos < 34 * SR) continue;
    const gain = (k % 4 === 0 ? 1 : 0.6) * (Math.floor(k / 4) % 16 >= 8 ? 0.5 : 1);
    for (let i = 0; i < 0.12 * SR && pos + i < pcm.length; i++) {
      pcm[pos + i]! += gain * Math.exp(-i / (0.03 * SR)) * Math.sin((2 * Math.PI * 55 * i) / SR);
    }
  }
  return pcm;
}

describe('DetectionDriver parity with the pre-extraction handler', () => {
  it('makes the same estimates and grid states, event by event', () => {
    const pcm = track();
    const gridA = new BeatGrid(SR);
    const gridB = new BeatGrid(SR);
    const bandsA = new BandStore(80 * SR);
    const bandsB = new BandStore(80 * SR);
    const estA: string[] = [];
    const estB: string[] = [];
    const legacy = new LegacyHandler(gridA, bandsA, (e) => estA.push(`${e.bpm}|${e.anchorFrame}|${e.confidence}`));
    const driver = new DetectionDriver(SR, gridB, bandsB, (e) => estB.push(`${e.bpm}|${e.anchorFrame}|${e.confidence}`));

    const onset = new OnsetDetector(SR);
    let written = 0;
    let sinceStatus = 0;
    let first = -1;
    let seen = 0;
    let on: number[] = [];
    let lo: number[] = [];
    let mi: number[] = [];
    let hi: number[] = [];
    let statusSeen = false;
    let lastStatus = 0;
    const gridStates: string[] = [];
    const stateOf = (g: BeatGrid): string => JSON.stringify(g.state);

    for (let pos = 0; pos + 128 <= pcm.length; pos += 128) {
      onset.process(pcm.subarray(pos, pos + 128), 128);
      written += 128;
      const frames = onset.drainFrames();
      const b = onset.drainBands();
      if (frames.length) {
        if (first < 0) first = seen;
        seen += frames.length;
        on.push(...frames);
        lo.push(...b.low);
        mi.push(...b.mid);
        hi.push(...b.high);
      }
      if (on.length >= 8) {
        const o = Float32Array.from(on);
        const fallback = statusSeen ? lastStatus : first * ONSET_HOP;
        for (const bs of [bandsA, bandsB]) bs.set(first, Float32Array.from(lo), Float32Array.from(mi), Float32Array.from(hi));
        legacy.peaks(first, o, fallback);
        driver.onPeaks(first, o, fallback);
        gridStates.push(stateOf(gridA), stateOf(gridB));
        first = -1;
        on = [];
        lo = [];
        mi = [];
        hi = [];
      }
      sinceStatus += 128;
      if (sinceStatus >= 2400) {
        sinceStatus = 0;
        statusSeen = true;
        lastStatus = written;
        legacy.status(written);
        driver.onStatus(written);
        gridStates.push(stateOf(gridA), stateOf(gridB));
      }
    }

    expect(estB).toEqual(estA);
    expect(estA.length).toBeGreaterThan(40); // the sequence really exercised estimation
    expect(legacy.relockEstimates).toBeGreaterThan(0); // …including the fast re-lock path after the break
    for (let i = 0; i < gridStates.length; i += 2) expect(gridStates[i + 1]).toBe(gridStates[i]);
    expect(gridB.state.bpm).toBe(125);
    expect(gridB.state.downbeatOffset).not.toBeNull(); // phrase path ran, not just tempo
  });
});
