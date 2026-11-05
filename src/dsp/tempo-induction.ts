// Pure TS tempo induction from an onset envelope — no Web Audio types.
//
// Input: onset envelope frames (one per ONSET_HOP samples, ~93.75 fps at 48 kHz).
// Method: autocorrelation over a sliding window with harmonic weighting picks
// the beat period (70–180 BPM); a comb alignment over recent frames picks the
// beat phase. Confidence reflects how dominant the periodicity is.

export interface TempoEstimate {
  bpm: number;
  /** The same tempo as a fractional period in envelope frames (exact, not derived from a rounded bpm).
   *  Optional so hand-built estimates (tests) stay valid; consumers fall back to 60·frameRate/bpm. */
  periodFrames?: number;
  /** Absolute frame index (fractional) of a recent beat. */
  anchorFrame: number;
  /** 0..1 — gate grid updates on this. */
  confidence: number;
  /** Runner-up tempo (the best non-adjacent score) — diagnostics only. A value
   *  near 2×/0.5× bpm flags octave ambiguity; an altScore near the winner's flags
   *  a close call. 0/absent when there's no distinct alternate. Optional so
   *  hand-built estimates (tests) stay valid. */
  altBpm?: number;
  altScore?: number;
}

export const BPM_MIN = 70;
export const BPM_MAX = 180;

export class TempoInducer {
  private readonly window: number[] = [];
  /** Absolute frame index of window[window.length-1]. */
  private lastFrame = -1;
  private readonly windowLen: number;

  // Rhythmical-gap (drop/breakdown) tracking for fast re-lock.
  private framesSinceOnset = 0;
  private inGap = false;
  private gapEnded = false;
  private fluxRef = 0; // decaying peak flux, for an adaptive onset threshold
  private lastBpm = 0;
  private readonly gapFrames: number;
  private readonly fluxDecay: number;

  constructor(
    /** Envelope frame rate in Hz (sampleRate / ONSET_HOP). */
    readonly frameRate: number,
    windowSeconds = 12,
  ) {
    this.windowLen = Math.round(windowSeconds * frameRate);
    this.gapFrames = Math.round(1.5 * frameRate); // ≥1.5 s of no onsets = a gap
    this.fluxDecay = Math.exp(-1 / (4 * frameRate)); // ~4 s peak memory
  }

  addFrames(values: number[] | Float32Array, firstFrame: number): void {
    // Tolerates gaps/replays by trusting the caller's absolute indexing only
    // for the anchor; envelope continuity assumes sequential feeding.
    for (let i = 0; i < values.length; i++) {
      const v = values[i] as number;
      this.window.push(v);
      this.lastFrame = firstFrame + i;

      // Adaptive onset gate: a frame counts as an onset if its flux is a decent
      // fraction of the recent peak. A run of non-onset frames = a gap.
      this.fluxRef = Math.max(v, this.fluxRef * this.fluxDecay);
      const onset = v > 1e-5 && v > 0.15 * this.fluxRef;
      if (onset) {
        if (this.inGap) {
          // Gap just ended — drop the stale/gap window so the next estimate is
          // computed only from fresh post-gap onsets (fast re-lock).
          this.inGap = false;
          this.gapEnded = true;
          this.window.length = 0;
          this.window.push(v);
        }
        this.framesSinceOnset = 0;
      } else if (++this.framesSinceOnset >= this.gapFrames) {
        this.inGap = true;
      }
    }
    const excess = this.window.length - this.windowLen;
    if (excess > 0) this.window.splice(0, excess);
  }

  /** Forget everything heard so far (a new track on the deck): the next estimate needs a fresh window. */
  reset(): void {
    this.window.length = 0;
    this.lastFrame = -1;
    this.framesSinceOnset = 0;
    this.inGap = false;
    this.gapEnded = false;
    this.fluxRef = 0;
    this.lastBpm = 0;
  }

  /** True once after a rhythmical gap ends (clears the flag). Lets the caller
   *  re-estimate immediately rather than waiting for its normal cadence. */
  consumeGapEnded(): boolean {
    const e = this.gapEnded;
    this.gapEnded = false;
    return e;
  }

  /** Currently inside a rhythmical gap (drop/breakdown) — hold the grid. */
  get inRhythmicalGap(): boolean {
    return this.inGap;
  }

