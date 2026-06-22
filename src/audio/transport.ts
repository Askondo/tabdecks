// Main-thread control surface for the transport worklet.
import { BeatGrid } from './beatgrid';
import { ONSET_HOP } from '@/dsp/onset-detect';
import { detectPhrase } from '@/dsp/phrase';
import { TempoInducer, type TempoEstimate } from '@/dsp/tempo-induction';
import type { ScheduleDomain, ScheduledAction, TransportStatus } from '@/dsp/transport-dsp';

export const TRANSPORT_WORKLET_URL = '/transport-worklet.js';
export const TRANSPORT_PROCESSOR = 'tabdecks-transport';
// 10 min rolling history — long enough to capture a full song for the overview
// waveform and track region. ~230 MB per deck (stereo @ 48 kHz). Live mode is a
// passthrough and does not read this ring, so its size never affects latency.
export const HISTORY_SECONDS = 600;
export const PEAK_BUCKET = 512;

/** Stutter slice lengths (ms) ≈ 1/2 … 1/32 note at 120 BPM. */
export const STUTTER_SLICES_MS = [500, 250, 125, 62, 31] as const;

/**
 * Rolling store of waveform peaks (one per PEAK_BUCKET samples), addressed by
 * absolute bucket index — mirrors the worklet's ring-buffer addressing.
 */
export class PeakStore {
  private readonly buckets: Float32Array;
  private maxBucket = -1;

  constructor(historySamples: number) {
    this.buckets = new Float32Array(Math.ceil(historySamples / PEAK_BUCKET) + 16);
  }

  set(firstBucket: number, values: Float32Array): void {
    for (let i = 0; i < values.length; i++) {
      this.buckets[(firstBucket + i) % this.buckets.length] = values[i]!;
    }
    this.maxBucket = Math.max(this.maxBucket, firstBucket + values.length - 1);
  }

  /** Max peak over an absolute sample range (0 outside retained history). */
  peakBetween(fromAbs: number, toAbs: number): number {
    const fromBucket = Math.max(0, Math.floor(fromAbs / PEAK_BUCKET));
    const toBucket = Math.min(this.maxBucket, Math.floor(toAbs / PEAK_BUCKET));
    const minKept = this.maxBucket - this.buckets.length + 1;
    let peak = 0;
    for (let b = Math.max(fromBucket, minKept); b <= toBucket; b++) {
      const v = this.buckets[b % this.buckets.length]!;
      if (v > peak) peak = v;
    }
    return peak;
  }
}

export interface BandLevels {
  low: number;
  mid: number;
  high: number;
}

/**
 * Per-bucket band RMS (low/mid/high), absolute-bucket addressed like PeakStore.
 * Drives the color heat-map waveform. Frame/bucket indices coincide (both count
 * 512-sample units from 0), so this is addressed the same way as the peaks.
 */
export class BandStore {
  private readonly low: Float32Array;
  private readonly mid: Float32Array;
  private readonly high: Float32Array;
  private maxBucket = -1;

  constructor(historySamples: number) {
    const len = Math.ceil(historySamples / PEAK_BUCKET) + 16;
    this.low = new Float32Array(len);
    this.mid = new Float32Array(len);
    this.high = new Float32Array(len);
  }

  set(firstBucket: number, low: Float32Array, mid: Float32Array, high: Float32Array): void {
    if (firstBucket < 0) return;
    const len = this.low.length;
    for (let i = 0; i < low.length; i++) {
      const idx = (firstBucket + i) % len;
      this.low[idx] = low[i]!;
      this.mid[idx] = mid[i]!;
      this.high[idx] = high[i]!;
    }
    this.maxBucket = Math.max(this.maxBucket, firstBucket + low.length - 1);
  }

  /** Mean band levels over an absolute sample range (zeros outside history). */
  between(fromAbs: number, toAbs: number): BandLevels {
    const len = this.low.length;
    const fromBucket = Math.max(0, Math.floor(fromAbs / PEAK_BUCKET));
    const toBucket = Math.min(this.maxBucket, Math.floor(toAbs / PEAK_BUCKET));
    const minKept = this.maxBucket - len + 1;
    let l = 0;
    let m = 0;
    let h = 0;
    let count = 0;
    for (let b = Math.max(fromBucket, minKept); b <= toBucket; b++) {
      const idx = b % len;
      l += this.low[idx]!;
      m += this.mid[idx]!;
      h += this.high[idx]!;
      count++;
    }
    if (count === 0) return { low: 0, mid: 0, high: 0 };
    return { low: l / count, mid: m / count, high: h / count };
  }
}

/** Run tempo estimation roughly once per second (every Nth status message). */
const ESTIMATE_EVERY_N_STATUS = 20;

/** One raw tempo-detection sample, for the SyncScope detection trace. Surfaces
 *  the inducer's estimate *before* the grid's lock/freeze policy applies, so we
 *  can see when detection disagrees with the frozen grid or wavers (octave). */
