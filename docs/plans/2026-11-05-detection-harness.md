# Offline detection test harness

- **Tier:** Moderate (why: a tools script plus a pure refactor inside `src/audio/transport.ts`; no
  runtime message, worklet port message, settings field, topology or permission change)
- **Status:** slice 2 done (all slices done; `/session-end` closes it)
- **Serves:** vision §Target Users 1 (live DJs); USP "Ableton Link tempo sync" (sync, loops and bar-align
  stand on the detected grid and its "1")
- **OPEN.md entry:** yes
- **Review budget:** Moderate (`docs/WORKFLOW.md` §4); running total in the Log
- **Inherits:** none · direction: [detection-first](../ideas/detection-first.md)

---

## L1 — Product

**User problem / opportunity:** QA (2026-11-05) traced most sync, loop and phase-meter failures to the
grid: a wrong "1", a "1" that shifts while playing, loops a few ms short. Detection is judged by ear on
single tabs, so a detector change can't be shown to help and regressions on other tracks go unseen.
The "better detection" plan needs numbers to beat.

**User-facing sentence:** "`npm run detect:eval` scores TabDecks' beat, BPM and downbeat detection
against your Traktor grids on local tracks and shows what changed since the last run."

**Desired behaviour:** one command (a dev tool: no mouse/keyboard UI). For every track in
`test-data/truth.json` it decodes the file, feeds it through **the same detection code the mixer runs**
(onset detector → tempo inducer → beat grid → phrase/downbeat, at the live cadence) as if capture
started at a given offset, and prints one row per track plus a summary. Each run writes a JSON report;
the next run shows per-metric deltas.

**Metrics** (truth: Traktor BPM + `gridMarkersMs[0]`, always on a "1"; constant tempo). All from the
grid snapshots over time, not only the final state:

| Metric | Meaning |
|---|---|
| **"1" correct (time share)** | share of time from first lock to end where the "1" is on a truth bar start; where a wrong "1" sits (beat 2/3/4) |
| **"1" changes / min** | how often the "1" moves after first lock (QA: "downbeat is shifting") |
| Grid jumps | count of anchor moves > 20 ms after lock, and the largest (QA: "phase meter jumps") |
| **Loop drift** | ms error over 4 and 8 bars from the detected "1" (BPM rounding → loops off-grid) |
| BPM error | detected − truth, plus a ×2 / ×½ octave flag |
| Beat phase | median / p90 signed ms to the nearest truth beat; hit rate at ±20 ms and ±70 ms |
| Time to lock | seconds until BPM, phase and "1" are correct and stay correct to the end |
| Confidence vs truth | detector confidence logged beside "1" correct (does the number mean anything?) |

**Success signal:** before slice 1 the owner plays 3 `truth.json` tracks in the mixer from mid-track
and notes per track: "1" right or wrong, steady or jumping. The harness passes when its "1" correct and
"1" changes columns agree on all 3. A full run over 31 tracks takes under 5 minutes.

**Guardrails:** the live mixer behaves exactly as before (the refactor moves code, not behaviour).
`npm run verify` stays green and never reads `test-data/` (CI has none). No new dependency (decode via
the existing `node-web-audio-api`).

**Non-goals:**
- Improving detection (next plan); variable-tempo or multi-marker grids (skipped with a reason)
- A UI, charts, CI runs, ML or third-party detectors
- Codec loss, tab volume, main-thread jank bunching status ticks (known gap, written in the report header)

**Acceptance criteria** (observable):
- [ ] `npm run detect:eval` prints one row per track and a summary; skipped tracks show the reason
- [ ] Synthetic click track with an accented "1" scores perfect; one **without** accent reports low
      confidence or no "1", never a confident wrong one (vitest, part of `npm run verify`)
- [ ] Decoder offset measured: mean signed phase error over all tracks reported; a constant bias is
      calibrated once and recorded in `docs/api/webaudio_notes.md`, not counted as detection error
- [ ] A second run prints per-metric deltas against the previous report
- [ ] Live detection in Chrome unchanged after the refactor (`docs/testing.md` row)

**Human approval required** (answered 2026-11-05: "as suggested", plus marker placement):
- [x] **Start offsets:** default ~30 % in (off a bar line, nudged out of a breakdown) plus a 0:00 run;
      CLI flag for a list.
- [x] **Sample rate:** 48 kHz default, 44.1 kHz by flag. Slice 1 QA reads the mixer's real
      `AudioContext.sampleRate`; if it is 44.1 kHz, the default flips.
