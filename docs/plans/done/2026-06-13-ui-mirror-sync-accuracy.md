---
changed: "fix(sync): round deckBpm in ratio; feat(ui): deck-B mirror, tempo nudge, faders inward, xfAssign default thru"
new_messages: []
new_config: []
stale_memory: []
---

## What changed

### `src/audio/sync.ts`
`setEngaged` rate pre-set now uses `Math.round(masterGrid.bpm) / Math.round(deckBpm)` (was `/ deckBpm`). Ensures the pre-set ratio is exact when both BPMs are integers, so deck B's effective BPM lands exactly on master's integer BPM.

### `src/audio/engine.ts`
`phaseSnap` ratio likewise changed to `Math.round(masterBpm) / Math.round(deckBpm)`.

### `src/lib/components/TransportControls.svelte`
- Added `nudgeTempo(delta)` helper (±0.1 BPM/%) and two nudge buttons (−/+) flanking the tempo Fader.
- Tempo Fader `step` changed from `1` to `0.1`.
- Both gesture and playback rows get `class:mirror={deck === 'B'}` → `flex-direction: row-reverse` so deck B's controls are visually mirrored.

### `src/lib/components/DeckPanel.svelte`
- Root `<section>` changed from flex-column to flex-row.
- All non-fader children wrapped in a new `<div class="deck-main">` (flex-column, `flex: 1`).
- `controls` (Trim/Vol/Meter) becomes a side column — right for deck A, left for deck B (`order: -1` via `.deck.mirror .controls`).
- `sync-row` gets `class:mirror={deck === 'B'}` → `flex-direction: row-reverse` so PHASE/KEY/SYNC are on the outer left for deck B.

### `src/lib/stores/engine-bridge.svelte.ts`
`xfAssign` initial state changed from `{ A: 'A', B: 'B' }` to `{ A: 'thru', B: 'thru' }`.

## Also planned (not yet implemented)
- Audio file drag-and-drop with offline BPM pre-analysis (plan written in plan file, not yet coded).