export interface GridDiag {
  /** Inducer's just-computed tempo (pre-lock). */
  rawBpm: number;
  /** The grid BPM currently in force (frozen after first lock), or null. */
  gridBpm: number | null;
  confidence: number;
  /** Runner-up tempo + its score (octave/close-call visibility). */
  altBpm: number;
  altScore: number;
  /** Onset-frame index of the detected beat. */
  anchorFrame: number;
  /** Detected beat-of-bar carrying the downbeat (0..3), or null — the bar-align
   *  reference; if the two decks disagree, bars won't line up automatically. */
  downbeatOffset: number | null;
}

export class DeckTransport {
  readonly node: AudioWorkletNode;
  readonly peaks: PeakStore;
  readonly bands: BandStore;
  readonly grid: BeatGrid;
  /** Latest status snapshot from the worklet (~20 Hz). */
  status: TransportStatus | null = null;

  onStatus: ((status: TransportStatus) => void) | null = null;
  /** Worklet latched to passthrough after an internal error. */
  onError: ((message: string) => void) | null = null;
  /** Fires whenever the tempo inducer produces an estimate (raw, pre-grid). */
  onEstimate: ((diag: GridDiag) => void) | null = null;

  private readonly inducer: TempoInducer;
  private statusCount = 0;
  private statusCtxTime = 0;
  /** After a rhythmical gap, estimate every peaks message until re-locked. */
  private reacquire = false;
  private readonly sampleRate: number;


