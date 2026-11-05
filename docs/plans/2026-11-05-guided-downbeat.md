# Guided downbeat: find the "1", lock it, then mix

- **Tier:** High (why: changes what SYNC PHASE bar-aligns to and the grid's sync-hold gate, which is
  sync work per CLAUDE.md; raised from Moderate after /verify-plan round 1. No topology, worklet,
  message or settings change.)
- **Status:** parked (L1 approved; /verify-plan round 2 clean; L2/L3 boxes open). Revisit when the prepare-then-play plan starts: its tap/lock slice folds in there.
- **Serves:** vision Target Users 1 (live DJs); USP "Link tempo sync" (bar-align, loops need the right "1")
- **OPEN.md entry:** no (parked; BACKLOG line)
- **Review budget:** High (`docs/WORKFLOW.md` §4)
- **Inherits:** none

---

## L1 — Product

**Problem** (QA 2026-11-05): the "1" is often wrong, so SYNC/PHASE align wrong beats, LOOP 4 starts
mid-bar, bar ticks and the phase meter lie. Causes: (1) `src/dsp/phrase.ts` picks the loudest-bass beat,
random on four-on-the-floor; (2) it re-runs every ~2 s and overwrites manual fixes; (3) the "1" is a
beat count from the anchor, so every anchor move (auto re-snap, ◀◀/▶▶) slides it; a silence unlock wipes
it; (4) no "this is the 1" control; (5) LOOP and bar quantize ignore the "1" (count from the anchor).

**User-facing sentence:** "Set the 1 once: tap or confirm it, and it stays put while you mix."

**Behaviour** (load → set the 1 → correct phase → mix):
- Badge per deck: "—" (no BPM lock, controls disabled) · amber "1?" (suggested by the current
  detector) · green "1" (confirmed). The waveform strip marks each bar start distinctly.
- **Tap 1** (key/button) on any heard downbeat → the beat nearest the tap, latency-compensated for
  the listening path, becomes the confirmed "1". **Confirm** = click the badge. **Rotate** ‹1 / 1›
  relabels one beat earlier/later (no audio moves). Reset = double-click the badge or re-capture.
- A confirmed "1" is tied to the music: re-detection, re-snaps, nudges, SYNC and breakdowns don't move
  it. A silence unlock (often a track change) always drops it back to "1?".
- Allowed while synced as a relabel only; bars re-align at the next PHASE. Link master: bar-align
  stays off as today; LOOP and the meter still use the "1", quantize of an engaged deck keeps Link's
  boundaries.
- Keys: deck A `2` tap 1, `1`/`3` rotate; deck B `9` tap 1, `8`/`0` rotate.

**Success signal:** unbriefed tester, deck A on master, sets deck B's "1" by ear in ≤ 5 s, checked by
LOOP 4 starting on the bar, on 10 tracks the human picks (4/4, 2 with breakdown intros). The "1" holds
over 5 min, a breakdown, a SYNC engage and nudges.

**Guardrails:** no audio/latency change, nothing on the audio thread, PLL untouched, new keys never
fire an existing control (EQ kills Q/W/E, I/O/P; arrows/space).

**Non-goals:** headphone "1" cue; per-track memory; Link bar-align; half/double-time fixes; non-4/4;
Alt-click on the waveform; the better detector (BACKLOG, own plan); the ~56 ms latency (BACKLOG).

**Acceptance criteria:**
- [ ] Badge shows —/1?/1; waveform marks bar starts
- [ ] Tap 1, confirm, rotate work by mouse and keyboard
- [ ] Tap 1 lands on the heard beat (deck B cue-only, deck A to master)
- [ ] Confirmed "1" survives re-detection, re-snap, ±10 ms nudge, SYNC, breakdown; silence unlock → "1?"
- [ ] Re-capture/reset → "1?"; SYNC PHASE (deck master), LOOP, bar quantize (not under an engaged Link
  master) and meter follow the "1" (an unconfirmed "1?" is used as suggested, possibly wrong)

