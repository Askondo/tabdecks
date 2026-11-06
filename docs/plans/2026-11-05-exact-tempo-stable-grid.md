# Better detection A: exact tempo and a grid that holds still

- **Tier:** High (why: changes the tempo and beat-phase estimates the grid hands to SYNC, the PLL, quantize
  and loops; sync-adjacent per CLAUDE.md. Expected to stay inside `src/dsp/` + `detection-driver.ts` +
  `beatgrid.ts`; L2 confirms no topology, worklet, message or settings change.)
- **Status:** slice 2 done
- **Serves:** vision Target Users 1 (live DJs with web sources); USP "Ableton Link tempo sync" and
  "Tempo warp" (both need an exact BPM; loops need it to not drift)
- **OPEN.md entry:** yes
- **Review budget:** High (`docs/WORKFLOW.md` §4)
- **Inherits:** none. First of the "better detection, no ML" split (decided 2026-11-05, L1 below):
  bias fix-track → **this plan (A)** → Beat This! reference plan → Plan B (committed "1" + display).
  Direction: [`docs/ideas/detection-first.md`](../ideas/detection-first.md); evidence:
  [harness](done/2026-11-05-detection-harness.md), commit d144aaa; [review](../research/2026-11-05-architecture-review.md) §C; ADR-009.

---

## L1 — Product

**User problem / opportunity:** Harness baseline (31 tracks, 90 s @0:00 and @30 %, d144aaa): BPM within
±1 on only 19–20 / 31 tracks; the BPM is integer-rounded, so bar loops are a few ms short each pass; the
grid jumps ~20 times a minute, so the phase meter and grid lines twitch and quantized actions land
off-grid. SYNC and loops are only as good as this tempo and beat phase.

**User-facing sentence:** "TabDecks finds the exact tempo within a few bars, and once it has it, the grid
holds still: loops don't drift and SYNC stays locked."

**Desired behaviour:**
- BPM shown dimmed as a whole number while searching, with two decimals once tempo is locked (no flicker
  while it converges).
- Once tempo is locked the beat grid doesn't move while the music is steady; it re-locks only on clear
  evidence (a real tempo change, or the DJ seeking into different material).
- Tap/nudge/override still win; a user correction is kept separately and the detector never overwrites it.
- No new gesture or shortcut. The bar "1" is untouched here (Plan B).

**Success signal:** `npm run detect:eval`, measured 32 bars after load, @0:00 and @30 %, stated as "met on
at least N tracks". Tuned on today's 31 tracks; when the ~30 extra held-out tracks land (before slice 3),
the closing numbers are taken on the held-out 30.

| Metric | Baseline | Target |
|---|---:|---:|
| **Loop drift per 4-bar loop** (primary; ≈ BPM ±0.015 at 128) | median 0.1 ms, tail unreported | ~~< 1 ms~~ < 2 ms on ≥ 90 % of tracks within ±1 BPM (owner 2026-11-06) |
| grid jumps / min, music steady | 20.0 / 21.3 | ≤ 1 |
| time to tempo lock | to report | reported (no target yet) |
| detection cost | not measured | reported per minute of audio |

QA in Chrome: two `truth.json` tracks in tabs; BPM shows two decimals once locked; a 4-bar loop on one deck
holds 1 min against the other with no audible flam; grid lines don't twitch. Plus 3–5 web-player tracks
(codec loss), QA only.

**Guardrails:**
- No audio-thread work added. Detection runs on the mixer main thread, which also schedules control
  ramps: no long task > 50 ms with two decks detecting (DevTools Performance panel; the Long Tasks API on extension pages is unverified in `docs/api/`).
- No change to end-to-end latency or the live path; detection reads the history ring only.
- A re-lock is a single bounded step the PLL handles today; closed-loop test that a steady track produces
  no phase steps.
- ML-free (ADR-009). Test tracks stay local.

**Non-goals:** the bar "1", its confidence and display, pre-commit SYNC/quantize behaviour (Plan B);
beat timing bias (fix-track, runs first); non-4/4 or tempo-drifting material (must not lock wrongly, need
not be right); prepare-then-play; page control; any learned model.