  constructor(ctx: AudioContext) {
    this.sampleRate = ctx.sampleRate;
    this.peaks = new PeakStore(HISTORY_SECONDS * ctx.sampleRate);
    this.bands = new BandStore(HISTORY_SECONDS * ctx.sampleRate);
    this.grid = new BeatGrid(ctx.sampleRate);
    this.inducer = new TempoInducer(ctx.sampleRate / ONSET_HOP);
    this.node = new AudioWorkletNode(ctx, TRANSPORT_PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { historySeconds: HISTORY_SECONDS },
    });
    this.node.port.onmessage = (e: MessageEvent) => {
      const data = e.data as
        | { type: 'error'; message?: string }
        | { type: 'status'; status: TransportStatus; ctxTime: number }
        | {
            type: 'peaks';
            firstBucket: number;
            values: Float32Array;
            onsetsFirstFrame: number;
            onsets: Float32Array;
            bandLow: Float32Array;
            bandMid: Float32Array;
            bandHigh: Float32Array;
          };
      if (data.type === 'error') {
        console.error('[transport] worklet latched to passthrough:', data.message);
        this.onError?.(data.message ?? 'unknown worklet error');
      } else if (data.type === 'status') {
        this.status = data.status;
        this.statusCtxTime = data.ctxTime;
        if (++this.statusCount % ESTIMATE_EVERY_N_STATUS === 0) {
          const est = this.inducer.estimate();
          if (est) {
            this.grid.updateFromDetection(est, data.status.written);
            this.emitEstimate(est);
          }
        }
        // Phrase/downbeat ~ every 2 s (cheap; reads the per-beat band energy).
        if (this.statusCount % (ESTIMATE_EVERY_N_STATUS * 2) === 0) {
          this.updatePhrase(data.status.written);
        }
        this.onStatus?.(data.status);
      } else if (data.type === 'peaks') {
        this.peaks.set(data.firstBucket, data.values);
        this.bands.set(data.onsetsFirstFrame, data.bandLow, data.bandMid, data.bandHigh);
        if (data.onsets.length) {
          this.inducer.addFrames(data.onsets, data.onsetsFirstFrame);
          // Fast re-lock after a drop/breakdown: estimate every peaks burst
          // (~85 ms) instead of the ~1 Hz status cadence until the grid re-locks.
          if (this.inducer.consumeGapEnded()) this.reacquire = true;
          if (this.reacquire) {
            const est = this.inducer.estimate();
            if (est) {
              this.emitEstimate(est);
              if (est.confidence >= 0.25) {
                this.grid.updateFromDetection(est, this.status?.written ?? data.firstBucket * PEAK_BUCKET);
                this.reacquire = false;
              }
            }
          }
        }
      }
    };
  }

  private post(msg: unknown): void {
    this.node.port.postMessage(msg);
  }

  brake(on: boolean): void {
    this.post(on ? { type: 'brake' } : { type: 'release' });
  }

  stutter(on: boolean, sliceMs: number): void {
    this.post(on ? { type: 'stutter', sliceMs } : { type: 'release' });
  }

  setBrakeTime(seconds: number): void {
    // k-rate param read per block; affects only the ramp slope — direct write is fine.
    const p = this.node.parameters.get('brakeTime');
    if (p) p.value = seconds;
  }

  pause(): void {
    this.post({ type: 'pause' });
  }

  play(): void {
    this.post({ type: 'play' });
  }

  setRate(rate: number): void {
    this.post({ type: 'setRate', rate });
  }

  /**
   * True when the deck is in (or entering) a rhythmical gap (drop/breakdown).
   * Live deck → the capture-edge detector; a timeshift deck → low band energy
   * just *ahead* of the playhead in the recorded buffer (look-ahead). The
   * SyncEngine coasts through these so the loop doesn't chase a vanished beat.
   */
  inGapNow(): boolean {
    if (this.inducer.inRhythmicalGap) return true;
    const s = this.status;
    if (!s || s.mode === 'live') return false;
    const sr = this.sampleRate;
    const aheadTo = Math.min(s.written, s.readPos + 0.3 * sr);
    const ahead = this.bands.between(s.readPos, aheadTo);
    const recent = this.bands.between(Math.max(s.oldest, s.readPos - 3 * sr), s.readPos);
    const aheadE = ahead.low + ahead.mid + ahead.high;
    const recentE = recent.low + recent.mid + recent.high;
    return recentE > 1e-3 && aheadE < 0.2 * recentE; // ahead is near-silent vs recent
  }

  /** Forward a raw tempo estimate to the diagnostics consumer (SyncScope). */
  private emitEstimate(est: TempoEstimate): void {
    if (!this.onEstimate) return;
    this.onEstimate({
      rawBpm: est.bpm,
      gridBpm: this.grid.state.bpm,
      confidence: est.confidence,
      altBpm: est.altBpm ?? 0,
      altScore: est.altScore ?? 0,
      anchorFrame: est.anchorFrame,
      downbeatOffset: this.grid.state.downbeatOffset,
    });
  }

  /** Sample low-band energy per beat over the recent track and detect the
   *  phrase length + downbeat; stored on the grid for display / phrase quantize. */
  private updatePhrase(written: number): void {
    const g = this.grid.state;
    if (g.bpm === null || g.anchor === null) return;
    const beatSamples = (60 / g.bpm) * this.sampleRate;
    const lastBeat = this.grid.beatIndexAt(written);
    if (lastBeat === null) return;
    const last = Math.floor(lastBeat);
    const first = Math.max(0, last - 256); // up to 64 bars of context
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

  seekBehind(seconds: number): void {
    this.post({ type: 'seekBehind', seconds });
  }

  seekAbs(pos: number): void {
    this.post({ type: 'seekAbs', pos });
  }

  jumpLive(): void {
    this.post({ type: 'jumpLive' });
  }

  trackMark(): void {
    this.post({ type: 'trackMark' });
  }

  trackRestart(): void {
    this.post({ type: 'trackRestart' });
  }

  trackExit(): void {
    this.post({ type: 'trackExit' });
  }

  loopSet(startAbs: number, endAbs: number): void {
    this.post({ type: 'loopSet', startAbs, endAbs });
  }

  loopClear(): void {
    this.post({ type: 'loopClear' });
  }

  setKeylock(on: boolean): void {
    this.post({ type: 'keylock', on });
  }

  // ── Quantize scheduling ───────────────────────────────────────────────

  scheduleAction(at: number, domain: ScheduleDomain, action: ScheduledAction): void {
    this.post({ type: 'schedule', at, domain, action });
  }

  cancelScheduled(kind?: ScheduledAction['type']): void {
    this.post({ type: 'cancelScheduled', kind });
  }

  /**
   * AudioContext time at which the PLAYHEAD will reach an absolute sample
   * position (for scheduling AudioParam moves on the audible beat).
   * Approximates with the user rate; null when unknowable (paused/no status).
   */
  ctxTimeAtPlayhead(targetAbs: number): number | null {
    const s = this.status;
    if (!s) return null;
    const pos = s.mode === 'live' ? s.written : s.readPos;
    const rate = s.mode === 'live' ? 1 : s.playing ? Math.max(0.05, s.rate) : 0;
    if (rate === 0) return null;
    return this.statusCtxTime + (targetAbs - pos) / (rate * this.sampleRate);
  }

  /**
   * Absolute sample position the relevant clock has reached *now*, extrapolated
   * from the last status snapshot (which can be up to ~50 ms stale). Quantize
   * boundaries must be computed from this, not the raw snapshot — otherwise a
   * trigger fired just after a beat targets the just-passed boundary and lands
   * late. `written` advances at the capture rate (1×) regardless of playback;
   * the playhead advances at the user rate while playing.
   */
  currentPos(ctxNow: number): number | null {
    const s = this.status;
    if (!s) return null;
    const onPlayhead = s.mode !== 'live' && s.playing;
    const pos = onPlayhead ? s.readPos : s.written;
    const rate = onPlayhead ? Math.max(0.05, s.rate) : 1;
    return pos + (ctxNow - this.statusCtxTime) * rate * this.sampleRate;
  }
}
