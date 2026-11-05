---
paths:
  - "tools/link-bridge/**"
  - "src/audio/link-client.ts"
---

# Ableton Link bridge (ADR-006)

- `tools/link-bridge/*.mjs` runs in standalone Node as a native-messaging host. Plain `.mjs`, no build step.
- Testable logic lives in `protocol.mjs` (+ `protocol.d.mts` types) and is imported directly by vitest
  (`test/unit/bridge-protocol.test.ts`). Extension code never imports anything from `tools/link-bridge`
  (`tools/boundaries.ts`).
- Check the Carabiner TCP protocol and native-messaging framing in `docs/api/link_carabiner.md` before
  changing either side.
- The host manifest's `allowed_origins` is pinned to the fixed extension ID (manifest `key` in
  `wxt.config.ts`); never change the key.
- Native messaging frames are length-prefixed JSON on stdin/stdout: never write anything else to stdout
  (logs go to stderr).
- Link gives tempo and beat only; Link Audio is a separate, unbuilt spike (`docs/Business/05`).
