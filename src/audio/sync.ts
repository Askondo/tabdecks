import {
  DEFAULT_PLL,
  initPllState,
  phaseSnapOffset,
  pllStep,
  type GridSnapshot,
  type PllConfig,
  type PllState,
} from '@/dsp/pll';
import type { DeckId } from '@/messaging/protocol';
import type { TempoHint } from './beatgrid';
import type { DeckTransport } from './transport';

/** One tick of loop telemetry for a slaved deck — drives the SyncScope panel. */
export interface SyncDiag {
  /** Recorded (grid) BPMs of master and this deck. */
  masterBpm: number;
  deckBpm: number;
  /** Tempo ratio (audible master BPM / deck BPM) before phase correction. */
  ratio: number;
  /** Phase error master−deck in beats; NaN while coasting (no correction). */
  errorBeats: number;
  /** Loop-filter state this tick (low-passed error, integral accumulator). */
  errLp: number;
  integral: number;
  /** Rate the PLL commanded this tick vs the rate actually playing (lags). */
  commandedRate: number;
  actualRate: number;
  /** Grid anchors (abs samples) — jumps here are step disturbances. */
  masterAnchor: number;
  deckAnchor: number;
  /** Deck grid confidence (0..1). */
  confidence: number;
  /** What the slave's detector knows that its frozen grid does not: a refined tempo (re-SYNC to apply it) or a
   *  confirmed tempo/phase change (release SYNC to apply it). The grid never moves under the loop. */
  tempoHint: TempoHint;
  /** The same for the master deck, which is frozen too while a slave chases it ('none' under a Link master). */
  masterTempoHint: TempoHint;
  /** In a rhythmical gap (drop/breakdown) — loop coasting. */
  inGap: boolean;
  /** True when the loop held rate this tick instead of correcting. */
  coasting: boolean;
}

export interface SyncStatus {
  /** Decks currently slaved to the master grid. */
  engaged: Record<DeckId, boolean>;
  /** Which deck (or 'link') provides the master grid. */
  master: DeckId | 'link';
  /** Per-deck phase error in beats (NaN when not engaged / no grid). */
  error: Record<DeckId, number>;
  /** Per-deck loop telemetry (null when not an engaged slave). */
  diag: Record<DeckId, SyncDiag | null>;
}

/** Provides the master beat grid + playhead the slaves chase. */
export interface MasterClock {
  /** Master grid in absolute samples of the master timeline, or null. */
  grid(): GridSnapshot | null;
  /** Master playhead position (abs samples) and audible rate, extrapolated to
   *  `ctxNow` (AudioContext time) so it's aligned with the slave's position. */
  position(ctxNow: number): { pos: number; rate: number } | null;
}

/**
 * Continuous tempo+phase lock. On each transport status tick the engine reads
 * the master clock and every engaged deck, computes a corrected rate via the
 * PLL, and writes it back through the deck transport. Disengages a deck (and
 * restores rate 1) when its grid confidence is too low to trust.
 *
 * Works deck-to-deck with no external dependency; for Ableton Link the master
 * clock is swapped for a Link-backed implementation (T4) — nothing else changes.
 */
export class SyncEngine {
  private engaged: Record<DeckId, boolean> = { A: false, B: false };
  private master: DeckId | 'link' = 'A';
  private error: Record<DeckId, number> = { A: NaN, B: NaN };
  private diag: Record<DeckId, SyncDiag | null> = { A: null, B: null };
  private masterClock: MasterClock | null = null;
  /** The external (Link) clock, stored independent of the current master so
   *  Link-master works regardless of enable/connect/select order. */
  private externalClock: MasterClock | null = null;
  /** Per-deck PI loop-filter state. Reset on (dis)engage and after a phase snap. */
  private pll: Record<DeckId, PllState> = { A: initPllState(), B: initPllState() };

  /** Reset the loop filter (e.g. after a hard phase-snap, so the integral
   *  doesn't kick from the pre-snap error). */
  resetLoop(deck: DeckId): void {
    this.pll[deck] = initPllState();
  }

  /** Freeze a deck's grid (no detection anchor/BPM re-snaps) whenever it takes
   *  part in an active sync, so detection can't shift a phase the loop depends on:
   *   - an engaged **slave** (the PLL owns its phase); under a Link master both
   *     engaged decks are slaves;
   *   - the **master deck** while a slave is chasing it — otherwise the master's
   *     own re-detection snaps its anchor and the slave chases that phase jump. */
  private applyHolds(): void {
    for (const deck of ['A', 'B'] as DeckId[]) {
      const other: DeckId = deck === 'A' ? 'B' : 'A';
      const isSlave = this.engaged[deck] && this.master !== deck;
      const isChasedMaster = this.master === deck && this.engaged[other];
      this.transports[deck].grid.setSyncHold(isSlave || isChasedMaster);
    }
  }

  onChange: (() => void) | null = null;

