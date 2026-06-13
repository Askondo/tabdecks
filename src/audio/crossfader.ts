import { equalPowerPair } from '@/dsp/curves';
import { rampAt, rampTo } from './ramps';
import type { DeckId } from '@/messaging/protocol';

/** Crossfader channel assign: which side of the fader a deck responds to.
 *  'thru' = always on, unaffected by the fader. */
export type XfAssign = 'A' | 'thru' | 'B';

/** Equal-power crossfader driving the two decks' xfade gain nodes, with a
 *  per-deck channel assign (A / Thru / B). */
export class Crossfader {
  private pos = 0.5;
  private assign: Record<DeckId, XfAssign> = { A: 'A', B: 'B' };

  constructor(
    private readonly ctx: AudioContext,
    private readonly gainA: AudioParam,
    private readonly gainB: AudioParam,
  ) {
    this.set(0.5);
  }

  /** A deck's gain for crossfader position x, honoring its assign. */
  private gainFor(deck: DeckId, x: number): number {
    const [a, b] = equalPowerPair(x); // a = A-side, b = B-side
    const mode = this.assign[deck];
    return mode === 'thru' ? 1 : mode === 'A' ? a : b;
  }

  /** x ∈ [0,1]: 0 = full A, 1 = full B (for decks assigned to those sides). */
  set(x: number): void {
    this.pos = x;
    rampTo(this.ctx, this.gainA, this.gainFor('A', x));
    rampTo(this.ctx, this.gainB, this.gainFor('B', x));
  }

  /** Assign a deck to a crossfader side (or thru). Re-applies at the current pos. */
  setAssign(deck: DeckId, mode: XfAssign): void {
    this.assign[deck] = mode;
    this.set(this.pos);
  }

  getAssign(deck: DeckId): XfAssign {
    return this.assign[deck];
  }

  /** Instant cut to a side, optionally scheduled at a context time (quantized).
   *  Fast τ — a cut, not a fade. Assigns are honored (a thru deck stays on). */
  cut(x: 0 | 1, atTime?: number): void {
    this.pos = x;
    const tau = 0.003;
    const gA = this.gainFor('A', x);
    const gB = this.gainFor('B', x);
    if (atTime === undefined) {
      rampTo(this.ctx, this.gainA, gA, tau);
      rampTo(this.ctx, this.gainB, gB, tau);
    } else {
      rampAt(this.ctx, this.gainA, gA, atTime, tau);
      rampAt(this.ctx, this.gainB, gB, atTime, tau);
    }
  }

  get position(): number {
    return this.pos;
  }
}
