# Decisions (ADR log)

Newest at the bottom. Never edit an Accepted decision's text. Supersede it with a new entry
and mark the old one `Superseded by ADR-NNN`. Amendments are appended under the entry.

Status: `Proposed` (agent drafted, awaiting human) · `Accepted` · `Superseded` · `Rejected`.

ADR-001 to ADR-003 and ADR-005 to ADR-006 record decisions made before this log existed (taken from
CLAUDE.md "Key Rules" and the 2026-06-13 session notes, now in `docs/plans/done/`).

Template:

```md
## ADR-NNN — <title>
- Status / date:
- Context: <why a decision was needed>
- Decision: <what>
- Alternatives: <rejected options, one line each>
- Consequences: <what gets easier/harder; what to watch>
```

---

## ADR-001 — Chrome MV3 extension: WXT, Svelte 5 runes, strict TypeScript, Web Audio
- Status / date: Accepted (recorded retroactively) · 2026-06-13
- Context: a DJ mixer over browser-tab audio needs `chrome.tabCapture`, which only an extension has.
- Decision: Manifest V3 extension built with WXT; UI in Svelte 5 using runes (`$state`/`$derived`/`$effect`),
  no legacy stores in new code; strict TypeScript with `noUncheckedIndexedAccess`; all DSP in Web Audio
  nodes plus one AudioWorklet.
- Consequences: WXT owns the manifest (`wxt.config.ts`) and entrypoint layout; `.wxt/wxt.d.ts` must stay
  in the root tsconfig `include` or `#imports` types vanish.

## ADR-002 — The mixer page owns all audio; the service worker is a stateless relay; no offscreen document
- Status / date: Accepted (recorded retroactively) · 2026-06-13
- Context: MediaStreams cannot cross documents, and Chrome kills the service worker at will.
- Decision: capture (`getMediaStreamId` → `getUserMedia`) and the whole audio graph live in the mixer window.
  The SW only relays messages and opens the mixer window. No offscreen document.
- Alternatives: offscreen document owning the graph (a second document the UI can't reach synchronously,
  extra permission); SW-owned state (lost whenever Chrome stops it).
- Consequences: closing the mixer window ends all audio. `tools/boundaries.ts` enforces capture-only-in-
  `capture.ts`, no audio in the SW/popup and no `chrome.offscreen`.

## ADR-003 — Minimal permissions: tabCapture, activeTab, storage, nativeMessaging
- Status / date: Accepted (recorded retroactively; nativeMessaging added in T4) · 2026-06-13
- Context: store review and user trust; tab audio is sensitive.
- Decision: exactly `tabCapture`, `activeTab`, `storage`, `nativeMessaging`; no `tabs`, `scripting`,
  `offscreen` or host permissions. `nativeMessaging` exists solely for the Ableton Link bridge (ADR-006).
  The manifest `key` pins the extension ID so the native host's `allowed_origins` is fixed.
- Consequences: any permission change is Critical tier (WORKFLOW §4). `tools/boundaries.ts` checks the list.

## ADR-004 — Work tracking: now, backlog, ideas (carried over from Graveworks)
- Status / date: Accepted by the human 2026-11-05 (proposed: agent, workflow transfer) · 2026-11-05
- Context: TabDecks tracked work in session notes (`.claude/memory/sessions/`) and per-session plan files under
  `~/.claude/plans/`, outside the repo. Follow-ups were scattered across notes and never swept.
- Decision: three homes, each item in exactly one. **Now** (`docs/plans/OPEN.md`): active plans with their next
  step, one **Next up** item the agent proposes at `/session-end` (the human takes or overrides it at
  `/session-start`), decisions waiting on the human, the eight-week review date; one line per item, under a size
  cap written once in WORKFLOW §4. **Backlog** (`docs/plans/BACKLOG.md`): accepted work, one line each under a kind
  (feature · bug · test-gap · perf · tooling · review-low), parked items with a revisit trigger. **Ideas**
  (`docs/ideas/<slug>.md`): one file per idea; `/feature` moves it into a plan's L1 and deletes it. Plans live in
  `docs/plans/`, not in a home-directory folder. `tools/check_tracking.ts` and `tools/check_plans.ts` are blocking
  `verify` steps. The old `.claude/memory/` index and `.claude/routines/` are retired: the system card is the module
  memory, the plan Log is the session note.
- Alternatives: keep session notes (no single "what's next", grows without bound); GitHub Issues (outside the repo
  the agents read).
- Consequences: `/session-start` reads only Now. Done items leave the same session.