  constructor(
    private readonly sampleRate: number,
    private readonly transports: Record<DeckId, DeckTransport>,
    private cfg: PllConfig = { ...DEFAULT_PLL },
  ) {}

  /** Max varispeed deviation from 1.0 the PLL may apply (0.02–0.5). */
  setMaxDev(maxDev: number): void {
    this.cfg = { ...this.cfg, maxDev: Math.min(0.5, Math.max(0.02, maxDev)) };
  }

  get status(): SyncStatus {
    return {
      engaged: { ...this.engaged },
      master: this.master,
      error: { ...this.error },
      diag: { A: this.diag.A, B: this.diag.B },
    };
  }

  /** Deck master clock: the chosen deck's grid + playhead in its own timeline. */
  private deckMasterClock(deck: DeckId): MasterClock {
    const t = this.transports[deck];
    return {
      grid: () => {
        const g = t.grid.state;
        return g.bpm !== null && g.anchor !== null ? { bpm: g.bpm, anchor: g.anchor } : null;
      },
      position: (ctxNow: number) => {
        const s = t.status;
        if (!s) return null;
        // Extrapolate to NOW so master and slave are sampled at the same instant
        // (raw snapshots arrive ~50 ms apart, which lands as phase-error noise).
        const pos = t.currentPos(ctxNow);
        if (pos === null) return null;
        // Audible rate: live is always 1×; a paused deck is 0; otherwise the
        // smoothed actual rate (not the commanded target) so the ratio is true.
        const rate = s.mode === 'live' ? 1 : s.playing ? s.actualRate : 0;
        return { pos, rate };
      },
    };
  }

  setMaster(master: DeckId | 'link'): void {
    this.master = master;
    this.masterClock = master === 'link' ? this.externalClock : this.deckMasterClock(master);
    this.applyHolds();
    this.onChange?.();
  }

  /** Install the external master clock (Ableton Link). Stored unconditionally so
   *  selecting Link as master later (or it connecting later) still picks it up. */
  setExternalClock(clock: MasterClock | null): void {
    this.externalClock = clock;
    if (this.master === 'link') this.masterClock = clock;
  }

  setEngaged(deck: DeckId, on: boolean): void {
    this.engaged[deck] = on;
    this.resetLoop(deck);
    if (!on) {
      this.transports[deck].setRate(1);
      this.error[deck] = NaN;
      this.diag[deck] = null;
    } else if (this.master !== 'link' && this.master === deck) {
      // A deck can't be its own master — fall back to the other deck.
      this.setMaster(deck === 'A' ? 'B' : 'A');
    }
    // Pre-set base rate for newly engaged slave decks so tempo matches
    // from the first tick rather than ramping up slowly from 1.0.
    if (on && this.master !== deck) {
      const masterGrid = this.masterClock?.grid();
      const deckBpm = this.transports[deck].grid.state.bpm;
      if (masterGrid && deckBpm !== null) {
        // Pre-set to the tempo-match ratio (not 1 ± maxDev — that would cap the
        // deck below the master tempo). Bounded only by the transport range.
        const ratio = masterGrid.bpm / deckBpm;
        this.transports[deck].setRate(Math.min(2, Math.max(0.5, ratio)));
      }
    }
    this.applyHolds();
    this.onChange?.();
  }

  isEngaged(deck: DeckId): boolean {
    return this.engaged[deck];
  }

