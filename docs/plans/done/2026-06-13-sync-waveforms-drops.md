---
changed: "feat(mixer): sync stability (PI loop filter), beat-matching (hard phase-snap + beat jumps), waveforms (16-bar zoom + overview + color heat-map), drop/phrase-aware tempo detection, + latency/recording/quantize/crossfader-assign/layout"
new_messages: []   # runtime protocol unchanged; worklet 'peaks' port message gained onsets + bandLow/Mid/High
new_config: []     # crossfader assign + phrase are in-memory; no settings schema bump
stale_memory: []
---

# 2026-06-13 — sync, waveforms, drop/phrase (4 batches, merged to main: c06b3d4, ff8e52e)

Large multi-batch session. Plan: `~/.claude/plans/claude-routines-session-start-md-sessio-snuggly-lantern.md`.
148 → 128 unit tests pass; check + build clean. Manual QA (capture + audio) still owed — see plan.

## Key learnings / non-obvious decisions

- **Latency is not app-reducible.** The 66 ms is Chrome `baseLatency + outputLatency` (tab-capture
  pipeline + device). Live mode is already a zero-latency passthrough (`processLive` reads input
  directly, never the ring). The only code-side win was swapping the master `DynamicsCompressor`
  limiter → a zero-lookahead `WaveShaper` soft-clip. The "dual buffer" idea gives **no** latency
  benefit — so §2 just enlarged the one history ring (300→600 s) for full-song record + overview.

- **PLL "deck B ramps up and down" was self-inflicted.** The Batch-2 slew clamp (0.002/tick) +
  hard deadband formed a limit cycle (slew lags target ~2.5 s → overshoot → triangle wobble).
  Fix (B4.1): replaced with a damped **PI loop filter** (`pllStep` + `PllState` in pll.ts) — low-pass
  the phase error, integral w/ anti-windup, no slew, no deadband. Gains kP 0.6 / kI 0.02 / errLp 0.45,
  **validated by a no-oscillation assert** in the closed-loop sim (steady rate, tail wander < 0.4%).
  Lesson: a hard slew/deadband on a phase→rate (integrator) loop destabilizes it; use a real loop filter.

- **"Sync doesn't line up two tracks" was because PHASE/nudge only moved the GRID, never the audio.**
  Added a hard phase-**snap** (B3.2): `phaseSnapTarget` → `engine.phaseSnap` **seeks the playhead**
  to align beats now; called on SYNC engage + the PHASE button; PLL then holds. Integer-beat
  jumps (B3.1) preserve phase so they're sync-safe.

- **Link can never be a Link Audio *source*** via Carabiner (tempo+beat only; Chrome sandbox can't
  do UDP). "No audio peer found" is the *other* app. §6 is a documented de-risk **spike** (needs
  Ableton Live 12.4+), not built. Interim: virtual audio cable.

- **B2.3 onset whitening was reverted** — per-band whitening amplified the HF noise floor and broke
  the "near-zero on steady noise" guard. Kept the **adaptive threshold** only.

- **Phrase detection (B4.2c) detection is wired, consumption deferred.** `detectPhrase` (pure,
  src/dsp/phrase.ts) → `BeatGrid.phraseBars`/`downbeatOffset`, shown in BpmDisplay. Quantize
  phrase-quantum + sync phrase-align are **follow-ons** (not wired — would change quantize/sync).

- **Reuse note:** the per-bucket `BandStore` (B3.6, from the OnsetDetector's per-hop low/mid/high
  RMS posted in the `peaks` message) now powers three things: the color heat-map, `inGapNow()`
  look-ahead (B4.2b), and phrase detection (B4.2c).

## Verification owed (manual, can't automate — capture needs gestures + a display)

The plan's per-batch QA: deck-B steady when synced, two-deck snap, drops survive + re-lock,
heat-map color, tempo fader glide, layout, capture-leak. `verify` skill → BLOCKED on this surface.

## Follow-ups
- Wire phrase-quantum into cut/loop quantize + offer phrase-align on SYNC.
- WAV export of the recorded song (§2 optional).
- Link Audio daemon only if the §6 spike returns GO.
