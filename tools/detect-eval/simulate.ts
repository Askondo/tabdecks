// Feeds PCM through the same pipeline the mixer runs: OnsetDetector (as the transport worklet does,
// 128-sample blocks, peak-bucket-aligned posts) → DetectionDriver → BeatGrid. Returns the grid over time.
//
// The worklet side is `workletMessages`: the stream of `peaks` / `status` port messages for a PCM. The
// harness applies them the way DeckTransport's port handler does, and test/unit/detection-driver.test.ts
// feeds the very same stream to a real DeckTransport to prove the two produce identical grids.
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
  /** Auto tempo state at this moment: 'locked' once the exact tempo is found. */
  tempoLock: 'searching' | 'locked';
}

export interface SimOptions {
  /** First sample of `pcm` to feed; the grid timeline starts at 0 here, as at capture start. */
  startSample: number;
  durationS: number;
}

export interface WorkletPeaksMessage {
  type: 'peaks';
  firstBucket: number;
  values: Float32Array;
  onsetsFirstFrame: number;
  onsets: Float32Array;
  bandLow: Float32Array;
  bandMid: Float32Array;
  bandHigh: Float32Array;
}

export interface WorkletStatusMessage {
  type: 'status';
  status: { written: number };
  ctxTime: number;
}

export type WorkletMessage = WorkletPeaksMessage | WorkletStatusMessage;

/** The port messages the transport worklet would post while capturing `pcm` from `opts.startSample`. */
export function* workletMessages(pcm: Float32Array, sampleRate: number, opts: SimOptions): Generator<WorkletMessage> {
  const end = Math.min(pcm.length, opts.startSample + Math.round(opts.durationS * sampleRate));
  const total = Math.max(0, end - opts.startSample);
  const onset = new OnsetDetector(sampleRate);

  let written = 0;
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

  const flush = (): WorkletPeaksMessage | null => {
    if (!pendingBuckets) return null;
    const msg: WorkletPeaksMessage = {
      type: 'peaks',
      firstBucket,
      values: new Float32Array(pendingBuckets),
      onsetsFirstFrame: pendingFirstOnset,
      onsets: Float32Array.from(pOnsets),
      bandLow: Float32Array.from(pLow),
      bandMid: Float32Array.from(pMid),
      bandHigh: Float32Array.from(pHigh),
    };
    pendingBuckets = 0;
    firstBucket = -1;
    pendingFirstOnset = -1;
    pOnsets = [];
    pLow = [];
    pMid = [];
    pHigh = [];
    return msg;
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
        if (++pendingBuckets >= PEAKS_PER_POST) {
          const m = flush();
          if (m) yield m;
        }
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
      yield { type: 'status', status: { written }, ctxTime: written / sampleRate };
    }
  }
}

export interface SimResult {
  snaps: GridSnapshot[];
  /** Wall-clock ms spent inside the detection driver (onPeaks + onStatus), and the audio it covered. */
  detectMs: number;
  audioS: number;
}

export function simulateRun(pcm: Float32Array, sampleRate: number, opts: SimOptions): SimResult {
  const end = Math.min(pcm.length, opts.startSample + Math.round(opts.durationS * sampleRate));
  const total = Math.max(0, end - opts.startSample);
  const grid = new BeatGrid(sampleRate);
  const bands = new BandStore(total + 4 * ONSET_HOP);
  const driver = new DetectionDriver(sampleRate, grid, bands);

  const snaps: GridSnapshot[] = [];
  let status = 0; // latest status.written, like DeckTransport.status
  let seenStatus = false;
  let detectMs = 0;
  for (const m of workletMessages(pcm, sampleRate, opts)) {
    if (m.type === 'peaks') {
      bands.set(m.onsetsFirstFrame, m.bandLow, m.bandMid, m.bandHigh);
      const t = performance.now();
      driver.onPeaks(m.onsetsFirstFrame, m.onsets, seenStatus ? status : m.firstBucket * ONSET_HOP);
      detectMs += performance.now() - t;
    } else {
      status = m.status.written;
      seenStatus = true;
      const t = performance.now();
      driver.onStatus(status);
      detectMs += performance.now() - t;
      const g = grid.state;
      snaps.push({
        atSample: status,
        bpm: g.bpm,
        anchor: g.anchor,
        downbeatOffset: g.downbeatOffset,
        confidence: g.confidence,
        tempoLock: g.tempoLock,
      });
    }
  }
  return { snaps, detectMs, audioS: total / sampleRate };
}

export function simulate(pcm: Float32Array, sampleRate: number, opts: SimOptions): GridSnapshot[] {
  return simulateRun(pcm, sampleRate, opts).snaps;
}
