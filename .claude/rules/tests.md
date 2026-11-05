---
paths:
  - "test/**"
---

# Tests

- Test behaviour and invariants, not implementation details. One behaviour per test, named for what it
  proves (`it('stays locked when the master drifts 0.5 %')`).
- `test/dsp/`: pure functions in node. `test/render/`: real graphs rendered offline with
  `node-web-audio-api` (ADR-005); state the tolerance (dB, cents, ms) in the assertion. `test/unit/`:
  engine-side logic that runs in node (router, settings, registry, beat grid, sync engine, bridge protocol).
- Control loops get a closed-loop simulation with a no-oscillation assert (GUARDRAILS 2026-06-13).
- Detectors keep a positive control (steady noise near zero, known BPM within tolerance).
- Bug fixes come with a regression test that fails before the fix.
- Never skip, loosen or delete an assertion to make a check pass. Stop and report instead.
- No sleeps or real-time waits: advance simulated time explicitly or render offline.
- What can't be automated (capture, latency, real content) gets a row in `docs/testing.md`.
