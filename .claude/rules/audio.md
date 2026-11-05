---
paths:
  - "src/audio/**"
  - "src/entrypoints/transport-worklet.ts"
---

# Audio graph and worklet (High tier area)

- **The mixer page owns all audio.** Graph code never moves into the SW or popup; no offscreen document.
- **Capture**: `getMediaStreamId` → `getUserMedia` back-to-back in the same task, only in
  `src/audio/capture.ts` (streamId is single-use and expires in seconds; `docs/api/tabcapture.md`).
- **Every audible param change goes through `ramps.ts`** (`setTargetAtTime` helpers; `rampAt` for
  quantized scheduling). A raw `.value =` is allowed only for a node's initial value while it is being
  built, before it is connected or audible.
- **Worklet `process()` never throws and always returns `true`**: wrap the body in try/catch and latch to
  passthrough on error. No allocation per block; no `console.*` per block.
- **Engine methods are guarded**: a UI error must never reach the graph. New commands validate input and
  fail soft.
- Nodes created per event are disconnected when done (no graph leak). Prefer reusing nodes.
- Check node quirks in `docs/api/webaudio_notes.md` before using a node (BiquadFilter Q is in dB for
  lowpass/highpass: Butterworth = -3.0103).
- Topology change ⇒ update the audio-graph diagram in `docs/architecture.md`. Worklet port message
  change ⇒ the worklet port protocol section too.
- New FX = a plugin through `src/audio/fx/registry.ts`, not an engine special case. Add a render test
  in `test/render/`.
