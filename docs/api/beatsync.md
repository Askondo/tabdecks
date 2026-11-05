# Beat grid, sync, quantize, loops — reference

All positions are **absolute samples** on a deck's recorded timeline (same addressing
as the ring buffer / PeakStore). Hard invariant: **the live edge cannot be warped** —
rate changes only apply in timeshift/track mode, so engaging sync/loops on a LIVE deck
first enters timeshift.

## Beat grid (`src/audio/beatgrid.ts`)

- State: `{ bpm: number|null, anchor: number|null, confidence: 0..1, source: 'auto'|'manual' }`.
- `anchor` = absolute sample of a beat. `beatSamples = 60/bpm · sampleRate`.
- Auto: `updateFromDetection(est, nowSample)` locks BPM on the first confident estimate and
  then **freezes it** (only the anchor is phase-corrected, and only when drift > 30 ms);
  confidence < 0.2 decays (grid kept). BPM only re-locks after `unlockBpmDetection()` (called
  on a silence/gap unlock) or `clearManual()`. (A coherence-gated lock + ±4 %/≥5 s re-lock
  latch — using `nowSample` — is a known TODO, deferred because it changes the contracted
  freeze behavior the unit tests pin.) Manual: `setManualBpm`, `tap` (≥2 taps in 3 s),
  `nudge(ms)`; `clearManual` resets to fresh auto. Manual confidence is reported as 1.
- **Sync-hold (no anchor warping under the loop):** `setSyncHold(on)` freezes the grid while a
  deck takes part in an active sync. When held, `updateFromDetection` updates confidence only —
  never the anchor or BPM — so detection can't shift a phase the loop depends on (the 30 ms
  anchor re-snap would otherwise act as a relay nonlinearity → square-wave limit cycle / a slave
  chasing the master's phase jump). `SyncEngine.applyHolds()` (called on every `setEngaged`/
  `setMaster`) holds a deck when it's an **engaged slave** (both engaged decks under a Link
  master) **or the master deck while a slave is chasing it** — so neither the slave's nor the
  reference's phase moves mid-sync.
- Math: `beatIndexAt(abs)`, `sampleAtBeat(i)`, `nearestBeat(abs)`,
  `nextBoundary(abs, quantumBeats)` (strictly after `abs`).

## Tempo detection (`src/dsp/{onset-detect,tempo-induction}.ts`)

- Onset envelope: 3-band energy flux, one frame per 512 samples (= peak bucket),
  computed in the worklet, posted with the peaks stream.
- Tempo: autocorrelation over a ~12 s envelope window, 70–180 BPM, harmonic weighting,
  comb phase pick with **parabolic sub-frame interpolation** (fractional `anchorFrame`, so the
  phase isn't quantized to ±1 frame ≈ 10.7 ms). Confidence = peak-strength × peak-dominance.
  `estimate()` also reports the runner-up `altBpm`/`altScore` (octave/close-call diagnostics).
- **Drop/gap handling:** the inducer tracks a rhythmical gap (≥1.5 s of no onsets vs a
  decaying flux peak). On gap-end it drops the stale window and re-locks from ~3 beats of the
  last tempo (`DetectionDriver` then estimates every peaks burst until re-locked, not the ~1 Hz
  cadence). `inRhythmicalGap` + `DeckTransport.inGapNow()` (which also looks *ahead* of a
  timeshift playhead via `BandStore` energy) make the `SyncEngine` **coast** through a drop
  rather than chase a vanished beat.
- **Cadence** lives in `DetectionDriver` (`src/audio/detection-driver.ts`): when estimates run, the fast
  re-lock after a gap, and phrase updates. `DeckTransport` and the offline harness (`tools/detect-eval`,
  `npm run detect:eval`) share it, so a detector change is measured on exactly what ships.
- **Phrase / downbeat** (`src/dsp/phrase.ts`): low-band energy sampled per beat → the bar's
  downbeat (loudest beat-of-4) + phrase length (8/16/32 bars by bar-energy autocorrelation),
  stored on `BeatGrid` (`phraseBars`, `downbeatOffset`) and shown in BpmDisplay. (Quantize
  phrase-quantum + sync phrase-align are follow-ons — the detection is wired, the alignment use
  is not yet.)
  The "1" is stored only when `detectPhrase` also finds phrase structure (confidence gate in
  `DetectionDriver`); until then the UI falls back to `downbeatOffset ?? 0`, an arbitrary beat.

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
  and `rate = ratio · clamp(1 + dev, 1 ± maxDev)`, finally bounded to the transport's
  varispeed range `[0.5, 2]`. **`maxDev` limits the phase-correction BEND around the matched
  tempo, NOT the absolute rate** — the `ratio` (tempo match) is always applied, so two tracks
  any distance apart still beat-match. (Clamping the absolute rate to `1 ± maxDev` was a bug:
  when the tempo gap exceeded maxDev the rate pinned at the bound and phase slipped forever —
  e.g. 127→134 needs +5.5 % but a ±2 % setting capped it at 1.02.) Defaults kP 0.6, kI 0.02,
  errLp 0.28, maxDev 0.25 (gentle gains: low kP + heavy error smoothing give a flat, low-hunt
  lock at the cost of slower pull-in — engage hard-snaps phase, so big pull-ins are rare);
  `ratioInRange` flags only when the tempo match falls outside [0.5,2].
- `SyncEngine.update(ctxNow)` runs once per status tick (~20 Hz, driven by deck A); steps
  `pllStep` per engaged slave and writes `setRate`; `resetLoop(deck)` clears the filter on
  (dis)engage, trust-gate release, and after a phase-snap; disengages (rate→1) when auto-grid
  confidence < 0.25. The external (Link) clock is stored unconditionally, so Link-master works
  regardless of enable/connect/select order. Decks following Link auto-engage key-lock so the
  residual tempo nudges don't shift pitch. The applied rate is mirrored to the UI (Pitch dial,
  read-only while synced).
