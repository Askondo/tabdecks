// Pure TS constant-tempo grid tracker — no Web Audio types.
//
// Input: one beat observation per tempo estimate (~1 Hz) from the TempoInducer, plus a read-only view of the
// recent onset envelope. Output: a beat period + phase that move only by small, smooth corrections.
//
// Two ideas replace "round the BPM, freeze it, snap the phase when it drifts":
//  1. Exact period by repetition: self-similarity of the onset envelope at whole-beat lags (8, 16, 32, 64
//     beats). The period error divides by the lag in beats, so a 12 s inducer window that is good to ~0.1 %
//     becomes good to ~0.01 % after a few bars.
//  2. Phase as a robust average: the anchors of the last observations, each projected onto the latest one
//     with the current period, give the beat phase; outliers (a fill, an octave flip) fall outside the
//     inlier band and are ignored, so the phase does not hop between estimates.
//
// A third idea keeps the grid still and still lets it move when the music really changes:
//  3. Change test: an observation whose period disagrees with the model is kept OUT of the model and collected
//     into a run. Only a run of consecutive observations that disagree with the model AND agree with each other
//     (one new tempo, not a fill, an octave flip or a gap) AND whose beats the onset envelope supports better
//     than the model's own beats re-locks the model, once, to the run. A locked model needs a longer run than a
//     searching one. Phase alone never re-locks: the phase the inducer reads moves with the instrumentation on a
//     steady grid (a breakdown, a new bass line), and a real phase shift is followed by the phase window anyway.
//     While the deck is held (sync) the run is only reported (`changeSuspected`), never applied.

export type TempoLock = 'searching' | 'locked';

/** Estimates below this confidence do not enter the model (the grid only decays its confidence). */
export const MIN_CONFIDENCE = 0.2;

export interface BeatObservation {
  /** Inducer period, fractional, in envelope frames. */
  periodFrames: number;
  /** Inducer beat phase: absolute fractional frame of a recent beat. */
  anchorFrame: number;
  /** 0..1. */
  confidence: number;
}

export interface TrackerOutput {
  lock: TempoLock;
  periodFrames: number | null;
  anchorFrame: number | null;
  /** True on the one update where a confirmed change re-locked the model to a new tempo or phase. */
  relocked: boolean;
  /** A confirmed change is waiting because the tracker is held (`setHold`); false otherwise. Clears as soon as
   *  an observation agrees with the model again. */
  changeSuspected: boolean;
  /** Spread (std) of the last refined periods, frames: an empirical repeatability, not a formal standard error
   *  (name kept from the plan's L3 signature). Drives "locked"; null until enough refinements. */
  periodStdErr: number | null;
  /** Confidence of the observation that produced this output (the grid decays on low values). */
  confidence: number;
}

/** Read-only view of recent onset envelope frames (absolute frame indexing). */
export interface EnvelopeView {
  /** Highest absolute frame held, or -1 when empty. */
  readonly lastFrame: number;
  /** Oldest absolute frame still held, or -1 when empty. */
  readonly firstFrame: number;
  /** Frames `fromFrame..toFrame` inclusive, or null when any of them is not held. */
  read(fromFrame: number, toFrame: number): Float32Array | null;
}

/** Ring of the most recent onset envelope frames, addressed by absolute frame index. */
export class EnvelopeHistory implements EnvelopeView {
  private readonly buf: Float32Array;
  private last = -1;
  private first = -1;

  constructor(readonly capacity: number) {
    this.buf = new Float32Array(Math.max(1, Math.floor(capacity)));
  }

  get lastFrame(): number {
    return this.last;
  }

  get firstFrame(): number {
    return this.last < 0 ? -1 : Math.max(this.first, this.last - this.buf.length + 1);
  }

  /** Append frames starting at `firstFrame`. A forward gap is zero-filled; a replay overwrites. */
  push(firstFrame: number, values: ArrayLike<number>): void {
    const n = values.length;
    if (!n || !Number.isFinite(firstFrame)) return;
    const f = Math.floor(firstFrame);
    if (f < 0) return;
    const cap = this.buf.length;
    const end = f + n - 1;
    if (this.last >= 0 && end < this.last - cap + 1) return; // older than the ring: drop
    if (this.last >= 0 && f > this.last + 1) {
      for (let g = Math.max(this.last + 1, f - cap); g < f; g++) this.buf[g % cap] = 0;
    }
    for (let i = 0; i < n; i++) {
      const v = values[i] as number;
      this.buf[(f + i) % cap] = Number.isFinite(v) ? v : 0;
    }
    if (this.first < 0) this.first = f;
    if (end > this.last) this.last = end;
  }

