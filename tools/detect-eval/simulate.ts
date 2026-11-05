// Feeds PCM through the same pipeline the mixer runs: OnsetDetector (as the transport worklet does,
// 128-sample blocks, peak-bucket-aligned posts) → DetectionDriver → BeatGrid. Returns the grid over time.
import { BeatGrid } from '../../src/audio/beatgrid';
import { DetectionDriver } from '../../src/audio/detection-driver';
import { BandStore } from '../../src/audio/transport';
import { OnsetDetector, ONSET_HOP } from '../../src/dsp/onset-detect';

/** Mirror of the worklet constants (src/entrypoints/transport-worklet.ts) — keep in step. */
const BLOCK = 128;
const STATUS_INTERVAL = 2400;
const PEAKS_PER_POST = 8;

export interface GridSnapshot {
  /** Samples fed since capture start (the live edge `written`). */
  atSample: number;
  bpm: number | null;
  anchor: number | null;
  downbeatOffset: number | null;
  confidence: number;
}

export interface SimOptions {
  /** First sample of `pcm` to feed; the grid timeline starts at 0 here, as at capture start. */
  startSample: number;
  durationS: number;
}

export function simulate(pcm: Float32Array, sampleRate: number, opts: SimOptions): GridSnapshot[] {
  const end = Math.min(pcm.length, opts.startSample + Math.round(opts.durationS * sampleRate));
  const total = Math.max(0, end - opts.startSample);
  const grid = new BeatGrid(sampleRate);
  const bands = new BandStore(total + 4 * ONSET_HOP);
  const driver = new DetectionDriver(sampleRate, grid, bands);
  const onset = new OnsetDetector(sampleRate);

  const snaps: GridSnapshot[] = [];
  let written = 0;
  let status = 0; // latest status.written, like DeckTransport.status
  let seenStatus = false;
  let sinceStatus = 0;
  let bucketFill = 0;
  let pendingBuckets = 0;
  let firstBucket = -1;
  let framesSeen = 0;
  let pendingFirstOnset = -1;
  let pOnsets: number[] = [];
  let pLow: number[] = [];
  let pMid: number[] = [];
  let pHigh: number[] = [];

  const flush = (): void => {
    if (!pendingBuckets) return;
    const o = Float32Array.from(pOnsets);
    bands.set(pendingFirstOnset, Float32Array.from(pLow), Float32Array.from(pMid), Float32Array.from(pHigh));
    driver.onPeaks(pendingFirstOnset, o, seenStatus ? status : firstBucket * ONSET_HOP);
    pendingBuckets = 0;
    firstBucket = -1;
    pendingFirstOnset = -1;
    pOnsets = [];
    pLow = [];
    pMid = [];
    pHigh = [];
  };

  const block = new Float32Array(BLOCK);
  for (let pos = 0; pos + BLOCK <= total; pos += BLOCK) {
    for (let i = 0; i < BLOCK; i++) block[i] = pcm[opts.startSample + pos + i]!;
    // Worklet order: peak buckets (flush may fire mid-block) → onset frames → status.
    for (let i = 0; i < BLOCK; i++) {
      written++;
      if (++bucketFill === ONSET_HOP) {
        if (firstBucket < 0) firstBucket = Math.floor((written - 1) / ONSET_HOP);
        bucketFill = 0;
        if (++pendingBuckets >= PEAKS_PER_POST) flush();
      }
    }
    onset.process(block, BLOCK);
    const frames = onset.drainFrames();
    const b = onset.drainBands();
    if (frames.length) {
      if (pendingFirstOnset < 0) pendingFirstOnset = framesSeen;
      framesSeen += frames.length;
      for (const f of frames) pOnsets.push(f);
      for (let i = 0; i < b.low.length; i++) {
        pLow.push(b.low[i]!);
        pMid.push(b.mid[i]!);
        pHigh.push(b.high[i]!);
      }
    }
    sinceStatus += BLOCK;
    if (sinceStatus >= STATUS_INTERVAL) {
      sinceStatus = 0;
      status = written;
      seenStatus = true;
      driver.onStatus(written);
      const g = grid.state;
      snaps.push({ atSample: written, bpm: g.bpm, anchor: g.anchor, downbeatOffset: g.downbeatOffset, confidence: g.confidence });
    }
  }
  return snaps;
}
