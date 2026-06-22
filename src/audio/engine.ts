import { captureTabAudio } from './capture';
import { Crossfader, type XfAssign } from './crossfader';
import { Deck } from './deck';
import { MasterBus } from './master';
import { DeckTransport, TRANSPORT_WORKLET_URL, type BandLevels, type GridDiag } from './transport';
import { SyncEngine, type SyncStatus } from './sync';
import { LinkClient, type LinkState } from './link-client';
import { Routing, type RoutingState } from './routing';
import { getFxDescriptor } from './fx/registry';
import type { BeatGridState } from './beatgrid';
import type { EqBand } from './eq';
import type { TransportStatus } from '@/dsp/transport-dsp';
import type { DeckId } from '@/messaging/protocol';

export interface EngineEvents {
  /** A guarded engine method threw — audio keeps running, UI should surface it. */
  engineError: { context: string; error: unknown };
  /** Deck status/title changed. */
  deckChanged: { deck: DeckId };
  /** AudioContext state changed (suspended/running). */
  contextState: { state: AudioContextState };
  /** ~20 Hz transport snapshot from a deck's worklet. */
  transportStatus: { deck: DeckId; status: TransportStatus };
  /** Deck beat grid changed (detection update, tap, override, nudge). */
  gridChanged: { deck: DeckId; grid: BeatGridState };
  /** Raw tempo-detection sample (pre-grid) for the diagnostics scope. */
  gridEstimate: { deck: DeckId; diag: GridDiag };
  /** Sync engagement / master / phase-error changed. */
  syncChanged: { status: SyncStatus };
  /** Ableton Link bridge / session state changed. */
  linkChanged: { state: LinkState };
  /** Output routing / PFL state changed. */
  routingChanged: { state: RoutingState };
}

export interface QuantizeActions {
  /** brake + stutter triggers */
  gestures: boolean;
  /** cue jumps, beat jumps, play/pause, track restart */
  transport: boolean;
  /** FX bypass/enable */
  fx: boolean;
  /** crossfader cut buttons */
  cuts: boolean;
}

type EventName = keyof EngineEvents;
type Listener<E extends EventName> = (payload: EngineEvents[E]) => void;

/**
 * Owns the whole audio graph. Fully UI-independent: every public method is
 * guarded — exceptions are caught, logged, and emitted as `engineError`,
 * never rethrown into callers. A crashed knob must never kill audio.
 */
export class AudioEngine {
  readonly ctx: AudioContext;
  readonly master: MasterBus;
  // Built in init() — the transport worklet module must load first.
  decks!: Record<DeckId, Deck>;
  crossfader!: Crossfader;
  sync!: SyncEngine;
  link!: LinkClient;
  routing!: Routing;

