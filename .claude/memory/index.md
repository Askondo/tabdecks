# TabDecks Memory Index

First read at session start. One line per memory file; details live in the files.

## Modules (`modules/`)

_(none yet — add one file per src module as it stabilizes: public API, state, quirks)_

## Domain (`domain/`)

_(none yet — cross-cutting concepts: capture handshake, transport modes, FX contract)_

## Sessions (`sessions/`)

- [2026-06-13](sessions/2026-06-13.md) — initial build, all phases; biquad-Q-in-dB gotcha; node-web-audio-api render tests
- [2026-06-13-sync-waveforms-drops](sessions/2026-06-13-sync-waveforms-drops.md) — PLL PI loop filter (deck-B wobble), hard phase-snap, 16-bar/overview/heat-map waveforms, drop/phrase tempo detection, latency/recording/crossfader-assign/layout
- [2026-06-13-ui-mirror-sync-accuracy](sessions/2026-06-13-ui-mirror-sync-accuracy.md) — BPM ratio rounding fix (exact match), deck-B mirror layout, tempo nudge ±0.1, faders on inner edge, xfAssign default thru

## Conventions

- `feedback_*` memories about the Chrome/Web Audio platform itself go to the global
  auto-memory folder, not here. This folder is for TabDecks-specific knowledge.
- Mark stale entries `[STALE YYYY-MM-DD]` with a superseded-by note instead of deleting.

## Routines

- [../routines/session_start.md](../routines/session_start.md) — copy-paste opening ritual
- [../routines/session_end.md](../routines/session_end.md) — copy-paste closing ritual
- [../routines/compact_context.md](../routines/compact_context.md) — mid-session compression template
- [../routines/memory_audit.md](../routines/memory_audit.md) — staleness check + update procedure