  /** Called once per transport status tick (~20 Hz). `ctxNow` is the current
   *  AudioContext time — master and slave positions are extrapolated to it so
   *  they're sampled at the same instant rather than from ~50 ms-skewed snapshots. */
  update(ctxNow: number): void {
    this.masterClock =
      this.master === 'link' ? this.externalClock : this.deckMasterClock(this.master);
    const masterGrid = this.masterClock?.grid();
    const masterState = this.masterClock?.position(ctxNow);
    if (!masterGrid || !masterState) return;
    const masterTempoHint: TempoHint =
      this.master === 'link' ? 'none' : this.transports[this.master].grid.state.tempoHint;

    for (const deck of ['A', 'B'] as DeckId[]) {
      if (!this.engaged[deck] || deck === this.master) {
        this.diag[deck] = null;
        continue;
      }
      const t = this.transports[deck];
      const g = t.grid.state;
      const s = t.status;
      if (g.bpm === null || g.anchor === null || !s) {
        this.diag[deck] = null;
        continue;
      }

      const pll = this.pll[deck];
      // Ratio is meaningful even while coasting, so the scope shows a continuous
      // baseline: audible master tempo / this deck's recorded tempo.
      const ratio = (masterGrid.bpm * masterState.rate) / g.bpm;
      const baseDiag = {
        masterBpm: masterGrid.bpm,
        deckBpm: g.bpm,
        ratio,
        errLp: pll.errLp,
        integral: pll.integral,
        commandedRate: s.rate,
        actualRate: s.actualRate,
        masterAnchor: masterGrid.anchor,
        deckAnchor: g.anchor,
        confidence: g.confidence,
        tempoHint: g.tempoHint,
        masterTempoHint,
      };

      // Trust gate: on weak grids, coast if BPM was previously locked (gap/drop),
      // or release to 1× if the grid never had a confident lock.
      if (g.source === 'auto' && g.confidence < 0.25) {
        if (g.everLocked) {
          this.error[deck] = NaN; // hold current rate through transient low confidence
        } else {
          t.setRate(1);
          this.resetLoop(deck);
          this.error[deck] = NaN;
        }
        this.diag[deck] = { ...baseDiag, errLp: pll.errLp, integral: pll.integral, errorBeats: NaN, inGap: t.inGapNow(), coasting: true };
        continue;
      }

      // Coast through a rhythmical gap (drop/breakdown): hold the current rate
      // and freeze the integral so the loop doesn't chase a vanished beat — the
      // grids stay aligned and it resumes cleanly on the other side.
      if (t.inGapNow()) {
        this.diag[deck] = { ...baseDiag, errorBeats: NaN, inGap: true, coasting: true };
        continue;
      }

      const deckPos = t.currentPos(ctxNow) ?? s.readPos;
      const out = pllStep(
        this.pll[deck],
        {
          masterGrid,
          masterPos: masterState.pos,
          masterRate: masterState.rate,
          deckGrid: { bpm: g.bpm, anchor: g.anchor },
          deckPos,
          sampleRate: this.sampleRate,
        },
        this.cfg,
      );
      t.setRate(out.rate);
      this.error[deck] = out.errorBeats;
      this.diag[deck] = {
        ...baseDiag,
        ratio: out.ratio,
        errorBeats: out.errorBeats,
        errLp: pll.errLp,
        integral: pll.integral,
        commandedRate: out.rate,
        inGap: false,
        coasting: false,
      };
    }
  }

  /**
   * Absolute sample position to seek the deck to so its phase snaps to the
   * master's now (hard phase-match), or null if grids aren't both available or
   * the deck is the master. The continuous PLL then holds the lock.
   *
   * Aligns the nearest **downbeat** (bar) when both decks have a detected
   * `downbeatOffset` — so the "1"s line up, not just any beat — taking the
   * shortest direction (≤ half a bar). Falls back to nearest-**beat** alignment
   * when the downbeat is unknown (e.g. Link master, or phrase not yet detected).
   * If the auto downbeat is wrong, the ±1-beat beat-jump corrects it by hand.
   */
  phaseSnapTarget(deck: DeckId, ctxNow: number): number | null {
    if (this.master !== 'link' && deck === this.master) return null;
    if (this.master !== 'link') this.masterClock = this.deckMasterClock(this.master);
    const masterGrid = this.masterClock?.grid();
    const masterState = this.masterClock?.position(ctxNow);
    const t = this.transports[deck];
    const g = t.grid.state;
    const s = t.status;
    if (!masterGrid || !masterState || g.bpm === null || g.anchor === null || !s) return null;

    const deckPos = t.currentPos(ctxNow) ?? s.readPos;
    const deckPeriod = (60 / g.bpm) * this.sampleRate;
    const masterPeriod = (60 / masterGrid.bpm) * this.sampleRate;
    const mod1 = (x: number) => ((x % 1) + 1) % 1;

    // Bar-align when both downbeats are known (master must be a deck).
    const BEATS_PER_BAR = 4;
    const masterDownbeat =
      this.master !== 'link' ? this.transports[this.master].grid.state.downbeatOffset : null;
    const deckDownbeat = g.downbeatOffset;

    let alignLen: number;
    let snapOffset: number;
    if (masterDownbeat !== null && deckDownbeat !== null) {
      // Phase within the bar (fraction 0..1), measured from each grid's downbeat.
      const masterBeat = (masterState.pos - masterGrid.anchor) / masterPeriod;
      const deckBeat = (deckPos - g.anchor) / deckPeriod;
      const masterBarPhase = mod1((masterBeat - masterDownbeat) / BEATS_PER_BAR);
      const deckBarPhase = mod1((deckBeat - deckDownbeat) / BEATS_PER_BAR);
      alignLen = deckPeriod * BEATS_PER_BAR; // one bar
      snapOffset = phaseSnapOffset(masterBarPhase, deckBarPhase, alignLen);
    } else {
      const masterPhase = mod1((masterState.pos - masterGrid.anchor) / masterPeriod);
      const deckPhase = mod1((deckPos - g.anchor) / deckPeriod);
      alignLen = deckPeriod; // one beat
      snapOffset = phaseSnapOffset(masterPhase, deckPhase, alignLen);
    }

    let snapTarget = deckPos + snapOffset;
    // In live mode can't seek past the write head; step back one alignment unit.
    while (s.mode === 'live' && snapTarget > s.written) snapTarget -= alignLen;
    return snapTarget;
  }
}