**Human approval required:** all answered 2026-11-05 ("as suggested"): no cue (Moderate), three input
methods, the keys above, relabel-only while synced, detector split off, the human picks the QA tracks.
After /verify-plan round 1 (2026-11-05, "as suggested"): tier High; silence unlock always drops to "1?".

---

## L2 — Architecture

| Module | Change |
|---|---|
| `src/audio/beatgrid.ts` | Owns the confirmed "1" as an absolute sample; `downbeatOffset` in `state` becomes derived from it; bar math (`nextBoundary`, bar start) counts from the "1" |
| `src/audio/engine.ts` | Guarded commands `tapDownbeat`, `confirmDownbeat`, `rotateDownbeat`, `resetDownbeat`; `setBarLoop` uses the grid's bar start |
| `src/audio/deck.ts` | `attach` resets the "1" |
| `src/audio/sync.ts` | Comment only; `transport.ts` unchanged (the gate lives in `setPhrase`) |
| `src/lib/stores/engine-bridge.svelte.ts` | Pass-through commands; new state field in the grid defaults |
| `src/lib/components/BpmDisplay.svelte` | Badge (—/1?/1), TAP 1 |
| `src/lib/components/PhaseMeter.svelte` | ◀◀/▶▶ become ‹1 / 1› rotate |
| `src/lib/components/WaveformStrip.svelte` | Distinct bar-start marker (uses derived offset, unchanged math) |
| `src/entrypoints/mixer/App.svelte` | The six keys |

```mermaid
sequenceDiagram
  UI->>Bridge: tapDownbeat(B)
  Bridge->>Engine: tapDownbeat(B)
  Engine->>Grid: confirmDownbeatAt(heardPos)
  Grid-->>Engine: onChange → gridChanged
  Engine-->>UI: grid.state {downbeatOffset, downbeatState:'confirmed'}
```

`heardPos = transport.currentPos(ctx.currentTime − (baseLatency + outputLatency))`; the snap to the
nearest beat absorbs the unmeasured extra cue-path latency while it stays under ½ beat.

No runtime/port message, no settings field, no topology/worklet/capture change. Audio-thread budget: 0.

**Sync impact (why High):** `pllStep` reads only bpm and anchor, so a relabel never disturbs the
loop. `phaseSnapTarget` (`sync.ts`) reads `downbeatOffset` for bar-align; its code stays, but the
value now means "the confirmed 1", and it may change on a sync-held deck (relabel only). `state`
derives `downbeatOffset` (integer 0..3) in the same snapshot as `anchor`, so a reader never pairs an
offset with a different anchor. Bar-align applies with a deck master only; a Link master stays
beat-aligned.

**Alternatives:** (1) keep the beat count, but stop re-detection after confirm: rejected, anchor
re-snaps still slide it. (2) Store the "1" as an absolute sample (chosen): survives any anchor move.
(3) Rebase the anchor onto the "1": rejected, it fights the auto re-snap and sync-hold.

---

## L3 — Program design

**File plan:**

| File | Responsibility (one sentence) | add/modify |
|---|---|---|
| `src/audio/beatgrid.ts` | Holds the confirmed "1", routes every bpm/anchor write through `rebase`, derives `downbeatOffset` | modify |
| `src/audio/engine.ts` | Guarded downbeat commands; maps a tap to the heard position; `setBarLoop` from the bar start | modify |
| `src/audio/deck.ts` | `attach` calls `resetDownbeat()` explicitly | modify |
| `src/audio/sync.ts` | Comment only (lines ~286-291: the "1" is confirmed by the DJ, not fixed by beat jump) | modify |
| `src/lib/stores/engine-bridge.svelte.ts` | Pass-through commands; `downbeatState` in the grid defaults | modify |
| `src/lib/components/BpmDisplay.svelte` | Badge (—/1?/1), TAP 1 | modify |
| `src/lib/components/PhaseMeter.svelte` | ◀◀/▶▶ become ‹1 / 1› rotate | modify |
| `src/lib/components/WaveformStrip.svelte` | Distinct bar-start marker | modify |
| `src/entrypoints/mixer/App.svelte` | The six keys; key guard skips inputs/textareas | modify |
| `test/unit/beatgrid.test.ts`, `test/unit/sync-engine.test.ts` | Invariant and sync tests below | modify |
| `docs/api/beatsync.md`, `docs/testing.md` | "1" semantics; QA rows | modify |