- [x] **Reference tracks:** agent-picked spread, owner may swap during slice 1 QA: Agoria/Stereocalypse
      "3 Letters" (116 BPM), Johannes Brecht "All We Got" (128), Robag Wruhme "Veddel Baav" (minimal).
- [x] **Headlines:** "1" correct share, "1" changes/min, loop drift; the rest are columns.
- [x] **Run length:** first 90 s after each offset.
- [x] **Displayed "1"** (asked after slice 1 QA, answered "as suggested"): slice 2 also scores the "1" the UI
      shows (`downbeatOffset ?? 0`, the fallback in PhaseMeter / waveforms), so a missing "1" counts as the
      arbitrary beat the DJ actually sees.
- [x] **Traktor markers:** usually set by hand on the first downbeat kick transient, so ±20 ms is a real
      tolerance. Not always: tracks whose own phase error is a constant outlier are listed in the report
      as "marker suspect", not hidden.

---

## L2 — Architecture

| Module | Context | Change |
|---|---|---|
| `src/audio/detection-driver.ts` | mixer page (no Web Audio types) | **new**: the detection cadence moved out of `DeckTransport` |
| `src/audio/transport.ts` | mixer page | `DeckTransport` delegates peaks/status handling to the driver |
| `tools/detect-eval/*` | Node (dev tool) | new: decode, simulate capture, score, report |

```mermaid
sequenceDiagram
    participant H as tools/detect-eval
    participant O as OnsetDetector (src/dsp)
    participant DR as DetectionDriver (src/audio)
    participant S as score.ts
    H->>H: decodeAudioData(mp3) via node-web-audio-api
    loop 128-sample blocks from the offset
      H->>O: process(block) → frames + bands (as the worklet)
      H->>DR: onPeaks / onStatus at worklet cadence
      DR-->>H: grid snapshot (bpm, anchor, downbeatOffset, confidence)
    end
    H->>S: snapshots + truth → row; report JSON + delta
```

**Messages / port messages / settings:** none. **Touches topology/worklet/capture/protocol/
permissions/settings?** No; the worklet is untouched, the harness calls `OnsetDetector` as it does.
**Audio-thread budget:** no change (the driver runs on the main thread, as the code does today).

**Alternatives:**
1. **Extract a pure `DetectionDriver` used by mixer and harness** (chosen): what's scored is what ships.
2. Harness copies the cadence (status/peaks timing, BPM rounding, phase-correct rule): no refactor, but
   silently drifts from the mixer, so its numbers stop meaning anything.
3. Run the built worklet + `DeckTransport` in an `OfflineAudioContext`: highest fidelity, needs the WXT
   worklet bundle and fake port timing; slow and brittle.

---

## L3 — Program design

| File | Responsibility (one sentence) | add/modify |
|---|---|---|
| `src/audio/detection-driver.ts` | Owns `TempoInducer`, estimate cadence, reacquire-after-gap and phrase updates against a `BeatGrid` + `BandStore`. | add |
| `src/audio/transport.ts` | `DeckTransport` forwards peaks/status to the driver; emits estimates as before. | modify |
| `tools/detect-eval/run.ts` | CLI: read truth, decode, simulate per offset, print table, write report to `test-data/reports/`. | add |
| `tools/detect-eval/simulate.ts` | Feed PCM through `OnsetDetector` + `DetectionDriver` at worklet cadence; return snapshots. | add |
| `tools/detect-eval/score.ts` | Pure: snapshots + truth → metrics; report diff. | add |
| `test/unit/detection-driver.test.ts` | Refactor parity. | add |
| `test/unit/detect-score.test.ts` | Synthetic tracks end-to-end + scoring edge cases. | add |
| `package.json` | `detect:eval` script (`tsx tools/detect-eval/run.ts`). | modify |

```ts
// src/audio/detection-driver.ts
export class DetectionDriver {
  constructor(sampleRate: number, grid: BeatGrid, bands: BandStore,
              onEstimate?: (est: TempoEstimate) => void);
  onPeaks(onsetsFirstFrame: number, onsets: Float32Array, fallbackWritten: number): void;
  onStatus(written: number): void;
}
// tools/detect-eval/simulate.ts
export interface GridSnapshot { atSample: number; bpm: number | null; anchor: number | null;
  downbeatOffset: number | null; confidence: number }
export function simulate(pcm: Float32Array, sampleRate: number,
  opts: { startSample: number; durationS: number }): GridSnapshot[];
// tools/detect-eval/score.ts
export interface Truth { bpm: number; downbeatMs: number }
export function score(snaps: GridSnapshot[], truth: Truth, sampleRate: number,
  startSample: number, decoderOffsetMs: number): TrackScore;   // TrackScore = the L1 metrics
export function diff(prev: Report, cur: Report): ReportDelta;
```

