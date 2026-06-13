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
import type { DeckTransport } from './transport';

export interface SyncStatus {
  /** Decks currently slaved to the master grid. */
  engaged: Record<DeckId, boolean>;
  /** Which deck (or 'link') provides the master grid. */
  master: DeckId | 'link';
  /** Per-deck phase error in beats (NaN when not engaged / no grid). */
  error: Record<DeckId, number>;
}

/** Provides the master beat grid + playhead the slaves chase. */
export interface MasterClock {
  /** Master grid in absolute samples of the master timeline, or null. */
  grid(): GridSnapshot | null;
  /** Master playhead position (abs samples) and current rate. */
  position(): { pos: number; rate: number } | null;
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
      position: () => {
        const s = t.status;
        if (!s) return null;
        const pos = s.mode === 'live' ? s.written : s.readPos;
        const rate = s.mode === 'live' ? 1 : s.playing ? s.rate : 0;
        return { pos, rate };
      },
    };
  }

  setMaster(master: DeckId | 'link'): void {
    this.master = master;
    this.masterClock = master === 'link' ? this.externalClock : this.deckMasterClock(master);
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
        const ratio = masterGrid.bpm / deckBpm;
        const lo = 1 - this.cfg.maxDev;
        const hi = 1 + this.cfg.maxDev;
        this.transports[deck].setRate(Math.min(hi, Math.max(lo, ratio)));
      }
    }
    this.onChange?.();
  }

  isEngaged(deck: DeckId): boolean {
    return this.engaged[deck];
  }

  /** Called once per transport status tick (~20 Hz). */
  update(): void {
    this.masterClock =
      this.master === 'link' ? this.externalClock : this.deckMasterClock(this.master);
    const masterGrid = this.masterClock?.grid();
    const masterState = this.masterClock?.position();
    if (!masterGrid || !masterState) return;

    for (const deck of ['A', 'B'] as DeckId[]) {
      if (!this.engaged[deck] || deck === this.master) continue;
      const t = this.transports[deck];
      const g = t.grid.state;
      const s = t.status;
      if (g.bpm === null || g.anchor === null || !s) continue;

      // Trust gate: on weak grids, coast if BPM was previously locked (gap/drop),
      // or release to 1× if the grid never had a confident lock.
      if (g.source === 'auto' && g.confidence < 0.25) {
        if (g.bpmLocked) {
          this.error[deck] = NaN; // hold current rate through transient low confidence
        } else {
          t.setRate(1);
          this.resetLoop(deck);
          this.error[deck] = NaN;
        }
        continue;
      }

      // Coast through a rhythmical gap (drop/breakdown): hold the current rate
      // and freeze the integral so the loop doesn't chase a vanished beat — the
      // grids stay aligned and it resumes cleanly on the other side.
      if (t.inGapNow()) continue;

      const deckPos = s.readPos;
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
    }
  }

  /**
   * Absolute sample position to seek the deck to so its beat phase snaps to the
   * master's now (hard phase-match), or null if grids aren't both available or
   * the deck is the master. The continuous PLL then holds the lock.
   */
  phaseSnapTarget(deck: DeckId): number | null {
    if (this.master !== 'link' && deck === this.master) return null;
    if (this.master !== 'link') this.masterClock = this.deckMasterClock(this.master);
    const masterGrid = this.masterClock?.grid();
    const masterState = this.masterClock?.position();
    const t = this.transports[deck];
    const g = t.grid.state;
    const s = t.status;
    if (!masterGrid || !masterState || g.bpm === null || g.anchor === null || !s) return null;

    const deckPos = s.readPos;
    const deckPeriod = (60 / g.bpm) * this.sampleRate;
    const masterPeriod = (60 / masterGrid.bpm) * this.sampleRate;
    const masterPhase = (((masterState.pos - masterGrid.anchor) / masterPeriod) % 1 + 1) % 1;
    const deckPhase = (((deckPos - g.anchor) / deckPeriod) % 1 + 1) % 1;
    const snapOffset = phaseSnapOffset(masterPhase, deckPhase, deckPeriod);
    const snapTarget = deckPos + snapOffset;
    // In live mode can't seek past the write head; go back one beat period instead.
    if (s.mode === 'live' && snapTarget > s.written) {
      return snapTarget - deckPeriod;
    }
    return snapTarget;
  }
}