  private listeners = new Map<EventName, Set<Listener<EventName>>>();

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
    this.master = new MasterBus(this.ctx);
    this.ctx.addEventListener('statechange', () =>
      this.emit('contextState', { state: this.ctx.state }),
    );
  }

  /** Loads the transport worklet and builds the deck graph. Must complete
   *  before any other method is called (mixer main.ts awaits it pre-mount). */
  async init(): Promise<void> {
    await this.ctx.audioWorklet.addModule(chrome.runtime.getURL(TRANSPORT_WORKLET_URL));
    this.decks = {
      A: new Deck('A', this.ctx, new DeckTransport(this.ctx)),
      B: new Deck('B', this.ctx, new DeckTransport(this.ctx)),
    };
    for (const deck of Object.values(this.decks)) {
      deck.xfade.connect(this.master.input);
      deck.onStateChange = () => this.emit('deckChanged', { deck: deck.id });
      deck.transport.onError = (message) =>
        this.emit('engineError', {
          context: `transport(${deck.id}) latched to passthrough`,
          error: message,
        });
      deck.transport.onStatus = (status) => {
        this.emit('transportStatus', { deck: deck.id, status });
        // One sync tick per status cadence; deck A's tick drives the loop so
        // the PLL runs at a steady ~20 Hz regardless of which decks report.
        if (deck.id === 'A') {
          this.sync.update(this.ctx.currentTime);
          this.emit('syncChanged', { status: this.sync.status });
          // Bidirectional tempo: when TabDecks leads (a deck is master) and
          // Link is connected, push the master deck's BPM into the session.
          const master = this.sync.status.master;
          if (master !== 'link' && this.link.connected) {
            const g = this.decks[master].transport.grid.state;
            if (g.bpm !== null) this.link.setTempo(g.bpm);
          }
        }
      };
      deck.transport.grid.onChange = () =>
        this.emit('gridChanged', { deck: deck.id, grid: deck.transport.grid.state });
      deck.transport.onEstimate = (diag) => this.emit('gridEstimate', { deck: deck.id, diag });
    }
    this.crossfader = new Crossfader(
      this.ctx,
      this.decks.A.xfade.gain,
      this.decks.B.xfade.gain,
    );
    this.sync = new SyncEngine(this.ctx.sampleRate, {
      A: this.decks.A.transport,
      B: this.decks.B.transport,
    });
    this.sync.onChange = () => this.emit('syncChanged', { status: this.sync.status });

    this.link = new LinkClient(this.ctx);
    this.link.onChange = (state) => {
      // Feed Link's master clock into sync while it's the selected master.
      this.sync.setExternalClock(this.link.connected ? this.link.masterClock() : null);
      this.emit('linkChanged', { state });
    };

    this.routing = new Routing(this.ctx, this.decks);
    this.routing.onChange = (state) => this.emit('routingChanged', { state });
  }

  // ── Capture ────────────────────────────────────────────────────────────

  /** Capture a tab onto a deck. Rejects (with deck state set) on failure. */
  async captureToDeck(deck: DeckId, targetTabId: number, title: string): Promise<void> {
    try {
      const stream = await captureTabAudio(targetTabId);
      this.decks[deck].attach(stream, title);
    } catch (error) {
      this.decks[deck].setState({ status: 'error', title, error: String(error) });
      this.emit('engineError', { context: `captureToDeck(${deck})`, error });
      throw error;
    }
  }

  // ── Guarded controls ───────────────────────────────────────────────────

  setTrim(deck: DeckId, v: number): void {
    this.guard('setTrim', () => this.decks[deck].setTrim(v));
  }

  setFader(deck: DeckId, x: number): void {
    this.guard('setFader', () => this.decks[deck].setFader(x));
  }

  setEq(deck: DeckId, band: EqBand, v: number): void {
    this.guard('setEq', () => this.decks[deck].eq.setBand(band, v));
  }

  setEqKill(deck: DeckId, band: EqBand, on: boolean): void {
    this.guard('setEqKill', () => this.decks[deck].eq.setKill(band, on));
  }

  // ── Quantization ───────────────────────────────────────────────────────

  /** Global quantize config. `actions` gate which categories snap to the grid. */
  readonly quantize = {
    enabled: false,
    quantumBeats: 1,
    actions: { gestures: true, transport: true, fx: true, cuts: true } as QuantizeActions,
  };

  setQuantize(enabled: boolean, quantumBeats?: number): void {
    this.quantize.enabled = enabled;
    if (quantumBeats !== undefined) this.quantize.quantumBeats = quantumBeats;
    if (!enabled) {
      for (const deck of Object.values(this.decks)) deck.transport.cancelScheduled();
    }
  }

  setQuantizeAction(action: keyof QuantizeActions, on: boolean): void {
    this.quantize.actions[action] = on;
  }

  /** Next quantum boundary for a deck for a given action category, or null when
   *  quantize is off, the action category is disabled, or there's no grid. */
  private boundaryFor(
    deck: DeckId,
    action: keyof QuantizeActions,
  ): { at: number; domain: 'written' | 'readPos' } | null {
    if (!this.quantize.enabled || !this.quantize.actions[action]) return null;
    const t = this.decks[deck].transport;
    const status = t.status;
    if (!status) return null;
    // Playing decks quantize on their playhead; live or paused decks on the
    // wall clock (a paused playhead would never cross a readPos boundary).
    const onPlayhead = status.mode !== 'live' && status.playing;
    // Extrapolate to the position NOW: the snapshot is up to ~50 ms stale, and
    // a stale pos can make nextBoundary return a just-passed beat that fires
    // immediately (late). currentPos uses the same clock selection as onPlayhead.
    const pos = t.currentPos(this.ctx.currentTime);
    if (pos === null) return null;
    const domain = onPlayhead ? 'readPos' : 'written';

    // While following Link, quantize to the shared Link beat (the deck grid only
    // approximately aligns to it via the PLL). Map "seconds to next Link
    // boundary" into the deck's clock at its current rate.
    if (this.sync.status.master === 'link' && this.sync.isEngaged(deck)) {
      const sec = this.link.secondsToNextBoundary(
        this.ctx.currentTime,
        this.quantize.quantumBeats,
      );
      if (sec !== null) {
        const rate = onPlayhead ? Math.max(0.05, status.rate) : 1;
        return { at: pos + sec * rate * this.ctx.sampleRate, domain };
      }
      // else fall through to the deck-grid boundary.
    }

    const at = t.grid.nextBoundary(pos, this.quantize.quantumBeats);
    return at === null ? null : { at, domain };
  }

  // ── Transport gestures ─────────────────────────────────────────────────

  brake(deck: DeckId, on: boolean): void {
    this.guard('brake', () => {
      const t = this.decks[deck].transport;
      if (!on) {
        t.cancelScheduled('brake'); // released before the boundary → never fire
        t.brake(false);
        return;
      }
      const b = this.boundaryFor(deck, 'gestures');
      if (b) t.scheduleAction(b.at, b.domain, { type: 'brake' });
      else t.brake(true);
    });
  }

  stutter(deck: DeckId, on: boolean, sliceMs: number): void {
    this.guard('stutter', () => {
      const t = this.decks[deck].transport;
      if (!on) {
        t.cancelScheduled('stutter');
        t.stutter(false, sliceMs);
        return;
      }
      const b = this.boundaryFor(deck, 'gestures');
      if (b) t.scheduleAction(b.at, b.domain, { type: 'stutter', sliceSeconds: sliceMs / 1000 });
      else t.stutter(true, sliceMs);
    });
  }

  setBrakeTime(deck: DeckId, seconds: number): void {
    this.guard('setBrakeTime', () => this.decks[deck].transport.setBrakeTime(seconds));
  }

  pauseDeck(deck: DeckId): void {
    this.guard('pauseDeck', () => {
      const b = this.boundaryFor(deck, 'transport');
      const t = this.decks[deck].transport;
      if (b) t.scheduleAction(b.at, b.domain, { type: 'pause' });
      else t.pause();
    });
  }

  playDeck(deck: DeckId): void {
    this.guard('playDeck', () => {
      const b = this.boundaryFor(deck, 'transport');
      const t = this.decks[deck].transport;
      if (b) t.scheduleAction(b.at, b.domain, { type: 'play' });
      else t.play();
    });
  }

  setRate(deck: DeckId, rate: number): void {
    this.guard('setRate', () => this.decks[deck].transport.setRate(rate));
  }

  /**
   * Seek/beat-jump. Quantized: the target snaps to its nearest beat and the
   * jump fires on the next quantum boundary with phase carry-over (lands in
   * phase, Ableton-launch style). Unquantized: free seek.
   */
  seekAbs(deck: DeckId, pos: number): void {
    this.guard('seekAbs', () => {
      const t = this.decks[deck].transport;
      const b = this.boundaryFor(deck, 'transport');
      if (b) {
        const target = t.grid.nearestBeat(pos) ?? pos;
        t.scheduleAction(b.at, b.domain, { type: 'seekAbs', target });
      } else {
        t.seekAbs(pos);
      }
    });
  }

  /** Waveform-click seek: always snaps to the nearest bar-1 (downbeat) and
   *  fires immediately — no quantize scheduling, no phase carry-over. */
  waveformSeek(deck: DeckId, pos: number): void {
    this.guard('waveformSeek', () => {
      const t = this.decks[deck].transport;
      const snap = t.grid.nearestBarStart(pos) ?? pos;
      t.seekAbs(snap);
    });
  }

  /** Increment (or decrement) the deck's BPM by 1. Always results in an integer
   *  BPM. If the deck is a sync slave, disengages sync first so the manual BPM
   *  takes effect without the PLL immediately fighting it. */
  incrementBpm(deck: DeckId, delta: 1 | -1): void {
    this.guard('incrementBpm', () => {
      if (this.sync.isEngaged(deck) && this.sync.status.master !== deck) {
        this.setSync(deck, false);
      }
      const grid = this.decks[deck].transport.grid;
      const next = Math.round(grid.state.bpm ?? 120) + delta;
      grid.setManualBpm(Math.max(30, Math.min(300, next)));
    });
  }

  jumpLive(deck: DeckId): void {
    this.guard('jumpLive', () => this.decks[deck].transport.jumpLive());
  }

  /** Jump the playhead by a whole number of beats (±). Integer-beat jumps keep
   *  the grid phase, so they don't fight the PLL while synced. */
  beatJump(deck: DeckId, beats: number): void {
    this.guard('beatJump', () => {
      const t = this.decks[deck].transport;
      const s = t.status;
      if (!s) return;
      const beatSamples = t.grid.beatSamples ?? this.ctx.sampleRate; // 1 s fallback w/o grid
      const pos = s.mode === 'live' ? s.written : s.readPos;
      t.seekAbs(pos + beats * beatSamples);
      if (this.sync.isEngaged(deck)) this.sync.resetLoop(deck);
    });
  }

  trackMark(deck: DeckId): void {
    this.guard('trackMark', () => this.decks[deck].transport.trackMark());
  }

  trackRestart(deck: DeckId): void {
    this.guard('trackRestart', () => {
      const b = this.boundaryFor(deck, 'transport');
      const t = this.decks[deck].transport;
      if (b) t.scheduleAction(b.at, b.domain, { type: 'trackRestart' });
      else t.trackRestart();
    });
  }

  trackExit(deck: DeckId): void {
    this.guard('trackExit', () => this.decks[deck].transport.trackExit());
  }

  /** Waveform peak lookup for the UI (absolute sample range). */
  peakBetween(deck: DeckId, fromAbs: number, toAbs: number): number {
    return this.decks[deck].transport.peaks.peakBetween(fromAbs, toAbs);
  }

  /** Per-bucket band energy (low/mid/high) over a range, for the color heat-map. */
  bandBetween(deck: DeckId, fromAbs: number, toAbs: number): BandLevels {
    return this.decks[deck].transport.bands.between(fromAbs, toAbs);
  }

  // ── Beat grid ──────────────────────────────────────────────────────────

  tapTempo(deck: DeckId): void {
    this.guard('tapTempo', () => {
      const t = this.decks[deck].transport;
      t.grid.tap(t.status?.written ?? 0);
    });
  }

  setManualBpm(deck: DeckId, bpm: number): void {
    this.guard('setManualBpm', () => this.decks[deck].transport.grid.setManualBpm(bpm));
  }

  clearManualBpm(deck: DeckId): void {
    this.guard('clearManualBpm', () => this.decks[deck].transport.grid.clearManual());
  }

  nudgeGrid(deck: DeckId, ms: number): void {
    this.guard('nudgeGrid', () => this.decks[deck].transport.grid.nudge(ms));
  }

  // ── Sync ───────────────────────────────────────────────────────────────

  /** Engaging sync on a live deck enters timeshift so its rate can be warped
   *  (the live edge can't be rate-shifted). */
  setSync(deck: DeckId, on: boolean): void {
    this.guard('setSync', () => {
      if (on && this.decks[deck].transport.status?.mode === 'live') {
        this.decks[deck].transport.pause();
        this.decks[deck].transport.play();
      }
      this.sync.setEngaged(deck, on);
      this.applyKeylock(deck);
      // Hard-snap the deck's phase to the master on engage so the beats line up
      // immediately; the continuous PLL then holds the lock.
      if (on) {
        const target = this.sync.phaseSnapTarget(deck, this.ctx.currentTime);
        if (target !== null) this.decks[deck].transport.seekAbs(target);
      }
    });
  }

  setSyncMaster(master: DeckId | 'link'): void {
    this.guard('setSyncMaster', () => {
      this.sync.setMaster(master);
      if (master === 'link') {
        this.sync.setExternalClock(this.link.connected ? this.link.masterClock() : null);
      }
      // Master change flips which decks follow Link → re-evaluate forced key-lock.
      this.applyKeylock('A');
      this.applyKeylock('B');
    });
  }

  // ── Ableton Link ─────────────────────────────────────────────────────────

  enableLink(): void {
    this.guard('enableLink', () => this.link.enable());
  }

  disableLink(): void {
    this.guard('disableLink', () => {
      this.link.disable();
      if (this.sync.status.master === 'link') this.sync.setMaster('A');
      // No longer following Link → restore each deck's user key-lock preference.
      this.applyKeylock('A');
      this.applyKeylock('B');
    });
  }

  // ── Routing ──────────────────────────────────────────────────────────────

  setPfl(deck: DeckId, on: boolean): void {
    this.guard('setPfl', () => this.routing.setPfl(deck, on));
  }

  async pickMasterDevice(): Promise<void> {
    await this.routing.pickMasterDevice();
  }

  async pickCueDevice(): Promise<void> {
    await this.routing.pickCueDevice();
  }

  /** Beatmatch: engage sync, set tempo ratio immediately, then align phase. */
  phaseSnap(deck: DeckId): void {
    this.guard('phaseSnap', () => {
      // Engage sync so the PLL holds the lock after this snap.
      if (!this.sync.isEngaged(deck)) {
        this.setSync(deck, true);
      }
      // Pre-set the base rate immediately so tempo matches before PLL converges.
      const masterId = this.sync.status.master;
      if (masterId !== 'link') {
        const masterBpm = this.decks[masterId as DeckId].transport.grid.state.bpm;
        const deckBpm   = this.decks[deck].transport.grid.state.bpm;
        if (masterBpm !== null && deckBpm !== null) {
          const ratio = Math.round(masterBpm) / Math.round(deckBpm);
          // Match tempo across the full varispeed range — not ±8 %, which would
          // leave faster/slower tracks permanently un-matched.
          this.decks[deck].transport.setRate(Math.min(2, Math.max(0.5, ratio)));
        }
      }
      // Phase align.
      const target = this.sync.phaseSnapTarget(deck, this.ctx.currentTime);
      if (target !== null) {
        this.decks[deck].transport.seekAbs(target);
        this.sync.resetLoop(deck);
      }
    });
  }

  setSyncMaxDev(maxDev: number): void {
    this.guard('setSyncMaxDev', () => this.sync.setMaxDev(maxDev));
  }

  /** The user's per-deck key-lock preference (config pane / persistence). The
   *  effective key-lock may differ — see applyKeylock. */
  private userKeylock: Record<DeckId, boolean> = { A: false, B: false };

  /** Per-deck key-lock (tempo without pitch). */
  setKeylock(deck: DeckId, on: boolean): void {
    this.guard('setKeylock', () => {
      this.userKeylock[deck] = on;
      this.applyKeylock(deck);
    });
  }

  /** Effective key-lock = the user's preference, OR forced on while the deck
   *  follows the Link master — so Link's residual tempo nudges never shift
   *  pitch. (transport.setKeylock no-ops when unchanged.) */
  private applyKeylock(deck: DeckId): void {
    const forcedByLink = this.sync.status.master === 'link' && this.sync.isEngaged(deck);
    this.decks[deck].transport.setKeylock(this.userKeylock[deck] || forcedByLink);
  }

  setCrossfade(x: number): void {
    this.guard('setCrossfade', () => this.crossfader.set(x));
  }

  setCrossfaderAssign(deck: DeckId, mode: XfAssign): void {
    this.guard('setCrossfaderAssign', () => this.crossfader.setAssign(deck, mode));
  }

  setMaster(v: number): void {
    this.guard('setMaster', () => this.master.setGain(v));
  }

  // ── FX ─────────────────────────────────────────────────────────────────

  private loadedWorklets = new Set<string>();

  /** Load a registered FX into a deck slot (loads its worklets on first use). */
  async loadFx(deck: DeckId, slot: number, fxId: string): Promise<void> {
    try {
      const descriptor = getFxDescriptor(fxId);
      if (!descriptor) throw new Error(`Unknown FX: ${fxId}`);
      for (const url of descriptor.workletModules ?? []) {
        if (!this.loadedWorklets.has(url)) {
          await this.ctx.audioWorklet.addModule(chrome.runtime.getURL(url));
          this.loadedWorklets.add(url);
        }
      }
      this.decks[deck].setFx(slot, descriptor.create(this.ctx));
    } catch (error) {
      this.emit('engineError', { context: `loadFx(${deck}, ${slot}, ${fxId})`, error });
      throw error;
    }
  }

  unloadFx(deck: DeckId, slot: number): void {
    this.guard('unloadFx', () => this.decks[deck].setFx(slot, null));
  }

  setFxParam(deck: DeckId, slot: number, paramId: string, value: number): void {
    this.guard('setFxParam', () => this.decks[deck].fx[slot]?.setParam(paramId, value));
  }

  setFxWet(deck: DeckId, slot: number, mix: number): void {
    this.guard('setFxWet', () => this.decks[deck].fx[slot]?.setWet(mix));
  }

  setFxBypass(deck: DeckId, slot: number, bypassed: boolean): void {
    this.guard('setFxBypass', () => {
      const atTime = this.quantizedCtxTime(deck, 'fx');
      this.decks[deck].fx[slot]?.setBypass(bypassed, atTime ?? undefined);
    });
  }

  /**
   * Fixed bar loop (null clears). The region is grid-aligned by construction:
   * it starts at the current bar's downbeat and spans `bars` × 4 beats, so
   * engaging it never breaks phase. Requires a beat grid.
   */
  setBarLoop(deck: DeckId, bars: number | null): void {
    this.guard('setBarLoop', () => {
      const t = this.decks[deck].transport;
      if (bars === null) {
        t.loopClear();
        return;
      }
      const status = t.status;
      const grid = t.grid;
      if (!status) return;
      const pos = status.mode === 'live' ? status.written : status.readPos;
      const beat = grid.beatIndexAt(pos);
      if (beat === null) return; // no grid yet — loop button is a no-op
      const barStartBeat = Math.floor(beat / 4) * 4;
      const start = grid.sampleAtBeat(barStartBeat)!;
      const end = grid.sampleAtBeat(barStartBeat + bars * 4)!;
      t.loopSet(start, end);
    });
  }

  /** Quantized crossfader cut to one side, on the target deck's grid. */
  cutTo(deck: DeckId): void {
    this.guard('cutTo', () => {
      const atTime = this.quantizedCtxTime(deck, 'cuts');
      this.crossfader.cut(deck === 'A' ? 0 : 1, atTime ?? undefined);
    });
  }

  /** AudioContext time of the deck's next audible quantum boundary (null →
   *  act immediately: quantize off, action disabled, no grid, or deck paused). */
  private quantizedCtxTime(deck: DeckId, action: keyof QuantizeActions): number | null {
    const b = this.boundaryFor(deck, action);
    if (!b) return null;
    return this.decks[deck].transport.ctxTimeAtPlayhead(b.at);
  }

  async resume(): Promise<void> {
    try {
      await this.ctx.resume();
    } catch (error) {
      this.emit('engineError', { context: 'resume', error });
    }
  }

  get latency(): { base: number; output: number } {
    return { base: this.ctx.baseLatency, output: this.ctx.outputLatency };
  }

  // ── Events ─────────────────────────────────────────────────────────────

  on<E extends EventName>(event: E, listener: Listener<E>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as Listener<EventName>);
    return () => set.delete(listener as Listener<EventName>);
  }

  private emit<E extends EventName>(event: E, payload: EngineEvents[E]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      try {
        (listener as Listener<E>)(payload);
      } catch (e) {
        console.error(`[engine] listener for ${event} threw`, e);
      }
    }
  }

  private guard(context: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      console.error(`[engine] ${context} failed`, error);
      this.emit('engineError', { context, error });
    }
  }
}
