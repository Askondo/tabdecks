import { MIN_CONFIDENCE, type TempoLock, type TrackerOutput } from '@/dsp/grid-tracker';
import { ONSET_HOP, ONSET_LATENCY_S } from '@/dsp/onset-detect';

export interface BeatGridState {
  /** Exact in auto mode and for tap; integer when typed or stepped with ±. */
  bpm: number | null;
  /** Absolute sample position of a beat (grid anchor): the EFFECTIVE anchor, detector + user offset.
   *  All grid math uses it. */
  anchor: number | null;
  /** 0..1; manual grids report 1. */
  confidence: number;
  source: 'auto' | 'manual';
  /** Detected phrase length in bars (8/16/32), or null. */
  phraseBars: number | null;
  /** Beat-of-bar (0..3) carrying the downbeat, or null. */
  downbeatOffset: number | null;
  /** Auto tempo: 'searching' (rough BPM, shown dim) or 'locked' (exact BPM, two decimals). Display only. */
  tempoLock: TempoLock;
  /** Had a confident estimate (the old `bpmLocked` meaning). The sync trust gate reads this: a confidence dip
   *  on a grid that ever locked coasts instead of releasing to 1×. Cleared only by `clearManual` and
   *  `unlockBpmDetection`, never by a tracker re-lock. */
  everLocked: boolean;
  /** The user's nudge on top of the detector anchor, samples (informational; 0 in manual mode, where a nudge
   *  moves the manual anchor itself). */
  userOffsetSamples: number;
}

/**
 * Per-deck beat grid over the recorded timeline (absolute samples — same
 * addressing as the transport ring buffer and PeakStore).
 *
 * Auto mode shows the grid tracker's output (src/dsp/grid-tracker.ts): an exact BPM (never rounded) and a
 * phase that only moves by the tracker's small corrections. The DJ's nudge is a separate offset on top of
 * the detector anchor that detector updates never overwrite. Typed/± BPM is integer; tap is exact.
 */
export class BeatGrid {
  private bpm: number | null = null;
  /** Detector anchor (auto) or the manual anchor (manual). */
  private anchor: number | null = null;
  /** User nudge on top of the detector anchor (auto only). */
  private userOffset = 0;
  private confidence = 0;
  private source: 'auto' | 'manual' = 'auto';
  private taps: number[] = [];
  private everLocked = false;
  private tempoLock: TempoLock = 'searching';
  /** While a deck is PLL-slaved the loop is the sole phase authority — detection
   *  must not snap the anchor (or change BPM) under it, or the discrete anchor
   *  correction acts as a relay nonlinearity and the loop limit-cycles. */
  private syncHold = false;

  private phraseBars: number | null = null;
  private downbeatOffset: number | null = null;

  onChange: (() => void) | null = null;
  /** Fires when the grid goes back to fresh auto (`clearManual`, `unlockBpmDetection`); the detection driver
   *  resets its tracker here so the old tempo is not adopted again. */
  onAutoReset: (() => void) | null = null;

  constructor(readonly sampleRate: number) {}

  get state(): BeatGridState {
    return {
      bpm: this.bpm,
      anchor: this.effectiveAnchor,
      confidence: this.source === 'manual' ? 1 : this.confidence,
      source: this.source,
      phraseBars: this.phraseBars,
      downbeatOffset: this.downbeatOffset,
      tempoLock: this.tempoLock,
      everLocked: this.everLocked,
      userOffsetSamples: this.userOffset,
    };
  }

  private get effectiveAnchor(): number | null {
    return this.anchor === null ? null : this.anchor + this.userOffset;
  }

  /** Freeze the grid as a fixed phase reference while the deck is PLL-slaved.
   *  When held, auto-detection still tracks confidence but never moves the
   *  anchor or BPM — the PLL owns phase. */
  setSyncHold(on: boolean): void {
    this.syncHold = on;
  }

  /** Store detected phrase length + downbeat (from src/dsp/phrase.ts). Frozen
   *  while sync-held: the bar reference (which the meter and bar-align use) must
   *  not jump under the loop — downbeat detection on 4/4 is shaky and re-detection
   *  would shift the "1" by a beat. */
  setPhrase(downbeatOffset: number, phraseBars: number): void {
    if (this.syncHold) return;
    if (this.downbeatOffset === downbeatOffset && this.phraseBars === phraseBars) return;
    this.downbeatOffset = downbeatOffset;
    this.phraseBars = phraseBars;
    this.onChange?.();
  }

  /** Samples per beat, or null without a grid. */
  get beatSamples(): number | null {
    return this.bpm ? (60 / this.bpm) * this.sampleRate : null;
  }

  // ── Auto detection ───────────────────────────────────────────────────────