  read(fromFrame: number, toFrame: number): Float32Array | null {
    const from = Math.ceil(fromFrame);
    const to = Math.floor(toFrame);
    if (this.last < 0 || to < from || to > this.last || from < this.firstFrame) return null;
    const cap = this.buf.length;
    const out = new Float32Array(to - from + 1);
    for (let i = 0; i < out.length; i++) out[i] = this.buf[(from + i) % cap]!;
    return out;
  }

  reset(): void {
    this.last = -1;
    this.first = -1;
  }
}

/** Onset envelope a tracker's history should hold, seconds: enough for the longest refinement lag at slow
 *  tempos plus its correlation window. */
export const ENVELOPE_HISTORY_SECONDS = 120;

/** Lags (in beats) the period refinement correlates at, ascending: each stage narrows the search for the next. */
export const REFINE_SPAN_BEATS: readonly number[] = [8, 16, 32, 64, 128];

/** Smallest correlation window, in beats: fewer and the self-similarity peak is not trustworthy. */
const MIN_WINDOW_BEATS = 16;
/** Longest correlation window, in beats (cost cap). */
const MAX_WINDOW_BEATS = 48;
/** Candidate lag spacing, frames. */
const LAG_STEP = 0.25;

/**
 * Period refined by self-similarity at whole-beat lags: for each lag L (beats) find the fractional lag ℓ
 * near L·period where the envelope best matches itself, and read the period as ℓ/L. Stages run in ascending
 * L, each searching around the previous result; a stage that lacks history or finds no interior peak ends
 * the chain. `null` when not even the first stage ran.
 */
export function refinePeriod(
  env: EnvelopeView,
  periodFrames: number,
  spanBeats: readonly number[] = REFINE_SPAN_BEATS,
): { periodFrames: number; quality: number; lagBeats: number } | null {
  if (!(periodFrames > 1) || !Number.isFinite(periodFrames)) return null;
  const end = env.lastFrame;
  if (end < 0) return null;
  const avail = end - env.firstFrame + 1;
  let p = periodFrames;
  let prevL = 0;
  let result: { periodFrames: number; quality: number; lagBeats: number } | null = null;

  for (const L of spanBeats) {
    const center = L * p;
    // Search radius: how far the lag may be off given how well the period is known so far.
    const r = prevL ? Math.max(0.75, (0.6 * L) / prevL) : Math.max(1, 0.2 * L);
    const lagMax = center + r;
    const win = Math.min(Math.floor(MAX_WINDOW_BEATS * p), avail - Math.ceil(lagMax) - 2);
    if (win < MIN_WINDOW_BEATS * p) break;

    const seg = env.read(end - win - Math.ceil(lagMax) - 1, end);
    if (!seg) break;
    const base = end - win - Math.ceil(lagMax) - 1;
    let mean = 0;
    for (let i = 0; i < seg.length; i++) mean += seg[i]!;
    mean /= seg.length;

    const nCand = Math.floor((2 * r) / LAG_STEP) + 1;
    const corr = new Float64Array(nCand);
    let best = -1;
    let bestVal = -Infinity;
    for (let c = 0; c < nCand; c++) {
      const lag = center - r + c * LAG_STEP;
      let ab = 0;
      let aa = 0;
      let bb = 0;
      for (let t = end - win + 1; t <= end; t++) {
        const a = seg[t - base]! - mean;
        const u = t - lag;
        const i0 = Math.floor(u);
        const fr = u - i0;
        const b = seg[i0 - base]! * (1 - fr) + seg[i0 + 1 - base]! * fr - mean;
        ab += a * b;
        aa += a * a;
        bb += b * b;
      }
      const v = aa > 1e-12 && bb > 1e-12 ? ab / Math.sqrt(aa * bb) : 0;
      corr[c] = v;
      if (v > bestVal) {
        bestVal = v;
        best = c;
      }
    }
    if (best <= 0 || best >= nCand - 1 || bestVal <= 0) break; // no interior peak: this lag is not trustworthy
    const y0 = corr[best - 1]!;
    const y1 = corr[best]!;
    const y2 = corr[best + 1]!;
    const denom = y0 - 2 * y1 + y2;
    const shift = denom < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0;
    const lag = center - r + (best + shift) * LAG_STEP;
    p = lag / L;
    prevL = L;
    result = { periodFrames: p, quality: y1, lagBeats: L };
  }
  return result;
}

