// Pure TS onset-envelope detector — no Web Audio types. Runs inside the
// AudioWorklet on the mono-mixed input and in node unit tests.
//
// Model: 3 parallel bands (kick / mid / hat) via cascaded one-pole filters.
// Per 512-sample hop, each band contributes positive energy flux
// (rise in band RMS vs the previous hop). Frames align 1:1 with the waveform
// peak buckets (PEAK_BUCKET = 512), so frame index N covers absolute samples
// [N·512, (N+1)·512).

export const ONSET_HOP = 512;

/** How late an onset frame's centre sits behind the kick attack, on average, in seconds (band-filter group
 *  delay + RMS build-up across the hop). Measured on synthetic kicks over all frame phases; subtract it when
 *  turning an onset frame into a beat position. Pinned by `beat anchor timing` in test/unit/detect-score.test.ts. */
export const ONSET_LATENCY_S = 0.0047;

/** One-pole lowpass: y += k·(x − y). */
class OnePole {
  private y = 0;
  private readonly k: number;

  constructor(sampleRate: number, cutoffHz: number) {
    this.k = 1 - Math.exp((-2 * Math.PI * cutoffHz) / sampleRate);
  }

  process(x: number): number {
    this.y += this.k * (x - this.y);
    return this.y;
  }
}

export class OnsetDetector {
  // Band filters (cascaded one-poles for steeper rolloff).
  private readonly low1: OnePole;
  private readonly low2: OnePole;
  private readonly mid1: OnePole;
  private readonly mid2: OnePole;
  private readonly hiSplit: OnePole;

  // Per-hop energy accumulators.
  private eLow = 0;
  private eMid = 0;
  private eHigh = 0;
  private fill = 0;

  // Previous hop band levels (for flux).
  private prevLow = 0;
  private prevMid = 0;
  private prevHigh = 0;

  // Slow running flux mean for the adaptive threshold.
  private fluxAvg = 0;
  /** One-pole coefficient for the ~1.5 s running average, at the hop rate. */
  private readonly avgK: number;

  private readonly frames: number[] = [];
  // Per-hop band RMS (low/mid/high), parallel to `frames` — drives the color
  // heat-map waveform. Pushed in lockstep with the flux frame.
  private readonly bandLow: number[] = [];
  private readonly bandMid: number[] = [];
  private readonly bandHigh: number[] = [];

  constructor(readonly sampleRate: number) {
    this.low1 = new OnePole(sampleRate, 150);
    this.low2 = new OnePole(sampleRate, 150);
    this.mid1 = new OnePole(sampleRate, 2000);
    this.mid2 = new OnePole(sampleRate, 2000);
    this.hiSplit = new OnePole(sampleRate, 5000);
    const frameRate = sampleRate / ONSET_HOP;
    this.avgK = 1 - Math.exp(-1 / (1.5 * frameRate));
  }

  /** Feed mono samples; completed hop frames accumulate internally. */
  process(mono: Float32Array, length = mono.length): void {
    for (let i = 0; i < length; i++) {
      const x = mono[i]!;
      const low = this.low2.process(this.low1.process(x));
      const midFull = this.mid2.process(this.mid1.process(x));
      const mid = midFull - low; // 150–2000 Hz
      const high = x - this.hiSplit.process(x); // > 5 kHz

      this.eLow += low * low;
      this.eMid += mid * mid;
      this.eHigh += high * high;

      if (++this.fill === ONSET_HOP) this.completeHop();
    }
  }

  private completeHop(): void {
    const low = Math.sqrt(this.eLow / ONSET_HOP);
    const mid = Math.sqrt(this.eMid / ONSET_HOP);
    const high = Math.sqrt(this.eHigh / ONSET_HOP);

    // Positive flux only — onsets are rises; decays carry no beat info.
    const raw =
      2.0 * Math.max(0, low - this.prevLow) +
      1.0 * Math.max(0, mid - this.prevMid) +
      1.5 * Math.max(0, high - this.prevHigh);

    // Adaptive threshold: subtract a slow running mean of the flux and rectify.
    // Only prominent rises survive; in quiet passages the bar drops so soft
    // onsets still register, while a steady noise floor is suppressed.
    this.fluxAvg += this.avgK * (raw - this.fluxAvg);
    const flux = Math.max(0, raw - this.fluxAvg);

    this.frames.push(flux);
    this.bandLow.push(low);
    this.bandMid.push(mid);
    this.bandHigh.push(high);
    this.prevLow = low;
    this.prevMid = mid;
    this.prevHigh = high;
    this.eLow = this.eMid = this.eHigh = 0;
    this.fill = 0;
  }

  /** Returns and clears the per-hop band RMS frames (parallel to drainFrames,
   *  same count + indexing) for the color heat-map. */
  drainBands(): { low: Float32Array; mid: Float32Array; high: Float32Array } {
    const out = {
      low: Float32Array.from(this.bandLow),
      mid: Float32Array.from(this.bandMid),
      high: Float32Array.from(this.bandHigh),
    };
    this.bandLow.length = 0;
    this.bandMid.length = 0;
    this.bandHigh.length = 0;
    return out;
  }

  /** Returns and clears completed envelope frames. */
  drainFrames(): number[] {
    return this.frames.splice(0, this.frames.length);
  }
}
