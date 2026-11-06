# Backlog — accepted work that isn't now

One bullet per item, at most 2 lines, under its kind: `<title> · <tier guess> · <trigger if parked> · [link]`. No
prose and no order: anything longer lives in an [idea file](../ideas/) or a plan and is linked. `/session-end`
proposes the Next up item in [OPEN.md](OPEN.md) from here; `/feature` removes the line it starts; the eight-week
review sweeps it (keep · drop · promote). Sub-bullets only for grouped review LOWs, one line each. "needs plan" =
run `/feature` first; no tag = Low tier, just do it.

## feature

- Phrase-quantum in cut/loop quantize, and phrase-align on SYNC (detection is wired, consumption isn't) · Moderate ·
  needs plan · [notes](done/2026-06-13-sync-waveforms-drops.md)
- WAV export of the recorded song (history ring holds 600 s) · Moderate · needs plan · [notes](done/2026-06-13-sync-waveforms-drops.md)
- Audio file drag-and-drop with offline BPM pre-analysis · Moderate · needs plan · [notes](done/2026-06-13-ui-mirror-sync-accuracy.md)
- Better detection B: committed "1" (precision/coverage targets), muted vs full "1", beat-only SYNC/quantize before
  commit, commit applies at next bar · High · needs plan · after A + reference · [A L1](2026-11-05-exact-tempo-stable-grid.md)
- Prepare-then-play flow: analysis lead-in, Cue to bar 1, lag indicator, tap-1 fallback · High · needs plan · after
  better detection · [parked plan](2026-11-05-guided-downbeat.md) · [direction](../ideas/detection-first.md)
- Page control (seek/play the source tab, e.g. YouTube) · Critical · parked: only if harness/QA shows clear gain; needs
  host permission + ADR
- Spin-up brake release mode · Low · parked: deferred by design until a DJ asks · [notes](done/2026-06-13.md)
- Link Audio daemon · High · parked: only if the Link Audio spike returns GO · [spike](../Business/05_link_audio_device.md)

## bug

- Tap tempo records taps at the write edge (`status.written`), but the user hears `readPos` + output latency: tap grids
  land late in timeshift (review finding 2026-11-05, unverified) · Low · [notes](../api/webaudio_notes.md)
- UI shows an arbitrary "1" (`downbeatOffset ?? 0`) while none is detected (~16 bars after load); say "1?" instead · Low ·
  fold into better detection B · [harness](done/2026-11-05-detection-harness.md)
- Closed/re-assigned tab: deck shows "Disconnected" only in the subtitle; re-capture fails with "Cannot capture a tab
  with an active stream" · Low · [QA](../testing.md) §3
- Quantize ON: STUTTER flickers before the downbeat, armed colour shows only briefly on the playhead · Low · [QA](../testing.md) §3b
- Quantized waveform-click jump not tight, sometimes glitches · Low · [QA](../testing.md) §3b
- Per-track beat-phase offset: grid sits early on some tracks, late on others vs the kick (eval median Sunbeam −9 ms,
  Laroz +3 ms), so synced decks are audibly apart while the UI shows in phase (QA 2026-11-06) · Moderate · [QA](../testing.md)
- Inducer picks the wrong tempo class (e.g. 3:2); since slice 2 the tracker re-locks out of most (2 / 4 of 31 dev tracks left),
  but a few hard tracks flip into a wrong class late · High · needs plan · [plan A Log](2026-11-05-exact-tempo-stable-grid.md)
- SYNC PHASE doesn't align, LOOP off-grid, phase meter jumps: downbeat-driven; re-test after better detection ·
  revisit trigger: detection plan done · [QA](../testing.md) §3b

## test-gap

- Output-latency measurement with `tools/testpage/tone.html` for tap tempo and Link phase (tone click is 60 BPM, below
  `BPM_MIN`, so it never locks a grid) · Low · [notes](../api/webaudio_notes.md)
- Repeatable end-to-end latency measurement (the 240 fps film test, automated: median/p95/worst, dropouts; Win + macOS) ·
  Moderate · [review](../research/2026-11-05-architecture-review.md) §B6
- Beat This! offline reference column in `detect:eval` (local Python, MIT weights, never shipped; sets Plan B targets) ·
  Moderate · needs plan · after better detection A · ADR-009
- Real-browser integration tests for capture/lifecycle; feasibility doubtful (capture needs a user gesture) · Low ·
  [review](../research/2026-11-05-architecture-review.md) §E D6
- `test/dsp/tempo.test.ts` "low confidence on aperiodic input" is flaky: unseeded `Math.random` noise sometimes scores
  0.186 ≥ 0.15 (seen 2026-11-05). Seed it, then decide if 0.15 is the right bar · Low
- Link and routing/key-lock QA rows not run on 2026-11-05 (bridge not installed) · Low · [QA](../testing.md) §3b
- Capture, latency and stability drills are manual only (`docs/testing.md` §1–3); record each run's result there · Low

## perf

- Evaluate Signalsmith Stretch (MIT, official WASM/AudioWorklet) against our WSOLA key-lock: sound, latency, CPU ·
  Moderate · after better detection · [review](../research/2026-11-05-architecture-review.md) §B7
- TabDecks adds ~56 ms vs direct tab (146 vs 90 ms, 240 fps); mixer ctx is 10+64 ms, so ~45 ms is capture + transport: attribute and cut · Moderate · needs plan

## tooling

- System cards for the core modules (engine, deck chain, transport worklet, sync/PLL, beat grid, Link client, messaging) via `/handoff`, one per session · Low

## review-low