export interface GridTrackerConfig {
  /** Observations kept for the phase average. */
  windowObservations: number;
  /** An observation whose period differs from the model by more than this fraction disagrees with it. (Phase alone
   *  never does: on a steady grid the inducer's phase moves with the instrumentation, and a real shift is followed
   *  by the phase window anyway.) */
  changePeriodFrac: number;
  /** Consecutive disagreeing observations that confirm a change while the model is still searching … */
  changeObservations: number;
  /** … and while it is locked (an exact model needs more evidence to be given up). */
  changeObservationsLocked: number;
  /** … provided they agree with each other: periods within this fraction of the run's median … */
  runPeriodFrac: number;
  /** … and each phase within this (seconds) of the previous observation's beats. */
  runPhaseSeconds: number;
  /** Recent beats over which the envelope is compared at the run's beats and at the model's beats … */
  supportBeats: number;
  /** … the run's beats must carry at least this many times the model's onset energy. */
  supportRatio: number;
  /** Refinements below this self-similarity are ignored. */
  minRefineQuality: number;
  /** A refinement more than this fraction away from the period it started from is ignored. */
  maxRefineJumpFrac: number;
  /** Refinements kept for the period average and the lock test. */
  refineWindow: number;
  /** Locked needs this many refinements … */
  lockMinRefines: number;
  /** … at least this lag long (beats) … */
  lockMinLagBeats: number;
  /** … repeating to within this fraction of the period (std / period). */
  lockRelStd: number;
  /** Anchors this close to the median phase (seconds) take part in the phase average. */
  inlierSeconds: number;
  /** Another cluster of anchors takes over the phase only when it outweighs the one around the current phase by this factor. */
  phaseSwitchRatio: number;
}

export const DEFAULT_TRACKER_CONFIG: GridTrackerConfig = {
  windowObservations: 48,
  changePeriodFrac: 0.02,
  changeObservations: 6,
  changeObservationsLocked: 16,
  runPeriodFrac: 0.004,
  runPhaseSeconds: 0.03,
  supportBeats: 8,
  supportRatio: 1.5,
  minRefineQuality: 0.1,
  maxRefineJumpFrac: 0.01,
  refineWindow: 8,
  lockMinRefines: 5,
  lockMinLagBeats: 16,
  lockRelStd: 3e-4,
  inlierSeconds: 0.03,
  phaseSwitchRatio: 1.5,
};

interface Anchor {
  frame: number;
  w: number;
}

interface RunObservation {
  p: number;
  a: number;
  w: number;
}

export class GridTracker {
  private readonly cfg: GridTrackerConfig;
  private period: number | null = null;
  private origin: number | null = null;
  /** Output anchor: the model's beat on the lattice of the first observation (stable beat identity). */
  private anchor: number | null = null;
  /** The model's beat nearest the newest observation (live edge): where the next observation is judged. */
  private live: number | null = null;
  private lock: TempoLock = 'searching';
  private readonly anchors: Anchor[] = [];
  private readonly obsPeriods: number[] = [];
  private readonly refined: { p: number; w: number }[] = [];
  /** Consecutive observations that disagree with the model and with each other (see the change test above). */
  private readonly run: RunObservation[] = [];
  private held = false;
  /** A run that is long enough, coherent and supported by the envelope is waiting (held). */
  private suspected = false;
  private lastLag = 0;
  private stdErr: number | null = null;
  /** Non-finite observations. Diagnostics. */
  ignored = 0;
  /** Observations kept out of the model because they disagree with it (they may still add up to a re-lock). */
  rejected = 0;
  /** Confirmed changes applied. Diagnostics. */
  relocks = 0;
  /** Long coherent runs the envelope did not support (a steady grid whose inducer phase moved). Diagnostics. */
  unsupported = 0;
  /** Candidate / model onset energy of the last long run (`supportRatio` decides). Diagnostics. */
  lastSupport = 0;

  constructor(readonly frameRate: number, cfg: Partial<GridTrackerConfig> = {}) {
    this.cfg = { ...DEFAULT_TRACKER_CONFIG, ...cfg };
  }

  /** Hold: keep observing for the change test but never re-lock (a sync-held deck whose grid the PLL depends on). */
  setHold(on: boolean): void {
    this.held = on;
  }

  /** A confirmed change is waiting for the hold to end. */
  get changeSuspected(): boolean {
    return this.suspected;
  }

