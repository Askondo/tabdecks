---
paths:
  - "src/entrypoints/background.ts"
  - "src/entrypoints/popup/**"
  - "src/messaging/**"
  - "src/settings/**"
  - "wxt.config.ts"
---

# Extension contexts, protocol, settings, manifest

- **The service worker is stateless.** Chrome kills it at will: it may only relay messages and open the
  mixer window (ping-poll until it answers). No module-level state that matters after a restart.
- The SW and popup import no audio or DSP code (`tools/boundaries.ts`).
- **Message protocol**: `src/messaging/protocol.ts` is the single source of truth (discriminated union).
  A new or changed message updates `docs/api/messaging.md` and the protocol table in
  `docs/architecture.md` in the same commit. Protocol changes are High tier.
- **Settings** (`chrome.storage.local`, `src/settings/storage.ts`): settings only, never audio state.
  A new or changed field bumps the schema version, adds a migration and a test that loads the previous
  version. High tier.
- **Permissions stay `tabCapture, activeTab, storage, nativeMessaging`**: never add `tabs`, `scripting`,
  `offscreen`, optional permissions or host permissions. Any manifest permission/CSP change is Critical
  tier (human decides). The manifest `key` pins the extension ID; never change it (the Link host's
  `allowed_origins` depends on it).
- New entrypoint ⇒ update the extension-context diagram in `docs/architecture.md`.
