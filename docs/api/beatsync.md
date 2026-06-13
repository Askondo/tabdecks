# Beat grid, sync, quantize, loops — reference

All positions are **absolute samples** on a deck's recorded timeline (same addressing
as the ring buffer / PeakStore). Hard invariant: **the live edge cannot be warped** —
rate changes only apply in timeshift/track mode, so engaging sync/loops on a LIVE deck
first enters timeshift.

## Beat grid (`src/audio/beatgrid.ts`)

- State: `{ bpm: number|null, anchor: number|null, confidence: 0..1, source: 'auto'|'manual' }`.
- `anchor` = absolute sample of a beat. `beatSamples = 60/bpm · sampleRate`.
- Auto: `updateFromDetection(est, nowSample)` blends BPM (0.8/0.2) when within 4 %, keeps
  phase unless drift > 30 ms; confidence < 0.2 decays (grid kept). **Re-lock latch:** a
  divergent tempo (> 4 %) is only adopted after a *consistent* candidate persists ≥ 5 s
  (timed by `nowSample` = the live edge) — momentary mis-detections are ignored, so the grid
  stays steady. First detection locks immediately. Manual: `setManualBpm`, `tap` (≥2 taps in
  3 s), `nudge(ms)`; `clearManual` resets to fresh auto (next estimate re-locks). Manual
  confidence is reported as 1.
- Math: `beatIndexAt(abs)`, `sampleAtBeat(i)`, `nearestBeat(abs)`,
  `nextBoundary(abs, quantumBeats)` (strictly after `abs`).

## Tempo detection (`src/dsp/{onset-detect,tempo-induction}.ts`)

- Onset envelope: 3-band energy flux, one frame per 512 samples (= peak bucket),
  computed in the worklet, posted with the peaks stream.
- Tempo: autocorrelation over a ~12 s envelope window, 70–180 BPM, harmonic weighting,
  comb phase pick. Confidence = peak-strength × peak-dominance.
- **Drop/gap handling:** the inducer tracks a rhythmical gap (≥1.5 s of no onsets vs a
  decaying flux peak). On gap-end it drops the stale window and re-locks from ~3 beats of the
  last tempo (`transport` then estimates every peaks burst until re-locked, not the ~1 Hz
  cadence). `inRhythmicalGap` + `DeckTransport.inGapNow()` (which also looks *ahead* of a
  timeshift playhead via `BandStore` energy) make the `SyncEngine` **coast** through a drop
  rather than chase a vanished beat.
- **Phrase / downbeat** (`src/dsp/phrase.ts`): low-band energy sampled per beat → the bar's
  downbeat (loudest beat-of-4) + phrase length (8/16/32 bars by bar-energy autocorrelation),
  stored on `BeatGrid` (`phraseBars`, `downbeatOffset`) and shown in BpmDisplay. (Quantize
  phrase-quantum + sync phrase-align are follow-ons — the detection is wired, the alignment use
  is not yet.)

## Quantize (`src/audio/engine.ts` + worklet action queue)

- Two sample-accurate mechanisms:
  1. **Transport gestures** (stutter/brake/seek/play/pause/trackRestart) →
     `TransportDsp.schedule(at, domain, action)`; fired in `processBlock` with grid-exact
     anchors (loops end exactly at `at`; seeks carry phase). `domain`: `'written'`
     (live/paused → wall clock) or `'readPos'` (playing → playhead).
  2. **Graph ops** (crossfader cut, FX bypass) → `rampAt(ctx, param, v, atTime)` scheduled
     AudioParam moves; `atTime` from `DeckTransport.ctxTimeAtPlayhead(at)`.
- Boundary = `grid.nextBoundary(pos, quantumBeats)` from the **extrapolated** current
  position (`DeckTransport.currentPos(ctxNow)`), so a trigger just after a beat doesn't target
  a just-passed boundary. quantum ∈ {0.25,0.5,1,4} beats.