**Contract: one model of the "1".** The confirmed "1" is the absolute sample of a beat in the music
(`downbeatSample`). Every write of `bpm` or `anchor` goes through one private
`rebase(newBpm, newAnchor)`, which first moves `downbeatSample` to the bar start nearest the new anchor
using the *old* grid (so integer-rounded BPM can't accumulate drift), then writes the fields.

| Mutator | Effect on a confirmed "1" |
|---|---|
| `updateFromDetection` re-snap, `nudge` (±10 ms, whole beat), `incrementBpm` (engine, via `setManualBpm`) | carried by `rebase` |
| `setManualBpm` from the BPM field, `tap` (TAP tempo), `clearManual` (AUTO) | dropped to `suggested` |
| `unlockBpmDetection` (silence) | dropped to `suggested` |
| `deck.attach` (re-capture) | `resetDownbeat()` → `suggested`/`none` |

`incrementBpm` needs to be told apart from a typed BPM; decided in slice 1, pinned by
`incrementBpm carries the confirmed 1`.

```ts
export type DownbeatState = 'none' | 'suggested' | 'confirmed';
// BeatGridState gains: downbeatState: DownbeatState
class BeatGrid {
  confirmDownbeatAt(absSample: number): void; // nearest beat → confirmed "1"
  confirmSuggested(): void;
  rotateDownbeat(beats: -1 | 1): void;
  resetDownbeat(): void;                     // back to suggested/none
  barStartAtOrBefore(absSample: number): number | null;
}
// AudioEngine: tapDownbeat(d), confirmDownbeat(d), rotateDownbeat(d, ±1), resetDownbeat(d)
```

**Invariants** (pinned by tests in `test/unit/beatgrid.test.ts` unless named otherwise):
- The mutator table above, one test per row (`<mutator> carries|drops the confirmed 1`), plus
  `confirmed downbeat survives re-snap and 5 min of rounded-BPM drift`.
- `setPhrase` never changes a confirmed "1"; auto `suggested` stays frozen under sync-hold as today;
  manual set/rotate works while sync-held (relabel only).
- A relabel leaves bpm and anchor (the `pllStep` inputs) unchanged (`relabel on a synced deck leaves
  PLL inputs unchanged`, sync-engine test).
- `phaseSnapTarget` aligns the confirmed "1"s of two deck grids (`phase snap aligns confirmed
  downbeats`, sync-engine test).
- `nextBoundary` and `barStartAtOrBefore` count from the "1"; sub-beat quanta are unchanged.

**Errors:** commands are guarded no-ops without a grid; the badge shows "—".

**Tests:** the invariants above; existing sync-hold phrase test kept unchanged. `docs/testing.md` §3b
gets "set the 1" rows.

**Human approval required (L2 + L3):**
- [ ] ◀◀/▶▶ in the phase meter become "move the 1" (with a fixed "1" a whole-beat grid shift does
  nothing). Recommend yes.
- [ ] Bar quantize (2/4 beats) counts from the "1"; ≤ 1 beat unchanged. Recommend yes.
- [ ] Slice order: tap-and-hold first. Recommend yes.

---

## L4 — Vertical slices

### Slice 1 — tap the 1 and it stays
- Visible/audible: badge, TAP 1 + keys `2`/`9`; confirmed "1" survives re-detection and re-snaps;
  bar ticks and phase meter follow it.
- Verification: `npm run verify` + the mutator-table tests, drift and `setPhrase` tests + `tapDownbeat maps heard position per
  mode` (live, timeshift playing at 1.25, paused = no-op; a tap within ±½ beat snaps to the expected beat)
  + a whole-beat nudge test + the `engine-bridge` grid defaults carry `downbeatState`; `App.svelte`'s key
  guard also skips `input`/`textarea` (testing.md row "digit keys in an input don't set the 1");
  `docs/api/beatsync.md` records the new "1" semantics. QA: tap deck B on cue, ticks land on the 1.
- Stop: the "1" holds for 5 min on a real track.

### Slice 2 — rotate, confirm, reset; LOOP and quantize use the "1"
- ‹1 / 1› + keys, badge click/double-click, re-capture reset, relabel while synced; `setBarLoop` and
  `nextBoundary` from the "1". Tests: `nextBoundary quantum 2/4 counts from the confirmed 1; quantum
  <=1 is unchanged`; `setBarLoop start equals the bar start from the 1, falls back to the anchor-based bar
  when unconfirmed`; `relabel on a synced deck leaves PLL inputs unchanged`; `phase snap aligns
  confirmed downbeats`. Both sync tests use real `BeatGrid` instances (not `MockDeck`'s hand-set
  downbeat): confirmed "1"s land within 1 sample; after `setSyncHold(true)` + rotate, bpm and anchor
  are bit-identical while `downbeatOffset` changes. Under a Link master with the deck engaged, quantize keeps Link's boundaries.
  QA: LOOP 4 starts on the bar; SYNC PHASE (deck master) aligns the 1s.

### Slice 3 — unlock/re-lock and polish
- Silence unlock drops to "1?" (`unlock relock after a different track drops to suggested`, which also
  asserts `downbeatOffset` and `phraseBars` are null until `setPhrase` runs; same for `clearManual`:
  `none` without a grid, `suggested` only once locked with a phrase), distinct
  waveform bar marker, `docs/testing.md` rows, docs
  (`docs/api/beatsync.md`). QA: the full success-signal pass on the 10 tracks.

---

## Log

- 2026-11-05 · L1 drafted from the QA pass; product-critic round folded in (anchor re-snap relabels
  the "1", key collision, missing states, listening-path latency, scope split, timed success signal).
  L1 approved "as suggested"; brief L2–L4 written (found: LOOP/quantize ignore the "1"; BPM is rounded
  on lock, so the "1" must be carried forward on grid changes).
  Deviations / open: brief stopped after L1 once because the answers set tier and scope.
- 2026-11-05 · /verify-plan round 1 (full, sonnet): 7 issues (2 HIGH, 4 slice-resolvable), ~48k tokens,
  total ~48k / budget 120k. Applied: tests for 3, 4, 6 into slices 1–2; Link quantize wording (4);
  beatsync.md + nudge/bridge tests into slice 1 (7). Open: HIGH 1 (one "1" model + per-mutator rule),
  HIGH 2 (tier), 5 (keep-after-relock) → human.
- 2026-11-05 · Human ("as suggested"): HIGH 1 fixed by the `rebase` contract + mutator table in L3;
  HIGH 2 fixed by raising the tier to High (L2 sync-impact note, two sync tests); 5 → silence unlock
  always drops to "1?". L3 file plan added. Deviations / open: L2/L3 approval boxes still open.
- 2026-11-05 · /verify-plan round 2 (diff, sonnet): 3 issues (0 HIGH, 2 slice-resolvable), ~46k tokens,
  total ~94k / budget 300k. All round-1 findings fixed. Applied: real-`BeatGrid` sync tests (slice 2),
  null offset/phrase on drop (slice 3), L2 table matches the L3 file plan, acceptance caveats.
- 2026-11-05 · Parked by the human: detection quality comes first (test harness → better detection →
  prepare-then-play → beatmatching). Deviations / open: L2/L3 approval boxes; slice 1 becomes the fallback
  of the prepare-then-play plan.
