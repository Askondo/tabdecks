---
paths:
  - "src/dsp/**"
---

# Pure DSP (`src/dsp/`)

- **Pure TypeScript only.** No Web Audio, DOM or `chrome` types or globals, so vitest runs it in node
  and the AudioWorklet can import it. Imports only from inside `src/dsp` (`./…`). `tools/boundaries.ts`
  enforces this.
- Code here may run on the audio thread (via the worklet): no allocation in per-block paths; preallocate
  in constructors and reuse buffers. No `console.*` in per-block paths.
- Numbers in, numbers out: sample rate, block size and tunables are parameters or named constants, never
  read from a global.
- Every algorithm has a test in `test/dsp/` with a positive control (e.g. a steady-noise case that must
  stay near zero, a known BPM within tolerance).
- **Control loops** (PLL, clock offset): use a real loop filter (PI, low-pass on the error, anti-windup),
  never a slew clamp or hard deadband. Prove stability with a closed-loop simulation test that asserts no
  oscillation (GUARDRAILS 2026-06-13).
- Docs describe what a constant is *for*; never copy its value into docs.