## ADR-005 — Render tests with node-web-audio-api in plain vitest
- Status / date: Accepted (recorded retroactively) · 2026-06-13
- Context: graph behaviour (EQ crossover, echo) needs real Web Audio, which node lacks.
- Decision: `node-web-audio-api` renders graphs offline inside vitest's node environment (`test/render/`).
- Alternatives: vitest browser mode + Playwright (heavier, same coverage).
- Consequences: render tests run in CI without a browser. Capture itself still needs manual QA (`docs/testing.md`).

## ADR-006 — Ableton Link through Carabiner and a native-messaging bridge
- Status / date: Accepted (recorded retroactively) · 2026-06-13
- Context: Link is UDP multicast; a Chrome page can't do UDP.
- Decision: `tools/link-bridge/bridge.mjs` is a native-messaging host that talks to Carabiner over TCP
  (`docs/api/link_carabiner.md`). Its testable logic lives in `protocol.mjs` (+ `.d.mts`), imported by vitest,
  never by extension code.
- Consequences: Link gives tempo and beat only, never Link Audio (a documented spike, `docs/Business/05`).
  Install is `npm run link:install`.
- Note 2026-11-05: Ableton's official Link SDK now includes Link Audio. Carabiner stays for tempo sync; a future
  Link Audio companion would embed the SDK directly (`docs/ideas/link-audio-companion.md`). Not a change to this ADR.

## ADR-007 — Agent search tooling: code-context (compact), code-index with ripgrep, local Ollama
- Status / date: Accepted by the human 2026-11-05 (proposed: agent, workflow transfer; measured and accepted in Graveworks ADR-012) · 2026-11-05
- Context: agents spend tokens on search and reading. Two user-wide MCP servers exist: `code-context` (semantic
  search over a git repo with Ollama embeddings, a locally patched build with a `compact` mode) and `code-index`
  (text and symbol search).
- Decision: agents use `code-context` (`compact: true`, never `branch`) to find where a concept lives, then read only
  those lines; Grep stays the tool for exact names. A hook starts Ollama on demand; another denies `branch`
  (it runs `git checkout` on the real working tree).
- Consequences: the semantic index follows HEAD, so uncommitted edits are missing: agents always `Read` before acting.
  If Ollama or the server is unavailable, agents fall back to Grep/Read; nothing in `npm run verify` depends on them.

## ADR-008 — Terse agent voice: the caveman plugin, except where the human learns or decides
- Status / date: Accepted by the human 2026-11-05 (proposed: agent, workflow transfer; accepted in Graveworks ADR-019) · 2026-11-05
- Context: agent replies spend output tokens on filler, but the human owns design and system logic and learns
  from the text they approve.
- Decision: the `caveman` Claude Code plugin is enabled at project scope (`.claude/settings.json`) and
  `.caveman.json` sets `defaultMode: caveman`. **Plain prose stays** for `/handoff`, `/feature` plan levels and
  briefs, findings relayed from `/verify-plan` and `/review`, any question or decision put to the human, and
  everything written to a file (docs, plans, commit messages).
- Alternatives: `manual` mode; user scope (reaches every repo); the `npx` CLI (telemetry on by default).
- Consequences: `/caveman off` turns it off for a session; rollback is removing the two `caveman` entries from
  `.claude/settings.json` and deleting `.caveman.json`. Never install the `npx` CLI without a new ADR.

## ADR-009 — Detection stays ML-free in the product; learned models only as offline benchmark references
- Status / date: Accepted by the human 2026-11-05 (proposed: agent, from the 2026-11-05 architecture review) · 2026-11-05
- Context: the outside review (`docs/research/2026-11-05-architecture-review.md` §C) recommends replacing the
  blanket "no ML" stance with "ML must win a benchmark". Published causal models still miss many downbeats, and
  shipping a model raises CPU, size and licence questions (madmom models are non-commercial; Beat This! is MIT).
- Decision: the shipped detector stays signal-processing only. Learned models (e.g. Beat This!) may run in an
  offline tool against `test-data/` as a reference ceiling, outside `npm run verify` and never bundled. A model
  enters the product only through a new ADR, after it wins on `npm run detect:eval` metrics on held-out tracks and
  passes CPU and licence checks.
- Alternatives: keep "no ML" absolute (no ceiling to compare against); adopt a model now (unproven on our music
  and browser budget).
- Consequences: an offline reference tool may need Python or another runtime; that tool is its own decision
  (new dependency → ADR) inside the detection plan.