**Invariants:**
- The driver is behaviour-identical to today's `DeckTransport` handling (cadence constants, confidence
  gates, call order into `BeatGrid`). Pinned in slice 1 by `detection-driver.test.ts`: a recorded
  peaks/status sequence yields the same grid calls before and after the move.
- `detection-driver.ts` imports no Web Audio / DOM / chrome types (runs in Node).
- Sample indexing starts at 0 at capture start, as in the mixer; truth maps in as
  `truthSample − startSample`.
- `tools/detect-eval` is never imported from `src/`; `npm run verify` never reads `test-data/`.

**Errors / logging:** missing file, decode failure, >1 marker → `skipped: <reason>`, run continues. No
truth file → exit 1 with one line naming `test-data/truth.json`.

**Tests:** `detection-driver.test.ts` (parity); `detect-score.test.ts`: 124 BPM clicks with accented
"1" → BPM err 0, hit20 = 1, "1" share 1, 0 changes; same without accent → no confident wrong "1"; grid
shifted one beat → "1" wrong at beat 2; ×2 grid → octave flag; integer-rounded BPM → non-zero loop
drift. mp3 decode via `node-web-audio-api` verified in slice 1 and added to `docs/api/webaudio_notes.md`.
`docs/testing.md` row: "Detection unchanged after driver refactor: tone page locks to the same BPM in
the same time."

**Decision log:** pure driver over harness copy (alt 2) · high confidence.

---

## L4 — Vertical slices

### Slice 1 — "1" and BPM per track, from the real pipeline
- Visible: `npm run detect:eval` prints per track (default offset): "1" correct share, "1" changes/min,
  BPM error, mean signed phase error; summary line incl. the decoder-bias estimate.
- Crosses: decode → `OnsetDetector` → `DetectionDriver` (extracted) → `BeatGrid` → score → console.
- Verification: `npm run verify` (parity, synthetic tests) + one real run.
- Human QA: tone test page on deck A locks as before (testing.md row); the 3 reference tracks agree.
- Stop: parity green, run completes, reference tracks agree, decoder bias recorded.

### Slice 2 — full metrics, both offsets, report and delta
- Visible: displayed-"1" share, grid jumps, loop drift, phase median/p90, hit20/hit70, time to lock, confidence column, the
  0:00 run, JSON report, deltas against the previous report.
- Verification: `npm run verify` + two real runs (second shows zero deltas).
- Stop: baseline summary line in the commit body.

---

## Log

- 2026-11-05 · Brief drafted from the BACKLOG line; product-critic folded in ("1" stability and loop
  drift metrics, decoder offset, mid-track default, no-accent synthetic, checkable success signal).
  Deviations / open: L1 approval questions.
- 2026-11-05 · Brief approved ("as suggested"; markers usually on the first kick transient). No
  /verify-plan (no message, port or settings change). Deviations / open: sample rate confirmed in slice 1 QA.
- 2026-11-05 · Slice 1: `DetectionDriver` extracted (parity test), `npm run detect:eval` prints per-track "1"
  share, "1" moves/min, BPM error, phase; verify 6 passed; review 0 HIGH, 1 MEDIUM + 4 LOW fixed. Deviations / open:
  `onPeaks(firstFrame, onsets, written)` (caller resolves the fallback); `score()` takes `opts.decoderOffsetMs`;
  bias measured not calibrated; no-accent synthetic, "marker suspect" list and 0:00 run move to slice 2.
- 2026-11-05 · Slice 1 QA: tone page never locks (60 BPM click < `BPM_MIN`, pre-existing); "3 Letters" badge /
  "All We Got" none match the harness. Deviations / open: testing.md row now uses a real track.
- 2026-11-05 · Slice 2: live-edge scoring, displayed "1", jumps, loop drift, hit20/70, lock time, confidence, 0:00 run,
  JSON report + delta; verify 6 passed; review 0 HIGH, 1 MEDIUM + 3 LOW fixed. Deviations / open: equal-kicks
  criterion is an `it.fails` target (detector misses it today); decoder offset still uncalibrated (flag only).