**Acceptance criteria** (observable):
- [ ] `detect:eval` reports loop drift p90 + worst, jumps/min, time to tempo lock and detection cost per minute.
- [ ] Targets met @0:00 and @30 % (held-out 30 if the split exists by then, else the 31); report + delta in the closing commit.
- [ ] BPM dim/whole while searching, two decimals once locked.
- [ ] Closed-loop test: steady track → no phase step reaches the PLL; a real tempo change → one bounded re-lock.
- [ ] User tap/nudge/override survives detector updates (unit test + QA row).
- [ ] No mixer long task > 50 ms with two decks detecting (QA row).
- [ ] Chrome QA as above.

**Decisions (2026-11-05, owner: "as suggested"):**
- [x] Split: bias fix-track first → A (this) → Beat This! reference plan → B (committed "1", display, pre-commit behaviour).
- [x] Targets: loop drift < 1 ms is the primary tempo criterion; jumps ≤ 1/min. Plan B: "1" precision ≥ 90 %,
  coverage within 32 bars ≥ 70 % @0:00 / ≥ 50 % @30 %, revisited once the reference column exists.
- [x] Before a "1" is committed, SYNC PHASE / quantize / loops align to the beat only; a commit while synced or
  looping applies at the next bar (Plan B).
- [x] Test set: today's 31 tracks are the dev set; the owner adds ~30 varied held-out tracks (Traktor marker on the 1)
  before slice 3, never tuned on (changed 2026-11-05 from ~100 / 70-30: 30 held-out is enough for the big effects here).
- [x] −37 ms bias: fix-track first (decoder offset + live capture via `tools/testpage/tone.html`, recorded in
  `docs/api/webaudio_notes.md`); hit20 targets set after it.
- [x] Display: muted vs full-colour "1" and dim/whole → two-decimal BPM, no separate confidence dot.
- [x] Recovery on a never-committing track: count today's tap/nudge/override actions in QA; pull tap-the-1
  into Plan B only if it takes more than one action.
- [x] Beat This! as a small local reference plan (offline, never shipped; ADR-009 covers it).

---

## L2 — Architecture

**Root causes found in the code (2026-11-05 sweep):**
1. `BeatGrid.updateFromDetection` locks `Math.round(est.bpm)` on the first confident estimate and freezes
   it; `unlockBpmDetection()` is called only from tests, so in the app the BPM never re-locks.
2. The anchor then re-snaps to each ~1 Hz estimate whenever phase error > 30 ms: a relay with no filter.
   Rounding error × time builds drift until the snap fires, so the grid is a sawtooth of jumps.
3. `nudge` in auto mode is overwritten by the next estimate > 30 ms off (user correction not separate).
4. `sync.ts` deliberately rounds both BPMs in the ratio (GUARDRAILS 2026-06-13 "sync: ratio used raw deckBpm"), which matched the
   integer grid; with exact BPM that rounding becomes the error.

**Approach:** replace "round, freeze, snap" with a **grid tracker**: a pure-DSP constant-tempo model
(period + phase) fitted to the beat-phase measurements the inducer already produces, as a proper
estimator (recursive least squares / Kalman with a constant-tempo model), plus a **long-lag period
refinement** (self-similarity of the onset envelope at N bars, so the period error divides by N; this
is "exact BPM by repetition"). A **change detector** on the tracker's innovations (a sequential test on
sustained residuals, not a deadband) decides a re-lock. The grid then moves only by the estimator's
small, smooth corrections while locked, and by one step on a confirmed re-lock.

**Affected contexts/modules:**

