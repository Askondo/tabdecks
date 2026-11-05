// Detection cadence for one deck: owns the TempoInducer and decides *when* estimates, re-locks and
// phrase/downbeat updates are folded into the BeatGrid. Pure TS (no Web Audio / DOM types) so the
// mixer (DeckTransport) and the offline harness (tools/detect-eval) run the very same code.
import type { BeatGrid } from './beatgrid';
import type { BandStore } from './transport';
import { detectPhrase } from '@/dsp/phrase';
import { TempoInducer, type TempoEstimate } from '@/dsp/tempo-induction';
import { ONSET_HOP } from '@/dsp/onset-detect';

/** Run tempo estimation roughly once per second (every Nth status message). */
export const ESTIMATE_EVERY_N_STATUS = 20;

/** Confidence needed to leave the fast re-lock mode after a rhythmical gap. */
const REACQUIRE_CONFIDENCE = 0.25;

export class DetectionDriver {
  private readonly inducer: TempoInducer;
  private statusCount = 0;
  /** After a rhythmical gap, estimate every peaks message until re-locked. */
  private reacquire = false;

  constructor(
    private readonly sampleRate: number,
    private readonly grid: BeatGrid,
    private readonly bands: BandStore,
    /** Fires with every raw (pre-grid) estimate; the grid state it reads is as of this moment. */
    private readonly onEstimate?: (est: TempoEstimate) => void,
  ) {
    this.inducer = new TempoInducer(sampleRate / ONSET_HOP);
  }

  /** True while the capture edge is in a drop/breakdown (the SyncEngine coasts). */
  get inRhythmicalGap(): boolean {
    return this.inducer.inRhythmicalGap;
  }

  /** A peaks burst arrived. `written` = the live edge in absolute samples (latest status, or the burst's
   *  own bucket position before the first status). */
  onPeaks(onsetsFirstFrame: number, onsets: Float32Array, written: number): void {
    if (!onsets.length) return;
    this.inducer.addFrames(onsets, onsetsFirstFrame);
    // Fast re-lock after a drop/breakdown: estimate every peaks burst (~85 ms)
    // instead of the ~1 Hz status cadence until the grid re-locks.
    if (this.inducer.consumeGapEnded()) this.reacquire = true;
    if (!this.reacquire) return;
    const est = this.inducer.estimate();
    if (!est) return;
    this.onEstimate?.(est);
    if (est.confidence >= REACQUIRE_CONFIDENCE) {
      this.grid.updateFromDetection(est, written);
      this.reacquire = false;
    }
  }

  /** A status message arrived (~20 Hz). `written` = the live edge in absolute samples. */
  onStatus(written: number): void {
    if (++this.statusCount % ESTIMATE_EVERY_N_STATUS === 0) {
      const est = this.inducer.estimate();
      if (est) {
        this.grid.updateFromDetection(est, written);
        this.onEstimate?.(est);
      }
    }
    // Phrase/downbeat ~ every 2 s (cheap; reads the per-beat band energy).
    if (this.statusCount % (ESTIMATE_EVERY_N_STATUS * 2) === 0) this.updatePhrase(written);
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
}
