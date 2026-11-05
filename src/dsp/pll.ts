// Pure sync/PLL math — no Web Audio types. The SyncEngine (audio/sync.ts)
// wires this to live transport statuses; tests drive it in simulation.

export interface GridSnapshot {
  /** BPM of the content in its recorded timeline. */
  bpm: number;
  /** Absolute sample of a beat. */
  anchor: number;
}

export interface PllConfig {
  /** Proportional gain: fractional rate correction per beat of phase error. */
  kP: number;
  /** Integral gain: accumulates errLp each tick → drives steady-state phase
   *  error to zero so a constant grid-BPM mismatch doesn't leave a drift. */
  kI: number;
  /** One-pole coefficient (0..1) low-passing the phase error each tick —
   *  rejects status jitter so the rate doesn't hunt. */
  errLp: number;
  /** Anti-windup clamp on the integral term (fractional rate). */
  integralClamp: number;
  /** Max deviation of the final rate from 1.0 (vinyl-style pitch limit). */
  maxDev: number;
}

// A damped PI loop filter: proportional pulls phase in, integral removes the
// steady-state offset from grid-BPM mismatch, the error low-pass rejects jitter.
// No deadband / slew — those caused the limit-cycle "ramping up and down".
// Gains are intentionally gentle: a higher kP / lighter errLp lets the loop
// chase phase-measurement noise (inter-deck status jitter), which shows up as an
// audible ±5 ms steady-state hunt on the kick. Lower kP + heavier error smoothing
// trade a little pull-in speed for a flat, locked feel.
export const DEFAULT_PLL: PllConfig = {
  kP: 0.35,
  kI: 0.02,
  errLp: 0.28,
  integralClamp: 0.08,
  maxDev: 0.25,
};

/** Per-deck loop-filter state. Reset on (dis)engage and after a phase snap. */
export interface PllState {
  integral: number;
  errLp: number;
}

export function initPllState(): PllState {
  return { integral: 0, errLp: 0 };
}

/** Fractional beat phase [0,1) of an absolute playhead position. */
export function phaseOf(pos: number, grid: GridSnapshot, sampleRate: number): number {
  const period = (60 / grid.bpm) * sampleRate;
  const phase = ((pos - grid.anchor) / period) % 1;
  return phase < 0 ? phase + 1 : phase;
}

/** Shortest signed phase distance master−deck, in beats ∈ [-0.5, 0.5). */
export function phaseError(masterPhase: number, deckPhase: number): number {
  let e = (masterPhase - deckPhase) % 1;
  if (e >= 0.5) e -= 1;
  if (e < -0.5) e += 1;
  return e;
}

/**
 * Seek offset (samples) that snaps a deck's playhead so its beat phase matches
 * the master's now. Takes the shortest signed direction (≤ half a beat either
 * way). Pure — unit-tested directly.
 */
export function phaseSnapOffset(masterPhase: number, deckPhase: number, deckPeriod: number): number {
  return phaseError(masterPhase, deckPhase) * deckPeriod;
}

export interface SyncInput {
  masterGrid: GridSnapshot;
  /** Master playhead position (abs samples) and its current playback rate. */
  masterPos: number;
  masterRate: number;
  deckGrid: GridSnapshot;
  deckPos: number;
  sampleRate: number;
}

export interface SyncOutput {
  /** Rate to apply to the deck. */
  rate: number;
  /** Phase error in beats (master − deck). */
  errorBeats: number;
  /** Tempo ratio before phase correction (audible master BPM / deck BPM). */
  ratio: number;
  /** False when the ratio alone exceeds the deviation clamp (BPMs too far apart). */
  ratioInRange: boolean;
}

/** Absolute varispeed bounds — mirrors the transport's userRate clamp. */
const MIN_RATE = 0.5;
const MAX_RATE = 2;

/**
 * One PLL step (stateful, damped PI). The audible deck BPM is grid BPM × rate,
 * so matching tempo means rate ≈ (masterBpm · masterRate) / deckBpm = ratio;
 * the proportional term pulls phase in, the integral removes the steady-state
 * offset from any grid-BPM mismatch, and the error low-pass rejects jitter.
 * `state` is mutated in place. The rate is `ratio · bend`, where `bend` (the
 * phase correction) is clamped to 1 ± maxDev — so maxDev limits how far the loop
 * BENDS pitch around the matched tempo, NOT the absolute rate. (Clamping the
 * absolute rate to 1 ± maxDev would make beat-matching impossible whenever two
 * tracks differ by more than maxDev — the rate pins at the bound and phase slips
 * forever.) The only absolute bound is the transport's [0.5, 2] varispeed range.
 */
export function pllStep(
  state: PllState,
  input: SyncInput,
  cfg: PllConfig = DEFAULT_PLL,
): SyncOutput {
  const audibleMasterBpm = input.masterGrid.bpm * input.masterRate;
  const ratio = audibleMasterBpm / input.deckGrid.bpm;
  const errorBeats = phaseError(
    phaseOf(input.masterPos, input.masterGrid, input.sampleRate),
    phaseOf(input.deckPos, input.deckGrid, input.sampleRate),
  );
  // Low-pass the phase error (jitter rejection), then PI.
  state.errLp += cfg.errLp * (errorBeats - state.errLp);
  state.integral = Math.min(
    cfg.integralClamp,
    Math.max(-cfg.integralClamp, state.integral + cfg.kI * state.errLp),
  );
  const dev = cfg.kP * state.errLp + state.integral;
  // Limit the phase-correction BEND around the tempo-matched ratio — the ratio
  // itself (tempo feedforward) is always applied so the decks actually match.
  const bend = Math.min(1 + cfg.maxDev, Math.max(1 - cfg.maxDev, 1 + dev));
  const rate = Math.min(MAX_RATE, Math.max(MIN_RATE, ratio * bend));
  return {
    rate,
    errorBeats,
    ratio,
    // The tempo match is achievable on the transport (used for a UI warning when
    // the BPMs are too far apart to sync within the varispeed range).
    ratioInRange: ratio >= MIN_RATE && ratio <= MAX_RATE,
  };
}

/**
 * Base playback rate that makes a deck play at the master's tempo: master BPM / deck BPM, unrounded (the
 * grid BPMs are exact, so rounding here would be the error), over the full varispeed range.
 */
export function phaseSnapRatio(masterBpm: number, deckBpm: number): number {
  return Math.min(2, Math.max(0.5, masterBpm / deckBpm));
}
