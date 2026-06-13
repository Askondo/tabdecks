import { rampTo } from './ramps';

/** Below this magnitude (~-1.4 dBFS) the signal passes linearly; above it the
 *  curve soft-saturates toward a ceiling < 1.0. */
const SOFTCLIP_THRESHOLD = 0.85;

/**
 * Soft-knee clip curve for a WaveShaper: linear below the threshold, tanh
 * saturation above, asymptotic to a ceiling just under full scale. Inputs
 * beyond ±1 (two hot decks summing) clamp to the curve endpoints, so the master
 * can never hard-clip. Unlike a DynamicsCompressor this is memoryless — with
 * oversample 'none' it adds **zero** latency to the master path.
 */
function softClipCurve(n = 1024, threshold = SOFTCLIP_THRESHOLD) {
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1; // -1 … 1
    const a = Math.abs(x);
    const y =
      a <= threshold
        ? a
        : threshold + (1 - threshold) * Math.tanh((a - threshold) / (1 - threshold));
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

/**
 * Master bus: masterGain → softClip → analyser → destination.
 * The soft-clipper is a brick-wall-ish safety net (not mastering) — it only
 * shapes when two hot decks sum near full scale. It replaces the former
 * DynamicsCompressor limiter, whose lookahead added latency to the whole mix;
 * a WaveShaper has none.
 */
export class MasterBus {
  readonly input: GainNode;
  readonly analyser: AnalyserNode;
  private readonly softClip: WaveShaperNode;

  constructor(private readonly ctx: AudioContext) {
    this.input = ctx.createGain();
    this.input.gain.value = 1;

    this.softClip = ctx.createWaveShaper();
    this.softClip.curve = softClipCurve();
    this.softClip.oversample = 'none'; // memoryless → zero added latency

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;

    this.input.connect(this.softClip).connect(this.analyser).connect(ctx.destination);
  }

  /** v ∈ [0, 1.5] */
  setGain(v: number): void {
    rampTo(this.ctx, this.input.gain, v);
  }
}