- **Time-alignment (anti-skew).** Decks post status independently, so reading each deck's raw
  last snapshot samples them up to ~50 ms apart — and that skew jitters tick-to-tick, injecting
  noise straight into `errorBeats`. `MasterClock.position(ctxNow)` and the slave's `deckPos` both
  go through `DeckTransport.currentPos(ctxNow)` (the same extrapolator the quantize path uses),
  with `ctxNow = ctx.currentTime`, so master and slave are sampled at one instant. `currentPos`
  keeps using the commanded rate (the <1-sample extrapolation error is negligible); the master
  *rate scalar* fed to `ratio` uses the **actual** (smoothed) rate so the feedforward matches
  what's audible. `phaseSnapTarget(deck, ctxNow)` uses the same extrapolation.
- **Commanded vs actual rate.** `TransportStatus.rate` is the commanded `userRate`;
  `TransportStatus.actualRate` is the smoothed `currentRate` the playhead really moves at (lags
  by the ~10 ms rate-smoothing τ). Controls (Pitch knob, Tempo fader) show commanded; the
  BpmDisplay "→ playback BPM" shows `grid.bpm · actualRate` (what you hear).
- **Diagnostics / SyncScope.** Each engaged-slave tick (including coast/low-confidence branches,
  where `errorBeats` is NaN and `coasting`/`inGap` say why) `update()` records a `SyncDiag`
  `{ masterBpm, deckBpm, ratio, errorBeats, errLp, integral, commandedRate, actualRate,
  masterAnchor, deckAnchor, confidence, inGap, coasting }` into `SyncStatus.diag[deck]`. It rides
  the existing `syncChanged` event; the bridge rolls a ~15 s ring (`syncDiag[deck]`,
  `SYNC_DIAG_MAX`) and `dumpSyncTrace()` serializes it. `SyncScope.svelte` (header, toggleable)
  plots phase error (±0.02 b band), commanded-vs-actual rate over the `ratio` baseline, the
  integral (windup), and anchor-jump / gap shading — the tool for diagnosing tempo fluctuation.
- **Detection trace.** Separately, `DeckTransport.onEstimate` emits a `GridDiag`
  `{ rawBpm, gridBpm, confidence, altBpm, altScore, anchorFrame }` whenever the inducer runs
  (raw, *before* the grid's lock/freeze), forwarded as the `gridEstimate` engine event and
  mirrored to `bridge.gridDiag[deck]`. The scope's detection readout shows raw vs frozen-grid
  BPM, the runner-up `altBpm` (octave wobble), and a slave anchor-move count (≈0 while held —
  a non-zero count means the grid is fighting the loop).
- **Hard phase-snap**: engaging SYNC (and the PHASE button) calls `engine.phaseSnap` →
  `SyncEngine.phaseSnapTarget` (pure `phaseSnapOffset` in pll.ts) which **seeks the deck's
  playhead** to align with the master *now*; the PLL then holds. It aligns the **downbeat /
  bar** (shortest ≤ ½-bar) when both decks have a detected `downbeatOffset`, so the "1"s line
  up — not just any beat; it falls back to nearest-**beat** (≤ ½-beat) when the downbeat is
  unknown (Link master, or phrase not yet detected). Downbeat detection on 4/4 is shaky, so if
  it picks the wrong "1" the ⟨ ⟩ beat-jump shifts ±1 beat by hand. The `downbeatOffset` is
  **frozen while sync-held** (like the anchor/BPM) so the bar reference and meter don't jump
  mid-mix. (Manual grid correction is still the BpmDisplay ◀▶ / ◀◀▶▶ `nudgeGrid` buttons.)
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
  channels). Output is pitch-1.0; input consumed at `rate`.
- **Audible read head:** `readPos` mirrors `wsola.outputPos` — the source position of the
  sample *leaving the output queue* — **not** `inputPos` (the analysis frontier, which leads
  the audio by the queue depth + the per-hop similarity offset). This matters for sync: a
  key-locked slave reads ~10–13 ms ahead of its output and that lead *wanders* with the search
  offset, so aligning `inputPos` shows a locked phase meter while the audio drifts in and out.
  Reporting `outputPos` makes phase/sync track what's actually heard, so the PLL holds the
  audible beat (a `posQueue` parallel to the output FIFO carries each sample's source position).
- Bails to per-sample on the block containing a loop wrap / track end, and stays clear of
  the live edge by `wsola.frameReach` (frame + search). Path switches pass through the
  standard discontinuity fade. Brake stays pitch-coupled (that's the effect); stutter and
  live are unaffected.

## Bar loops (`TransportDsp.setLoop`)

- Grid-aligned absolute `[start, end)`; engine computes them from the current bar downbeat
  × N bars (1/2/4/8). [STALE 2026-11-05: `engine.setBarLoop` counts bars from the grid anchor
  (`floor(beat/4)*4`), ignoring `downbeatOffset`, so loops can start mid-bar.] Wrap subtracts the region length (phase-preserving by construction);
  the wrap passes through the standard discontinuity fade. `clearLoop` continues in place;
  `jumpLive` clears the loop (a loop can't follow the live edge).
