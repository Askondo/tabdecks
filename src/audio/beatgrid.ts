import { ONSET_HOP, ONSET_LATENCY_S } from '@/dsp/onset-detect';
import type { TempoEstimate } from '@/dsp/tempo-induction';

export interface BeatGridState {
  bpm: number | null;
  /** Absolute sample position of a beat (grid anchor). */
  anchor: number | null;
  /** 0..1; manual grids report 1. */
  confidence: number;
  source: 'auto' | 'manual';
  /** Detected phrase length in bars (8/16/32), or null. */
  phraseBars: number | null;
  /** Beat-of-bar (0..3) carrying the downbeat, or null. */
  downbeatOffset: number | null;
  /** True once auto-detection has locked; clears only after silence unlock. */
  bpmLocked: boolean;
}

/**
 * Per-deck beat grid over the recorded timeline (absolute samples — same
 * addressing as the transport ring buffer and PeakStore).
 *
 * Auto mode follows the tempo inducer with smoothing: BPM blends toward new
 * estimates; the anchor only moves when the detected phase drifts > 30 ms
 * (otherwise the old phase is kept, projected forward) so the grid doesn't
 * jitter between estimates.
 */
export class BeatGrid {
  private bpm: number | null = null;
  private anchor: number | null = null;
  private confidence = 0;
  private source: 'auto' | 'manual' = 'auto';
  private taps: number[] = [];
  private bpmLocked = false;
  /** While a deck is PLL-slaved the loop is the sole phase authority — detection
   *  must not snap the anchor (or change BPM) under it, or the discrete anchor
   *  correction acts as a relay nonlinearity and the loop limit-cycles. */
  private syncHold = false;

  private phraseBars: number | null = null;
  private downbeatOffset: number | null = null;

  onChange: (() => void) | null = null;

  constructor(readonly sampleRate: number) {}

  get state(): BeatGridState {
    return {
      bpm: this.bpm,
      anchor: this.anchor,
      confidence: this.source === 'manual' ? 1 : this.confidence,
      source: this.source,
      phraseBars: this.phraseBars,
      downbeatOffset: this.downbeatOffset,
      bpmLocked: this.bpmLocked,
    };
  }

  get bpmIsLocked(): boolean { return this.bpmLocked; }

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
   * Fold in a tempo estimate. `nowSample` is the current absolute sample (the
   * live edge) — it drives the re-lock timer so a real tempo change is adopted
   * but momentary mis-detections are ignored.
   *
   * - First lock: adopt immediately.
   * - Within ±4% of the held tempo: stay locked (blend BPM, correct phase only
   *   on audible drift) and clear any divergence candidate.
   * - Beyond ±4%: only re-grid once a *consistent* divergent tempo has held for
   *   RELOCK_SECONDS; otherwise keep the current grid steady.
   */
  updateFromDetection(est: TempoEstimate, _nowSample: number): void {
    if (this.source === 'manual') return;
    if (est.confidence < 0.2) {
      this.confidence = Math.max(0, this.confidence - 0.1); // decay, keep grid
      this.onChange?.();
      return;
    }

    // PLL-slaved: the loop owns phase. Track confidence but never move the
    // anchor/BPM (a discrete anchor snap here would make the loop limit-cycle).
    if (this.syncHold && this.bpm !== null) {
      this.confidence = est.confidence;
      this.onChange?.();
      return;
    }

    const newAnchor = est.anchorFrame * ONSET_HOP + ONSET_HOP / 2 - ONSET_LATENCY_S * this.sampleRate;

    if (this.bpm === null) {
      // First lock (or re-lock after silence unlock).
      this.bpm = Math.round(est.bpm);
      this.anchor = newAnchor;
      this.confidence = est.confidence;
      this.bpmLocked = true;
    } else {
      // BPM frozen — phase-correct only.
      const period = this.beatSamples!;
      const phaseErr = this.phaseErrorSamples(newAnchor, period);
      if (Math.abs(phaseErr) > 0.03 * this.sampleRate) this.anchor = newAnchor;
      this.confidence = est.confidence;
    }

    this.onChange?.();
  }

  /** Allow fresh BPM detection after silence. Clears BPM so the next confident
   *  estimate goes through the first-lock path and re-sets bpmLocked. */
  unlockBpmDetection(): void {
    if (this.source === 'manual') return;
    this.bpmLocked = false;
    this.bpm = null;
    this.anchor = null;
    this.confidence = 0;
    this.onChange?.();
  }

  private phaseErrorSamples(pos: number, period: number): number {
    if (this.anchor === null) return Infinity;
    const off = (pos - this.anchor) % period;
    return off > period / 2 ? off - period : off;
  }

  // ── Manual control ───────────────────────────────────────────────────────

  setManualBpm(bpm: number, anchor?: number): void {
    this.bpm = Math.min(300, Math.max(30, Math.round(bpm)));
    if (anchor !== undefined) this.anchor = anchor;
    this.anchor ??= 0;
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
    this.confidence = 0;
    this.bpmLocked = false;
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
      this.setManualBpm((60 * this.sampleRate) / period, absSample);
    }
  }

  /** Shift the grid anchor by milliseconds (audible nudge). */
  nudge(ms: number): void {
    if (this.anchor === null) return;
    this.anchor += (ms / 1000) * this.sampleRate;
    this.onChange?.();
  }

  // ── Grid math ────────────────────────────────────────────────────────────

  /** Fractional beat index at an absolute sample (0 at the anchor). */
  beatIndexAt(absSample: number): number | null {
    const period = this.beatSamples;
    if (period === null || this.anchor === null) return null;
    return (absSample - this.anchor) / period;
  }

  sampleAtBeat(beatIndex: number): number | null {
    const period = this.beatSamples;
    if (period === null || this.anchor === null) return null;
    return this.anchor + beatIndex * period;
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
