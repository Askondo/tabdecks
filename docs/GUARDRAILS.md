# Guardrails

Every escaped failure (QA bug, click, glitch, sync drift, capture failure, wrong agent assumption)
gets one row here, added by `/postmortem`. **Read the rows for an area before changing it.**

| Date | Area | What escaped | Root cause | Guardrail added (file) | Process gap closed |
|---|---|---|---|---|---|
| 2026-06-13 | eq | +7.4 dB overshoot at the EQ crossover | `BiquadFilterNode.Q` is in dB for lowpass/highpass; Butterworth is -3.0103 dB, not 0.7071 | `BUTTERWORTH_Q_DB` in `src/audio/eq.ts`; `test/render/eq.render.test.ts`; `docs/api/webaudio_notes.md` | Graph behaviour is proven by a render test, not by reading the spec |
| 2026-06-13 | sync / PLL | Deck B tempo ramped up and down while synced (triangle wobble) | A slew clamp plus hard deadband on a phase→rate (integrator) loop formed a limit cycle | PI loop filter (`pllStep` in `src/dsp/pll.ts`); no-oscillation assert in `test/dsp/pll.test.ts` | A control-loop change needs a closed-loop simulation test, never a slew/deadband patch |
| 2026-06-13 | sync | "Sync doesn't line up two tracks": PHASE and nudge moved only the grid | Phase alignment changed the beat grid, never the playhead | Hard phase-snap (`engine.phaseSnap` seeks the playhead) on SYNC engage and PHASE | Acceptance criteria name what the listener hears, not what the grid shows |
| 2026-06-13 | tools / dev launcher | Extension silently absent in the dev browser | Branded Chrome stable ignores `--load-extension` since v137 | `tools/launch_chrome.ts` warns; `docs/testing.md` setup requires Chrome for Testing | Platform behaviour changes are recorded in `docs/api/` and the launcher checks for them |
| 2026-06-13 | dsp / onset | Per-band onset whitening raised the HF noise floor and broke "near-zero on steady noise" | Whitening amplified noise in quiet bands | Reverted; adaptive threshold kept; steady-noise guard in `test/dsp/onset.test.ts` | Detector changes keep the steady-noise test as a positive control |
| 2026-06-13 | transport | Output sagged after a seek | The discontinuity fade was applied twice | Fixed in the transport DSP; covered by `test/dsp/transport.test.ts` | Seek paths are tested for level, not only for position |
| 2026-06-13 | sync | Synced deck landed a fraction off master's integer BPM | Ratio used raw `deckBpm` instead of the rounded value | `Math.round(master) / Math.round(deck)` in `sync.ts` `setEngaged` and `engine.phaseSnap` | Ratio math compared against exact expected BPMs in tests |
| 2026-11-05 | workflow | _(seed row, carried over from Graveworks)_ memory/docs that copied constant values went stale | Docs snapshot values that git already tracks | CLAUDE.md hard rule "names, purposes, rules — never copied values" | memory audit no longer needed for values |
| 2026-11-05 | workflow | _(seed row, from Graveworks)_ agents invented platform API behaviour | No local API reference | `docs/api/` + CLAUDE.md "never guess" + `api-docs-reader` agent | plan-reviewer checks every platform call against local docs |