  observe(obs: BeatObservation, env: EnvelopeView): TrackerOutput {
    const { periodFrames: P, anchorFrame: A, confidence: C } = obs;
    if (!Number.isFinite(P) || !Number.isFinite(A) || !Number.isFinite(C) || P <= 1) {
      this.ignored++;
      return this.output(Number.isFinite(C) ? C : 0);
    }
    if (C < MIN_CONFIDENCE) return this.output(C);
    if (this.period !== null) {
      if (this.disagrees(P)) {
        this.rejected++;
        this.collect({ p: P, a: A, w: C });
        const needed = this.lock === 'locked' ? this.cfg.changeObservationsLocked : this.cfg.changeObservations;
        this.suspected = this.run.length >= needed && this.supported(env);
        if (this.suspected && !this.held) return this.relock(C);
        return this.output(C);
      }
      this.run.length = 0; // the model explains this observation again: whatever disagreed was not a change
      this.suspected = false;
    }

    push(this.obsPeriods, P, this.cfg.refineWindow);
    if (this.period === null) {
      this.period = mean(this.obsPeriods);
      this.origin = A;
    }

    // Period: refine around the current model, then average the recent refinements (long lags weigh more).
    const seed = this.period;
    const ref = refinePeriod(env, seed);
    if (ref && ref.quality >= this.cfg.minRefineQuality && Math.abs(ref.periodFrames / seed - 1) <= this.cfg.maxRefineJumpFrac) {
      push(this.refined, { p: ref.periodFrames, w: ref.lagBeats * ref.quality }, this.cfg.refineWindow);
      this.lastLag = ref.lagBeats;
    }
    if (this.refined.length) {
      let sw = 0;
      let sp = 0;
      for (const r of this.refined) {
        sw += r.w;
        sp += r.w * r.p;
      }
      this.period = sp / sw;
    } else {
      this.period = mean(this.obsPeriods);
    }
    push(this.anchors, { frame: A, w: C }, this.cfg.windowObservations);
    this.updatePhase(A);

    this.stdErr = this.refined.length >= 3 ? std(this.refined.map((r) => r.p)) : null;
    if (
      this.lock === 'searching' &&
      this.refined.length >= this.cfg.lockMinRefines &&
      this.lastLag >= this.cfg.lockMinLagBeats &&
      this.stdErr !== null &&
      this.stdErr / this.period <= this.cfg.lockRelStd
    ) {
      this.lock = 'locked';
    }
    return this.output(C);
  }