| Module | Context | Change |
|---|---|---|
| `src/dsp/grid-tracker.ts` (new) | pure TS | constant-tempo estimator, long-lag period refinement, change detector, lock state |
| `src/dsp/tempo-induction.ts` | pure TS | unchanged estimator; exposes what the tracker needs (period, sub-frame phase, confidence) |
| `src/audio/detection-driver.ts` | mixer main thread | feeds the tracker each estimate and keeps its envelope history (~60 s) for refinement |
| `src/audio/beatgrid.ts` | mixer main thread | detector layer (tracker output) + separate user layer (manual BPM, nudge offset); no rounding of auto BPM; sync-hold unchanged |
| `src/audio/sync.ts`, `engine.phaseSnap` | mixer main thread | rate pre-set uses exact BPMs (supersedes the rounding fix) |
| `src/lib/components/` BpmDisplay | mixer UI | dim whole BPM while searching, two decimals once tempo locked |
| `tools/detect-eval/` | node tool | loop drift p90/worst, time to tempo lock, detection ms per minute of audio |

**Flow:**

```mermaid
sequenceDiagram
    participant W as worklet (unchanged)
    participant T as DeckTransport
    participant D as DetectionDriver
    participant K as GridTracker (dsp)
    participant G as BeatGrid
    participant S as SyncEngine (20 Hz poll)
    participant UI as BpmDisplay
    W-->>T: peaks (onset frames, ~85 ms)
    T->>D: onPeaks / onStatus
    D->>D: TempoInducer.estimate() (~1 Hz)
    D->>K: update(estimate, envelope history)
    K-->>D: {periodFrames, phaseFrame, state: searching|locked|relocked}
    D->>G: updateFromTracker(out)  (ignored while sync-held or manual)
    G-->>UI: gridChanged {bpm exact, tempoLocked}
    S->>G: poll state (bpm, anchor + user offset)
```

**New/changed runtime messages, worklet port messages:** none. `gridChanged` / `gridEstimate` engine
events keep their names; `BeatGridState` gains a lock state (engine-internal event payload, not a
runtime message).

**New/changed settings fields:** none.

**Touches graph topology / worklet / capture / protocol / permissions / settings schema?** No. It touches
the grid that sync/PLL consume, so the tier stays High.

**Audio-thread budget:** zero added (worklet unchanged). Main thread per deck: the tracker update is O(1)
per estimate; the long-lag refinement is a few cross-correlations at lags near N·period over ~60 s of
envelope (~5.6 k frames), run at the estimate cadence. Expected well under 1 ms per estimate; measured
by `detect:eval` (ms per minute of audio) and by the Performance-panel QA row.

**Invariants carried in:**
- Sync-hold still freezes the detector layer while a deck is synced (GUARDRAILS 2026-06-13 sync / PLL rows: no grid motion
  under a running loop).
- Control loops get a real loop filter and a closed-loop test, never a slew clamp or deadband
  (GUARDRAILS 2026-06-13): the tracker is an estimator with a statistical change test, and gets a
  closed-loop test with the PLL.
- `src/dsp/` stays pure; the worklet `peaks` stream is the only input.

**Alternatives considered:**
1. **Keep `BeatGrid` as is, stop rounding, add hysteresis to the 30 ms snap.** Smallest diff. Rejected:
   still a relay, now with a deadband (the forbidden pattern); BPM error from one 12 s window stays
   ~±0.1 BPM, ~6× the loop-drift target.
2. **Batch fit over the history ring** (Traktor-style whole-buffer analysis every few seconds: onset
   detection on the recorded audio, global constant-tempo fit). Most exact for techno. Rejected for A:
   detection would read the ring from the main thread (new data path through the worklet port →
   High+ topology/port change), and its cost grows with buffer length. Prepare-then-play may want it later.
3. **Grid tracker on the existing onset stream (chosen).** Exact by repetition, smooth by construction,
   no port or topology change; cost: a new estimator to tune and a closed-loop test.

**Split gate:** two major modules (sync, UI component; engine untouched beyond `beatgrid`), three
slices expected. Under both thresholds: no further split.