- **Following Link:** when `sync.master === 'link'` and the deck is engaged, the boundary comes
  from the Link clock instead (`LinkClient.secondsToNextBoundary` mapped to deck samples via the
  deck's rate), so jumps land on the shared Link beat, not the deck's approximate grid.
- Waveform mouse-seek becomes a quantized **beat jump**: target snaps to `nearestBeat`,
  fires on the next boundary with phase carry-over.

## Sync / phase (`src/dsp/pll.ts` + `src/audio/sync.ts`)

- `pllStep(state, input, cfg)`: a damped **PI loop filter** (stateful). `ratio =
  masterBpm·masterRate / deckBpm` is the tempo feedforward; the phase error is low-passed
  (`errLp`, jitter rejection), then `dev = kP·errLp + integral` (integral has anti-windup),
  `rate = clamp(ratio·(1 + dev), 1 ± maxDev)`. Defaults kP 0.6, kI 0.02, errLp 0.45, maxDev 0.08.
  Replaces the old P-only + hard-deadband + slew, which limit-cycled ("ramping up and down");
  the PI settles to a steady rate (validated by the closed-loop sim's no-oscillation test).
- `SyncEngine.update()` runs once per status tick (~20 Hz, driven by deck A); steps `pllStep`
  per engaged slave and writes `setRate`; `resetLoop(deck)` clears the filter on (dis)engage,
  trust-gate release, and after a phase-snap; disengages (rate→1) when auto-grid confidence <
  0.25. The external (Link) clock is stored unconditionally, so Link-master works regardless of
  enable/connect/select order. Decks following Link auto-engage key-lock so the
  residual tempo nudges don't shift pitch. The applied rate is mirrored to the UI (Pitch dial,
  read-only while synced).
- **Hard phase-snap**: engaging SYNC (and the PHASE button) calls `engine.phaseSnap` →
  `SyncEngine.phaseSnapTarget` (pure `phaseSnapOffset` in pll.ts) which **seeks the deck's
  playhead** to align its beats with the master *now* (shortest ≤ half-beat direction); the PLL
  then holds. (This replaces the old grid-nudge `alignPhase`. Manual grid correction is the
  BpmDisplay ◀▶ / ◀◀▶▶ `nudgeGrid` buttons — fine 10 ms + whole-beat.)
- **Beat jumps**: `engine.beatJump(deck, beats)` seeks ±whole beats — phase-preserving, so safe
  while synced. **Beat-jump / cue / seek are never gated by sync.**
- Master = a deck or `'link'`. `MasterClock` abstraction lets Link drive the same PLL
  (see link_carabiner.md) with no math changes.

## Color heat-map waveform

The `OnsetDetector` exposes per-hop low/mid/high RMS via `drainBands()`; the worklet posts them
in the `peaks` message and `BandStore` (transport.ts, absolute-bucket addressed like `PeakStore`)
retains them. `bridge.bandBetween(deck,a,b)` → mean `{low,mid,high}`; `heatColor(deck, bands)`
(waveform.ts) maps it to a deck-hued color (A blue / B amber) that ramps toward the deck's
complement and brightens with intensity. Both the detail strip and the overview color each column
this way.

## Key-lock / WSOLA (`src/dsp/wsola.ts`)

- Tempo without pitch on the timeshift/track playhead. When `keylock` is on and
  `|rate−1| > 1e-3` and the block is clear of boundaries, `processPlayhead` uses
  `Wsola.process(out, n, rate, read)` instead of the per-sample varispeed read.
- WSOLA: Hann frames (~21 ms), 50 % overlap-add, ±5 ms similarity search aligning each
  frame to the previous frame's natural continuation (correlation on ch0, same offset all
  channels). Output is pitch-1.0; input consumed at `rate`. `readPos` mirrors `wsola.inputPos`.
- Bails to per-sample on the block containing a loop wrap / track end, and stays clear of
  the live edge by `wsola.frameReach` (frame + search). Path switches pass through the
  standard discontinuity fade. Brake stays pitch-coupled (that's the effect); stutter and
  live are unaffected.

## Bar loops (`TransportDsp.setLoop`)

- Grid-aligned absolute `[start, end)`; engine computes them from the current bar downbeat
  × N bars (1/2/4/8). Wrap subtracts the region length (phase-preserving by construction);
  the wrap passes through the standard discontinuity fade. `clearLoop` continues in place;
  `jumpLive` clears the loop (a loop can't follow the live edge).