  /**
   * Phase: project every stored anchor onto the current model's beat nearest the newest observation, take the
   * circular centre of those offsets (so a cluster near ±period/2 is not split by the wrap), then the weighted
   * mean of the inliers around their median. No inliers → keep the model's phase.
   */
  private updatePhase(newest: number): void {
    const period = this.period!;
    const phaseRef = this.live === null ? newest : this.live + Math.round((newest - this.live) / period) * period;
    const raw = this.anchors.map((a) => wrap(a.frame - phaseRef, period));
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < raw.length; i++) {
      const th = (2 * Math.PI * raw[i]!) / period;
      cx += this.anchors[i]!.w * Math.cos(th);
      cy += this.anchors[i]!.w * Math.sin(th);
    }
    const centre = cx * cx + cy * cy > 1e-12 ? (Math.atan2(cy, cx) * period) / (2 * Math.PI) : 0;
    const offs = raw.map((o) => centre + wrap(o - centre, period));
    const med = median(offs);
    const tol = this.cfg.inlierSeconds * this.frameRate;
    // Two clusters of anchors (the kick and an off-beat element) can carry about the same weight, and the median
    // then hops between them. So the model keeps following the cluster around its previous phase (offset 0 here)
    // until another cluster outweighs it by `phaseSwitchRatio`.
    let wPrev = 0;
    let wMed = 0;
    for (let i = 0; i < offs.length; i++) {
      if (Math.abs(raw[i]!) <= tol) wPrev += this.anchors[i]!.w;
      if (Math.abs(offs[i]! - med) <= tol) wMed += this.anchors[i]!.w;
    }
    const followPrev = this.live !== null && wPrev > 0 && wMed <= this.cfg.phaseSwitchRatio * wPrev;
    const values = followPrev ? raw : offs;
    const around = followPrev ? 0 : med;
    let sw = 0;
    let so = 0;
    for (let i = 0; i < values.length; i++) {
      if (Math.abs(values[i]! - around) > tol) continue;
      sw += this.anchors[i]!.w;
      so += this.anchors[i]!.w * values[i]!;
    }
    this.live = phaseRef + (sw > 0 ? so / sw : 0);
    // Express it on the lattice of the first observation so the beat identity (and with it the
    // downbeat offset) does not slide as time passes.
    const kRef = Math.round((this.live - this.origin!) / period);
    this.anchor = this.live - kRef * period;
  }

  /** Does this observation's period disagree with the model's? */
  private disagrees(P: number): boolean {
    return Math.abs(P / this.period! - 1) > this.cfg.changePeriodFrac;
  }

  /** Add a disagreeing observation to the run; one that does not fit the run starts a new run. */
  private collect(o: RunObservation): void {
    const run = this.run;
    if (run.length) {
      const pMed = median(run.map((r) => r.p));
      const fits =
        Math.abs(o.p / pMed - 1) <= this.cfg.runPeriodFrac &&
        Math.abs(wrap(o.a - run[run.length - 1]!.a, pMed)) <= this.cfg.runPhaseSeconds * this.frameRate;
      if (!fits) run.length = 0;
    }
    run.push(o);
    if (run.length > 2 * this.cfg.changeObservationsLocked) run.shift();
  }

  /** Does the recent envelope carry clearly more onset energy on the run's beats than on the model's beats? */
  private supported(env: EnvelopeView): boolean {
    const run = this.run;
    const pRun = median(run.map((r) => r.p));
    const aRun = run[run.length - 1]!.a;
    const n = this.cfg.supportBeats;
    const last = env.lastFrame;
    const span = Math.ceil(n * Math.max(pRun, this.period!)) + 3;
    const seg = env.read(last - span, last);
    if (!seg) return false;
    const base = last - span;
    // Mean of the envelope's local maximum (±1 frame: the beats are fractional) over the beats going back from x0.
    const energy = (x0: number, p: number): number => {
      let sum = 0;
      let cnt = 0;
      for (let k = 0; k < n; k++) {
        const i = Math.round(x0 - k * p) - base;
        if (i < 1 || i >= seg.length - 1) continue;
        sum += Math.max(seg[i - 1]!, seg[i]!, seg[i + 1]!);
        cnt++;
      }
      return cnt >= n / 2 ? sum / cnt : NaN;
    };
    const modelBeat = this.live! + Math.round((aRun - this.live!) / this.period!) * this.period!;
    const sRun = energy(aRun, pRun);
    const sModel = energy(modelBeat, this.period!);
    if (!(sRun >= 0) || !(sModel >= 0)) {
      this.unsupported++; // too few of the beats fall inside the history: no evidence either way
      return false;
    }
    this.lastSupport = sModel > 0 ? sRun / sModel : sRun > 0 ? Infinity : 0;
    const ok = sRun > 0 && sRun >= this.cfg.supportRatio * sModel;
    if (!ok) this.unsupported++;
    return ok;
  }

  /** The run is a confirmed change: restart the model from it, once. The refined periods and the lock belong to
   *  the old material and are dropped; the new model has to earn its lock like a fresh one. */
  private relock(confidence: number): TrackerOutput {
    const run = this.run;
    this.period = median(run.map((r) => r.p));
    this.origin = run[run.length - 1]!.a;
    this.live = null;
    this.anchor = null;
    this.anchors.length = 0;
    for (const r of run) push(this.anchors, { frame: r.a, w: r.w }, this.cfg.windowObservations);
    this.obsPeriods.length = 0;
    for (const r of run) push(this.obsPeriods, r.p, this.cfg.refineWindow);
    this.refined.length = 0;
    this.lastLag = 0;
    this.stdErr = null;
    this.lock = 'searching';
    this.run.length = 0;
    this.suspected = false;
    this.relocks++;
    this.updatePhase(this.origin);
    return this.output(confidence, true);
  }

  reset(): void {
    this.period = null;
    this.origin = null;
    this.anchor = null;
    this.live = null;
    this.lock = 'searching';
    this.anchors.length = 0;
    this.obsPeriods.length = 0;
    this.refined.length = 0;
    this.run.length = 0;
    this.suspected = false;
    this.lastLag = 0;
    this.stdErr = null;
    this.ignored = 0;
    this.rejected = 0;
    this.relocks = 0;
    this.unsupported = 0;
    this.lastSupport = 0;
  }

  private output(confidence: number, relocked = false): TrackerOutput {
    return {
      lock: this.lock,
      periodFrames: this.period,
      anchorFrame: this.anchor,
      relocked,
      changeSuspected: this.changeSuspected,
      periodStdErr: this.stdErr,
      confidence,
    };
  }
}

function push<T>(arr: T[], v: T, max: number): void {
  arr.push(v);
  if (arr.length > max) arr.shift();
}

function mean(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function std(xs: number[]): number {
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return Math.sqrt(s / xs.length);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
}

/** `x` wrapped into [-period/2, period/2). */
function wrap(x: number, period: number): number {
  return x - Math.round(x / period) * period;
}