**Decisions (2026-11-05, owner: "as suggested"):**
- [x] Exact BPMs in the tempo ratio. (Correction from the L3 read: `sync.ts` already uses exact BPMs; the
  only rounding is `engine.phaseSnap`'s rate pre-set.) GUARDRAILS 2026-06-13 "sync: ratio used raw deckBpm" gets a superseded note.
- [x] Typed BPM and ± stay integer; tap becomes fractional.
- [x] Nudge is a separate user offset the detector never overwrites; cleared by `clearManual` **and on a
  detector re-lock** (an old nudge on new material is wrong).
- [x] Auto re-lock only when not sync-held; while held, SyncScope shows "tempo changed?" only.
- [x] (verify round 1, HIGH 1) While searching, the grid publishes the rough BPM and anchor (as today) so the
  display and quantize work. While sync-held, the detector layer never moves, searching or locked: the tracker
  keeps refining, SyncScope shows "tempo refined, re-SYNC to apply", and the refined grid applies after the
  hold is released (the DJ re-presses SYNC; nothing switches automatically under a running PLL).
- [x] (verify round 1, HIGH 2) The sync trust gate keeps today's meaning: a separate `everLocked` ("had a
  confident estimate") replaces `bpmLocked` there; `tempoLock` is for display and the tracker only.
- [x] (verify round 1, MEDIUM 5) `state.anchor` and all grid math are the effective anchor (detector + user
  offset); `userOffsetSamples` is informational; `detect:eval` and the SyncScope jump count measure the effective
  anchor, so clearing a nudge on re-lock is part of that one re-lock step.

---

## L3 — Program design

**File plan:**

| File | Responsibility (one sentence) | add/modify |
|---|---|---|
| `src/dsp/grid-tracker.ts` | Constant-tempo estimator over beat observations, long-lag period refinement and the re-lock change test; pure TS. | add |
| `src/dsp/tempo-induction.ts` | Unchanged algorithm; `TempoEstimate` gains the fractional `periodFrames` it already computes. | modify |
| `src/audio/detection-driver.ts` | Owns envelope history + `GridTracker`; feeds each estimate through the tracker into the grid; cadence unchanged. | modify |
| `src/audio/beatgrid.ts` | Detector layer from tracker output (no rounding), separate user offset, `tempoLock` state; `updateFromDetection` replaced. | modify |
| `src/audio/engine.ts` | `phaseSnap` rate pre-set uses exact BPMs. | modify |
| `src/audio/sync.ts` | Exposes "tempo changed / refined while held" in `SyncDiag`; trust gate reads `everLocked` (same meaning as today's `bpmLocked`). | modify |
| `src/lib/components/BpmDisplay.svelte` | Dim whole BPM while searching, two decimals once locked; edit field stays integer. | modify |
| `src/lib/components/SyncScope.svelte` | Shows the "tempo changed?" / "tempo refined, re-SYNC to apply" hint. | modify |
| `src/lib/stores/engine-bridge.svelte.ts` | Initial `BeatGridState` gains `tempoLock`, `everLocked`, `userOffsetSamples`; drops `bpmLocked`. | modify |
| `tools/detect-eval/simulate.ts`, `score.ts`, `run.ts` | Time to tempo lock, loop drift p90/worst, detection ms per minute of audio. | modify |
| `test/dsp/grid-tracker.test.ts` | Tracker accuracy, stability, re-lock behaviour. | add |
| `test/unit/beatgrid.test.ts`, `detection-driver.test.ts`, `sync-engine.test.ts`, `detect-score.test.ts` | Re-pinned contracts + closed-loop test. | modify |

**Types and signatures** (no bodies):

```ts
// src/dsp/grid-tracker.ts — pure TS, frame units (one frame = ONSET_HOP samples)
export type TempoLock = 'searching' | 'locked';

export interface BeatObservation {
  periodFrames: number;  // inducer period, fractional
  anchorFrame: number;   // inducer beat phase, absolute fractional frame
  confidence: number;    // 0..1
}

export interface TrackerOutput {
  lock: TempoLock;
  periodFrames: number | null;
  anchorFrame: number | null;
  /** True on the one update where a confirmed change re-locked the model. */
  relocked: boolean;
  /** Standard error of the period estimate, frames; drives "locked". */
  periodStdErr: number | null;
}

/** Read-only view of recent onset envelope frames (absolute frame indexing). */
export interface EnvelopeView {
  readonly lastFrame: number;
  read(fromFrame: number, toFrame: number): Float32Array | null;
}

export interface GridTrackerConfig { /* tuned in slices 1–2 on the dev tracks; names only */ }

export class GridTracker {
  constructor(frameRate: number, cfg?: Partial<GridTrackerConfig>);
  observe(obs: BeatObservation, env: EnvelopeView): TrackerOutput;
  /** Hold: keep observing for the change test but never re-lock (sync-held deck). */
  setHold(on: boolean): void;
  get changeSuspected(): boolean;
  reset(): void;
}

/** Period refined by self-similarity at whole-bar lags (the error divides by the lag in beats). */
export function refinePeriod(
  env: EnvelopeView, periodFrames: number, anchorFrame: number, spanBeats: readonly number[],
): { periodFrames: number; quality: number } | null;

// src/audio/beatgrid.ts (changes only)
export interface BeatGridState {
  /* …existing fields…; bpm is exact (auto and tap), integer only when typed/± */
  tempoLock: TempoLock;          // display + tracker only
  /** Had a confident estimate (today's `bpmLocked` meaning); the sync trust gate reads this. Replaces `bpmLocked`;
   *  cleared only where `bpmLocked` is cleared today (`clearManual`; `unlockBpmDetection` if it survives), never on a
   *  tracker re-lock. */
  everLocked: boolean;
  /** `anchor` is the effective anchor (detector + this offset); all grid math uses it. */
  /** User nudge on top of the detector anchor, samples, informational; 0 in manual mode (nudge moves the manual anchor). */
  userOffsetSamples: number;
}
export class BeatGrid {
  updateFromTracker(out: TrackerOutput): void;  // replaces updateFromDetection
  setManualBpm(bpm: number, anchor?: number, opts?: { exact?: boolean }): void; // tap passes exact
}
```

**Invariants:**
- While locked and no re-lock, consecutive tracker anchors (projected to a common beat) differ by < 20 ms,
  so `detect:eval` counts no jump: pinned by `grid-tracker: steady jittered click → no jump`.
- A re-lock needs the change test to confirm sustained disagreement, never one outlier (octave flip,
  fill, breakdown): pinned by `grid-tracker: single outliers never re-lock`.
- Sync-held: the detector layer never moves, whether searching or locked; only confidence, `changeSuspected` and
  the refined-tempo hint update; the refined grid applies after release: pinned by
  `beatgrid: sync-hold freezes the detector layer` and the closed-loop test.
- `userOffsetSamples` survives every tracker update and is cleared exactly on `relocked` and
  `clearManual`: pinned by `beatgrid: user offset survives updates, cleared on re-lock`.
- Auto BPM is never rounded; typed/± is integer; tap is exact: pinned by `beatgrid` tests.
- `src/dsp/grid-tracker.ts` imports nothing from `src/audio` or Web Audio (boundaries lint).

- The frame → sample conversion (incl. `ONSET_LATENCY_S`, fc79341) stays in `BeatGrid`; the tracker works only in frames.

> Branch-level logic (lock thresholds, change-test statistic, refinement lags, how a gap pauses the
> observation stream, whether `src/dsp/ring-buffer.ts` backs the envelope view) is decided in slices 1–2
> and pinned by the tests above.

**Errors / logging:** the tracker never throws on bad input (a NaN/Infinity observation is ignored and
counted); the driver runs inside the existing guarded transport message handler. No new UI error state:
a deck that never locks keeps the dim whole BPM.

**Tests:**

| Test | Kind | Proves |
|---|---|---|
| `grid-tracker: fractional click converges` (e.g. 127.53 BPM, ±10 ms jitter) | dsp | loop drift < 1 ms per 4 bars within 32 bars |
| `grid-tracker: steady jittered click → no jump` | dsp | no anchor move ≥ 20 ms after lock |
| `grid-tracker: tempo step re-locks once` (124 → 128) | dsp | exactly one `relocked`, within a bounded time |
| `grid-tracker: single outliers never re-lock` | dsp | octave/fill/gap outliers don't fire the change test |
| `grid-tracker: aperiodic noise stays searching` | dsp | no lock on noise (steady-noise positive control, GUARDRAILS onset row) |
| `refinePeriod: long lag beats one window` | dsp | refined period error < the inducer's single-window error |
| `beatgrid: …` (invariants above) + typed/± integer, tap exact | unit | the layer contract |
| `detection-driver: DeckTransport and simulate.ts produce identical grid states for the same PCM` (replaces the `LegacyHandler` parity test) | unit | mixer and harness still run identical code |
| `beatgrid: updateFromTracker maps anchorFrame to anchorFrame·ONSET_HOP + ONSET_HOP/2 − ONSET_LATENCY_S·sr` | unit | the fc79341 latency correction survives, applied once |
| `sync-engine: closed loop with real grid + tracker` | unit, closed-loop | jittered estimates on both decks while synced → no phase step from the grid; PLL error stays in band |
| `sync-engine: SYNC engaged while searching → no phase step, PLL error in band through the lock` | unit, closed-loop | hold on a not-yet-locked deck never steps the grid |
| `sync-engine: confidence dip on a synced deck before tempo lock → coasts, no reset to 1×` | unit | the trust gate keeps today's behaviour via `everLocked` |
| `beatgrid: everLocked survives a tracker re-lock, cleared by clearManual` | unit | a dip during re-acquisition still coasts |
| `sync-engine: SYNC engaged while searching with rough BPM off by 0.4 → PLL error in band; after release + re-SYNC the refined grid applies with one bounded step` | unit, closed-loop | the frozen rough grid is safe; re-SYNC applies the refinement |
| `SyncScope hint clears after release and re-SYNC` | unit | the hint has a defined end |
| `engine phaseSnap: exact ratio` | unit | rate pre-set = masterBpm / deckBpm unrounded |
| `detect-score: new summary fields` | unit | lock time, drift p90/worst, ms per minute |

`docs/testing.md` rows: BPM dim/whole → two decimals once locked; 4-bar loop holds 1 min against the other
deck (two `truth.json` tracks); nudge persists, then clears after seeking into different material; no long
task > 50 ms with two decks detecting (Performance panel); 3–5 web-player tracks lock.

**Docs touched at session end:** `docs/api/beatsync.md` (Beat grid + Tempo detection), GUARDRAILS 2026-06-13 "sync: ratio used raw deckBpm"
superseded note, a `docs/systems/beat-grid.md` card (via `/handoff`).

**Decision log:**
- Tracker in `src/dsp`, fed at the existing estimate cadence · rejected: tracker inside `BeatGrid` (not
  unit-testable without the audio layer) · high.
- Envelope history kept by the driver on the main thread · rejected: reading the worklet ring (port change) · high.
- `bpmLocked` kept as a derived alias · rejected: renaming every reader in this plan · medium.
- `updateFromDetection` replaced, not kept beside `updateFromTracker` · rejected: two auto paths · high.

**Decisions (2026-11-05, owner: "continue", read as approving both recommendations):**
- [x] Re-pinning `test/unit/beatgrid.test.ts` (and the driver parity test) is allowed because the contract
  changes; each slice commit body lists every re-pinned test as old → new assertion.
- [x] Tracker constants are tuned on the dev tracks only (today's 31); held-out tracks are only scored.

---

## L4 — Vertical slices

> Mechanical inventories (tests to re-pin, line ranges, grep results) are slice work: the slice that
> needs them generates them. Not kept here.

### Slice 1 — Exact BPM on the deck
- Visible/audible: after capture the BPM shows dim and whole while searching, then two decimals once the
  tracker locks; a 4-bar loop at that BPM no longer drifts against the other deck.
- Crosses: worklet `peaks` (unchanged) → `DetectionDriver` (envelope history) → `GridTracker` (estimator +
  `refinePeriod`, lock state; no change test yet: a confirmed tempo change still needs `clearManual`) →
  `BeatGrid.updateFromTracker` (no rounding; tap exact; typed/± integer; sync-hold check carried over) →
  `gridChanged` → `BpmDisplay`; `engine.phaseSnap` exact ratio (moved here from slice 2: fractional BPMs need it).
- `detect:eval`: time to tempo lock, loop drift p90/worst, detection ms per minute of audio.
- Tests: `grid-tracker: fractional click converges`, `refinePeriod: long lag beats one window`,
  `grid-tracker: aperiodic noise stays searching`, re-pinned `beatgrid`, `detect-score: new summary fields`;
  carried over, not deferred: `beatgrid: sync-hold freezes the detector layer`; `engine phaseSnap: exact ratio`;
  `bpmLocked` → `everLocked` in `BeatGrid`, the `sync.ts` trust gate and `engine-bridge.svelte.ts` (same meaning,
  so it compiles and behaves as today); `beatgrid: everLocked survives a tracker re-lock, cleared by
  clearManual` (stays true through searching → locked re-acquisition; false after `clearManual()`; a dip right after a
  re-lock reaches the coast branch, not the 1× release); rename covers the `bpmIsLocked` getter + its `beatgrid.test.ts`
  readers and the `BeatGridState` fixture in `test/unit/sync-engine.test.ts`; `sync-engine: confidence dip on a synced deck before tempo lock → coasts, no reset to 1×`;
  `beatgrid: nudge in auto mode survives one tracker update`; `beatgrid: updateFromTracker maps anchorFrame to
  anchorFrame·ONSET_HOP + ONSET_HOP/2 − ONSET_LATENCY_S·sr` (exact); `detection-driver: DeckTransport and
  simulate.ts produce identical grid states for the same PCM` replaces the `LegacyHandler` parity test (old → new
  in the commit body).
- Verification: `npm run verify`; `npm run detect:eval` @0:00 and @30 % with delta vs d144aaa.
  QA in Chrome: two `truth.json` tracks; BPM within 0.05 of Traktor, dim → two decimals; 4-bar loop on
  deck A holds 1 min against deck B with no audible flam.
- Stop: loop drift p90 < 1 ms on the dev tracks and no regression in "locked" count; report in the commit body.

### Slice 2 — The grid holds still
- Visible/audible: grid lines and the phase meter stop twitching on steady music; a nudge stays put until
  the detector re-locks to new material; a real tempo change re-locks once; while synced, SyncScope
  shows "tempo changed?" (or "tempo refined, re-SYNC to apply" when SYNC was pressed while searching) instead of
  moving the grid; re-SYNC is a manual step.
- Crosses: `GridTracker` change test + hold mode → `BeatGrid` user offset layer (cleared on `relocked` /
  `clearManual`), sync-hold freezes the detector layer → `sync.ts` `SyncDiag` flag → `SyncScope`.
- Tests: `grid-tracker: steady jittered click → no jump`, `tempo step re-locks once`, `single outliers
  never re-lock`; `beatgrid: user offset survives updates, cleared on re-lock`, `sync-hold freezes the
  detector layer`; `sync-engine: closed loop with real grid + tracker`; `sync-engine: SYNC engaged while
  searching → no phase step, PLL error in band through the lock`; `sync-engine: SYNC engaged while searching
  with rough BPM off by 0.4 → PLL error in band; after release + re-SYNC the refined grid applies with one bounded
  step`; `SyncScope hint clears after release and re-SYNC`.
- Verification: `npm run verify`; `detect:eval` jumps/min @0:00 and @30 %. QA: nudge, then seek the source
  tab into a different track → nudge clears after re-lock; SYNC two decks for 2 min → SyncScope anchor-move
  count stays 0 and phase error in band; SYNC right after load (still searching) → hint appears, release and
  re-press SYNC → refined grid applies, hint clears.
- Stop: jumps/min ≤ 1 on the dev tracks; closed-loop test green; GUARDRAILS "ratio used raw deckBpm" note drafted for session end.

### Slice 3 — Targets, cost and the real world
- Visible/audible: none new; the numbers reach the L1 targets on the dev tracks (held-out if the split
  exists by then) and hold up on web-player audio.
- Work: tune tracker constants on dev only; long-task check with two decks; `docs/testing.md` rows from L3.
- Verification: `npm run verify`; final `detect:eval` @0:00 and @30 % (held-out or 31) with delta in the
  commit body. QA: Performance panel shows no long task > 50 ms with two decks detecting; 3–5 web-player
  tracks lock and loop cleanly.
- Stop: all L1 acceptance criteria ticked or a named shortfall reported to the human (no target lowered
  without approval).

---

## Log

- 2026-11-05 · L1 drafted from the BACKLOG line and harness baseline; product-critic folded in; owner approved
  "as suggested", including the split (this file is Plan A). Deviations / open: none.
- 2026-11-05 · L2 drafted (grid tracker on the onset stream; root causes from a code sweep). Deviations / open: L2 approval questions.
- 2026-11-05 · L2 approved ("as suggested"; nudge cleared on re-lock); L3 drafted. Deviations / open: L3 approval questions.
- 2026-11-05 · L3 approved ("continue"); L4 drafted, three slices; L4 approved ("rest approved"). Deviations / open: /verify-plan.
- 2026-11-05 · /verify-plan round 1 (full, opus): 8 issues (2 HIGH, 3 slice-resolvable), ~71k tokens, total ~71k / budget 300k.
  Applied: slice 1 carries sync-hold, nudge, exact phaseSnap ratio, latency-mapping and DeckTransport/simulate parity tests;
  conversion stays in BeatGrid; Performance panel only; GUARDRAILS rows named by content. Open: HIGH 1, HIGH 2, MEDIUM 5.
- 2026-11-05 · Round 1 decisions ("as recommended"): HIGH 1 hold freezes searching decks too, refined grid after release;
  HIGH 2 `everLocked` keeps the trust gate; MEDIUM 5 effective anchor. Deviations / open: /verify-plan round 2.
- 2026-11-05 · /verify-plan round 2 (diff, sonnet): 3 issues (1 HIGH, 2 slice-resolvable), ~26k tokens, total ~97k / budget 300k.
  Round-1 HIGH 1, HIGH 2, MEDIUM 5 fixed. Applied: everLocked migration + gate in slice 1, engine-bridge in L3, reset rule
  + test; slice 2 rough-BPM hold and hint-clearing tests. Open: round-2 HIGH 1 (mechanical fix applied, round 3 checks).
- 2026-11-05 · /verify-plan round 3 (targeted, opus): 1 issue (0 HIGH, 1 slice-resolvable), ~24k tokens, total ~121k / budget 300k.
  Round-2 HIGH fixed. Applied: everLocked reset list corrected, remaining bpmLocked readers named in slice 1.
- 2026-11-05 · verified by plan-reviewer. Deviations / open: none.
- 2026-11-05 · Owner: test set = 31 dev + ~30 varied held-out tracks before slice 3 (was ~100, 70/30). Deviations / open: none.
- 2026-11-05 · slice 1 · verify 6 passed (189 tests) · /review (opus): 2 HIGH, 4 MEDIUM, 3 LOW, all fixed. Deviations / open:
  stop condition NOT met: |drift4| 32 bars after start p90 1.73 / 1.83 ms on tracks within ±1 BPM (16/19, 18/23 under 1 ms), all-track p90 dominated by 12 / 8 wrong tempo-class picks of the inducer (unchanged from baseline; not a tracker error) — owner decides; locked count 31/31 unchanged.
  Signatures beyond L3, the grid-reset fix (inducer + tracker reset) and the tuning (lags to 128 beats, 120 s envelope): commit body.
- 2026-11-06 · slice 1 Chrome QA passed (Sunbeam, Laroz). Owner: loop-drift target is p90 < 2 ms (tracks within ±1 BPM; wrong
  tempo-class picks are a separate BACKLOG item). Deviations / open: per-track beat-phase offset heard while synced (BACKLOG bug).
- 2026-11-06 · slice 2 · verify 6 passed (213 tests) · /review (opus): 1 HIGH (chased master hint), 4 MEDIUM, 3 LOW; 7 fixed, 1 to owner.
  Deviations / open: re-lock on period runs only (>2 %, envelope-supported, longer run when locked), phase via a sticky cluster; master hint,
  grid applied on release, "1" cleared on re-lock (details + GUARDRAILS note: commit body). Open: owner decides on nudge vs near-tempo seek.