  /**
   * Fold in the grid tracker's output.
   *
   * - Low confidence: decay the confidence, keep the grid.
   * - PLL-slaved (sync-held) with a grid: the loop owns phase. Track confidence only — a discrete anchor
   *   or BPM change here would make the loop limit-cycle. The refined grid applies after release.
   * - Otherwise adopt the tracker's period and anchor (frames → samples; the detector latency correction
   *   is applied here, once).
   */
  updateFromTracker(out: TrackerOutput): void {
    if (this.source === 'manual') return;
    if (out.confidence < MIN_CONFIDENCE) {
      this.confidence = Math.max(0, this.confidence - 0.1); // decay, keep grid
      this.onChange?.();
      return;
    }
    if (out.periodFrames === null || out.anchorFrame === null) return;

    if (this.syncHold && this.bpm !== null) {
      this.confidence = out.confidence;
      this.onChange?.();
      return;
    }

    this.bpm = (60 * this.sampleRate) / (out.periodFrames * ONSET_HOP);
    this.anchor = out.anchorFrame * ONSET_HOP + ONSET_HOP / 2 - ONSET_LATENCY_S * this.sampleRate;
    this.confidence = out.confidence;
    this.tempoLock = out.lock;
    this.everLocked = true;
    this.onChange?.();
  }

  /** Allow fresh BPM detection after silence. Clears BPM so the next confident
   *  estimate adopts the tracker's grid and re-sets everLocked. */
  unlockBpmDetection(): void {
    if (this.source === 'manual') return;
    this.everLocked = false;
    this.tempoLock = 'searching';
    this.bpm = null;
    this.anchor = null;
    this.userOffset = 0;
    this.confidence = 0;
    this.onAutoReset?.();
    this.onChange?.();
  }

  // ── Manual control ───────────────────────────────────────────────────────

  /** Typed / ± BPM is integer; `exact` (tap) keeps the fraction. Without an anchor the manual grid keeps the
   *  current effective anchor (detector + nudge). */
  setManualBpm(bpm: number, anchor?: number, opts?: { exact?: boolean }): void {
    this.bpm = Math.min(300, Math.max(30, opts?.exact ? bpm : Math.round(bpm)));
    this.anchor = anchor ?? this.effectiveAnchor ?? 0;
    this.userOffset = 0;
    this.source = 'manual';
    this.onChange?.();
  }

  /** Back to auto detection — the grid resets so the next confident estimate
   *  re-locks immediately (rather than the manual tempo feeding the latch). */
  clearManual(): void {
    this.source = 'auto';
    this.taps = [];
    this.bpm = null;
    this.anchor = null;
    this.userOffset = 0;
    this.confidence = 0;
    this.everLocked = false;
    this.tempoLock = 'searching';
    this.onAutoReset?.();
    this.onChange?.();
  }

  /** Register a tap at an absolute sample; ≥2 recent taps set a manual grid. */
  tap(absSample: number): void {
    const windowSamples = 3 * this.sampleRate;
    this.taps = this.taps.filter((t) => absSample - t < windowSamples);
    this.taps.push(absSample);
    if (this.taps.length >= 2) {
      let sum = 0;
      for (let i = 1; i < this.taps.length; i++) sum += this.taps[i]! - this.taps[i - 1]!;
      const period = sum / (this.taps.length - 1);
      this.setManualBpm((60 * this.sampleRate) / period, absSample, { exact: true });
    }
  }

  /** Shift the grid anchor by milliseconds (audible nudge). In auto mode this is the user offset, which
   *  detector updates never overwrite. */
  nudge(ms: number): void {
    if (this.anchor === null) return;
    const d = (ms / 1000) * this.sampleRate;
    if (this.source === 'auto') this.userOffset += d;
    else this.anchor += d;
    this.onChange?.();
  }

  // ── Grid math ────────────────────────────────────────────────────────────

  /** Fractional beat index at an absolute sample (0 at the anchor). */
  beatIndexAt(absSample: number): number | null {
    const period = this.beatSamples;
    const anchor = this.effectiveAnchor;
    if (period === null || anchor === null) return null;
    return (absSample - anchor) / period;
  }

  sampleAtBeat(beatIndex: number): number | null {
    const period = this.beatSamples;
    const anchor = this.effectiveAnchor;
    if (period === null || anchor === null) return null;
    return anchor + beatIndex * period;
  }

  /** Absolute sample of the beat nearest to absSample. */
  nearestBeat(absSample: number): number | null {
    const idx = this.beatIndexAt(absSample);
    return idx === null ? null : this.sampleAtBeat(Math.round(idx));
  }

  /** Absolute sample of the nearest bar-1 (downbeat) in beatsPerBar-beat bars.
   *  Falls back to nearestBeat when downbeatOffset is unknown (phrase detection
   *  not yet run), so the snap is at least grid-aligned rather than wrong-bar. */
  nearestBarStart(absSample: number, beatsPerBar = 4): number | null {
    const idx = this.beatIndexAt(absSample);
    if (idx === null) return null;
    if (this.downbeatOffset === null) return this.nearestBeat(absSample);
    const offset = this.downbeatOffset;
    const shifted = idx - offset;
    const barIdx = Math.round(shifted / beatsPerBar) * beatsPerBar;
    return this.sampleAtBeat(barIdx + offset);
  }

  /** Next quantum boundary STRICTLY after absSample. quantumBeats e.g. 0.25–4. */
  nextBoundary(absSample: number, quantumBeats: number): number | null {
    const idx = this.beatIndexAt(absSample);
    if (idx === null) return null;
    const q = Math.max(1e-6, quantumBeats);
    const nextIdx = (Math.floor(idx / q) + 1) * q;
    return this.sampleAtBeat(nextIdx);
  }
}
