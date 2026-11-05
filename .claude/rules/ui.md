---
paths:
  - "src/lib/**"
  - "src/entrypoints/mixer/**"
---

# Svelte UI

- Svelte 5 runes (`$state`, `$derived`, `$effect`, `$props`). No legacy stores (`writable`, `$store`
  auto-subscriptions) in new code.
- UI talks to audio only through the engine bridge (`src/lib/stores/engine-bridge.svelte.ts`) and the
  engine's guarded methods. Components never touch `AudioNode`s directly.
- **UI errors must never reach the graph**: every panel sits inside `<svelte:boundary>` with a fallback.
- No `$effect` that writes state it also reads (feedback loops); derive instead.
- Canvas/waveform drawing runs on `requestAnimationFrame`, reads snapshots, and never allocates per frame
  in the hot path.
- Every new control gets a keyboard shortcut or a stated reason why not (live use is one-handed).
- Deck B mirrors deck A's layout (`class:mirror`); keep new deck controls mirror-aware.