  estimate(): TempoEstimate | null {
    const n = this.window.length;
    const minLag = Math.max(2, Math.floor((60 * this.frameRate) / BPM_MAX));
    const maxLag = Math.ceil((60 * this.frameRate) / BPM_MIN);
    // Normally need ≥3 periods of the slowest tempo; after a gap, if we have a
    // prior lock, accept ~3 beats of that tempo so re-acquisition is fast.
    const minFrames =
      this.lastBpm > 0
        ? Math.max(maxLag, Math.ceil(3 * (60 / this.lastBpm) * this.frameRate))
        : maxLag * 3;
    if (n < minFrames) return null;

    // Mean-removed envelope.
    let mean = 0;
    for (const v of this.window) mean += v;
    mean /= n;
    const env = this.window.map((v) => v - mean);

    // Energy for normalization.
    let energy = 0;
    for (const v of env) energy += v * v;
    if (energy < 1e-12) return null; // silence

    // Normalized ACF over the candidate lag range (+2× for harmonic scoring).
    const acf = new Float64Array(maxLag * 2 + 2);
    for (let lag = minLag; lag <= Math.min(maxLag * 2 + 1, n - 1); lag++) {
      let sum = 0;
      for (let i = lag; i < n; i++) sum += env[i]! * env[i - lag]!;
      acf[lag] = sum / energy;
    }

    // Harmonic-weighted period pick.
    const scores = new Float64Array(maxLag + 1);
    let bestLag = minLag;
    let bestScore = -Infinity;
    let scoreSum = 0;
    let scoreCount = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      const half = Math.round(lag / 2);
      const score =
        acf[lag]! +
        0.5 * (acf[lag * 2] ?? 0) +
        // Penalize half-tempo confusion: if the half lag is also strong, this
        // lag is probably the 2× harmonic of the true tempo.
        -0.25 * (half >= minLag ? acf[half]! : 0);
      scores[lag] = score;
      scoreSum += score;
      scoreCount++;
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
    // Runner-up: best score at a lag well away from the winner (diagnostics).
    let altLag = 0;
    let altScore = -Infinity;
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (Math.abs(lag - bestLag) <= 2) continue;
      if (scores[lag]! > altScore) {
        altScore = scores[lag]!;
        altLag = lag;
      }
    }

    // Parabolic interpolation around the ACF peak for sub-frame period.
    const y0 = acf[bestLag - 1] ?? acf[bestLag]!;
    const y1 = acf[bestLag]!;
    const y2 = acf[bestLag + 1] ?? acf[bestLag]!;
    const denom = y0 - 2 * y1 + y2;
    const shift = denom !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0;
    const period = bestLag + shift;

    // Phase: comb alignment over the most recent ~8 periods.
    const combPeriods = Math.min(8, Math.floor(n / bestLag) - 1);
    const combSums = new Float64Array(bestLag);
    let bestOffset = 0;
    let bestComb = -Infinity;
    for (let offset = 0; offset < bestLag; offset++) {
      let sum = 0;
      for (let k = 0; k < combPeriods; k++) {
        const idx = n - 1 - offset - Math.round(k * period);
        if (idx >= 0) sum += this.window[idx]!;
      }
      combSums[offset] = sum;
      if (sum > bestComb) {
        bestComb = sum;
        bestOffset = offset;
      }
    }
    // Sub-frame phase: parabolic interpolation around the comb peak. Offsets are
    // cyclic mod bestLag, so wrap the neighbours — without this the anchor is
    // quantized to ±1 frame (~10.7 ms at 48 k), which the PLL chases as jitter.
    const cPrev = combSums[(bestOffset - 1 + bestLag) % bestLag]!;
    const cNext = combSums[(bestOffset + 1) % bestLag]!;
    const cDenom = cPrev - 2 * bestComb + cNext;
    const combShift =
      cDenom !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (cPrev - cNext)) / cDenom)) : 0;
    const offset = bestOffset + combShift;

    const meanScore = scoreSum / Math.max(1, scoreCount);
    const spread = Math.max(0, bestScore - meanScore);
    // Confidence combines absolute periodicity strength (normalized ACF peak:
    // ~0.4–0.7 for beat-driven music, ~0.02 for noise — scale-invariant
    // because the ACF is energy-normalized) with peak dominance over the
    // candidate range. Calibrated by the unit tests.
    const peakStrength = Math.max(0, acf[bestLag]!);
    const confidence = Math.min(1, peakStrength * 2) * Math.min(1, spread * 8);

    const bpm = (60 * this.frameRate) / period;
    if (confidence >= 0.2) this.lastBpm = bpm; // remember a trusted tempo for fast re-lock
    return {
      bpm,
      periodFrames: period,
      anchorFrame: this.lastFrame - offset,
      confidence,
      altBpm: altLag > 0 ? (60 * this.frameRate) / altLag : 0,
      altScore: altScore > -Infinity ? altScore : 0,
    };
  }
}
