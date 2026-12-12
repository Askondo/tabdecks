# TabDecks

Chrome MV3 extension — DJ mixer for tab audio. Capture two Chrome tabs (one per deck), mix in a dedicated window: volume, 3-band EQ with kills, crossfader, timeshift transport (pause/scrub/varispeed, brake, stutter), beat grid + PLL sync, Ableton Link, extensible insert FX. TypeScript, Svelte 5, WXT, Web Audio. Solo developer: **agents implement, the human owns product intent and system logic**.

## Project Map

```
wxt.config.ts                 Manifest (permissions, CSP) + WXT build config
src/entrypoints/
  background.ts               Service worker — STATELESS relay, mixer window lifecycle
  popup/                      Action popup: "Capture to Deck A/B"
  mixer/                      The DJ window — owns the AudioContext and ALL audio state
  transport-worklet.ts        AudioWorklet processor (unlisted script → worklets bundle)
src/audio/
  capture.ts                  getMediaStreamId + getUserMedia (mixer page only)
  engine.ts                   AudioEngine: graph owner, guarded command API
  deck.ts                     Per-deck chain: source → transport → trim → EQ → FX → fader
  transport.ts                Main-thread side of the transport worklet
  eq.ts / crossfader.ts / master.ts / meters.ts / routing.ts
  ramps.ts                    setTargetAtTime helpers (+ rampAt for quantized scheduling)
  beatgrid.ts                 Per-deck beat grid (detect/tap/override/nudge, grid math)
  detection-driver.ts         Detection cadence (estimates, re-lock, phrase) — shared with tools/detect-eval
  sync.ts                     PLL deck-to-deck tempo+phase sync; MasterClock abstraction
  link-client.ts              Ableton Link via the native-messaging bridge; MasterClock
  fx/                         FX plugin framework (types, registry, wrapper, echo, …)
src/dsp/                      PURE TS, no Web Audio types — unit-testable DSP
                              (transport, onset-detect, tempo-induction, pll, clock-offset, …)
src/messaging/                Typed runtime message protocol + router
src/lib/components/           Svelte UI components
src/lib/stores/               Svelte 5 runes bridges to engine events
src/settings/storage.ts       chrome.storage.local — settings only, versioned schema
test/{dsp,render,unit}/       vitest: pure DSP · offline-rendered graphs (node-web-audio-api) · node-side logic
tools/check.ts                ALL automated checks (npm run verify) + boundaries / plan / tracking lints
tools/launch_chrome.ts        Dev launcher (config: tools/dev.local.cfg, gitignored)
tools/link-bridge/            Ableton Link native-messaging host: bridge.mjs + install/uninstall
tools/testpage/tone.html      Test tone + click track for latency measurement
tools/detect-eval/            Offline detection scoring vs Traktor grids on test-data/ (gitignored)
```

## Where things are (docs)

| Path | What |
|---|---|
| `docs/Business/01_product_vision.md` | Target users, USP, roadmap. **Product truth** |
| `docs/architecture.md` | Context diagram, capture handshake, audio graph, worklet port + message protocol. **Keep current** |
| `docs/api/` | Verified platform behaviour (see API Reference). Never guess |
| `docs/DECISIONS.md` | ADR log. Never silently contradict an Accepted decision |
| `docs/GUARDRAILS.md` | Every escaped bug and the guardrail it produced. Read before touching that area |
| `docs/systems/<system>.md` | One card per system: purpose, public API, invariants, how to extend |
| `docs/plans/OPEN.md` | **Now: what's active and next** (Next up proposal, decisions waiting on you). Plans live beside it |
| `docs/plans/BACKLOG.md` | Accepted work that isn't now, one line each by kind |
| `docs/ideas/` | One file per idea, your words; `/feature` moves it into a plan |
| `docs/WORKFLOW.md` | The full process: four design levels, risk tiers, definition of done |
| `docs/testing.md` | Manual QA checklist (capture can't be automated) |

## Commands

```bash
npm run verify       # ALL checks: boundaries, plan + tracking lint (a WARN fails), svelte-check + TS, vitest, wxt build
npm run verify:fast  # same without the production build
npm run dev          # WXT dev mode with HMR
npm run build        # production build → .output/chrome-mv3
npm run chrome       # launch Chrome for Testing with built extension + test-tone pages
npm run check        # svelte-check + TypeScript only
npm run test         # vitest only (unit + dsp + render)
npm run zip          # package for distribution
npm run detect:eval  # score detection on test-data/ tracks; report + delta in test-data/reports/
npm run link:install # install the Ableton Link bridge (Carabiner + native-messaging host)
npm run link:uninstall
```

`npm run verify` is the back-pressure signal (CI runs it too). A task is not done until it passes. Report the exact summary line.
Machine paths in `tools/dev.local.cfg` (gitignored — copy from `.example`).

## Workflow (details: `docs/WORKFLOW.md`)

0. **Open every session with `/session-start`** (read-only: git state, OPEN.md only, active plans, the suggested first command).
1. **Design before code, sized to the tier.** A bug fix inside the current contracts takes the **fix track** (no plan: BACKLOG line → `/slice fix <line>`, failing test first). Moderate work gets one **brief** at `docs/plans/YYYY-MM-DD-<name>.md` from `docs/plans/_TEMPLATE.md` with one approval stop. High work gets the full plan: `/feature` drives it through Product → Architecture → Program design → Vertical slices and **stops for approval between levels**. Never only in chat, never in `~/.claude/plans/`.
2. **Verify High plans** with `/verify-plan` (adversarial `plan-reviewer` agent): round 1 full, round 2 diff, round 3 only the open HIGH findings, then the human decides. A Moderate brief is verified only when it adds a runtime message, worklet port message or settings field.
3. **Execute in a fresh session** using only the plan file. `/slice` builds **one** vertical slice (audible in the mixer), runs `npm run verify`, then stops and reports. Never build horizontally (all DSP → all engine → all UI).
4. **Independent review** with `/review` (`code-reviewer` agent, fresh context) for tier ≥ Moderate.
5. **Close the loop.** `/slice` logs and commits its own slice. `/session-end` runs when a plan is done, a plan session ends or Now/Backlog/decisions changed; it updates OPEN.md and BACKLOG.md (and proposes Next up), the plan log, system cards, `docs/architecture.md`, `docs/api/` and DECISIONS. Run `/handoff` after a system lands so the human can explain it back.
6. **Escaped bug → `/postmortem`**, which adds the smallest durable guardrail (test, boundary rule, doc, rule line).

High tier = audio graph topology, the worklet and its port protocol, capture, message protocol, settings schema, sync/PLL, Link bridge, new entrypoint. Permissions/manifest, store, payments and legal are **Critical**: the human decides.
- **Unknown feasibility → `/spike`** (time-boxed, throwaway branch; the finding goes into the plan). **Tier by triggers,
  not importance** (WORKFLOW §4). **Gates** (WORKFLOW §11): a Stop hook and pre-commit run `npm run verify:fast`; CI scans
  for secrets. Eight-week review: `python tools/workflow_stats.py`; after editing an agent: `python tools/run_evals.py`.
- **Habits** (`.claude/rules/agent-habits.md`, always loaded): smallest complete change, evidence before claims, check
  review findings before acting. Unknown cause → `/debug` before any fix. `/grill` stress-tests an idea; `/wait-what`
  re-explains the last reply in plain prose.

## Architecture Reference

`docs/architecture.md` — extension context diagram, capture-handshake sequence, audio-graph diagram, message protocol table. **Update it when** adding/removing an entrypoint, adding a message type, or changing the audio graph topology.

## API Reference

**Always read local docs before writing API calls — never guess** (or ask the `api-docs-reader` agent).

- `docs/api/tabcapture.md` — verified chrome.tabCapture behavior (streamId lifetime, muting, activeTab grants)
- `docs/api/webaudio_notes.md` — node quirks, AudioWorklet contract, param-ramp rules
- `docs/api/messaging.md` — runtime message protocol (mirror of `src/messaging/protocol.ts`)
- `docs/api/beatsync.md` — beat grid, BeatClock/PLL, quantize boundaries, loops, "no warping the live edge"
- `docs/api/link_carabiner.md` — Ableton Link via Carabiner: TCP protocol, native-messaging channel, install

A platform behaviour the docs don't cover is verified (MDN / Chrome docs / a render test) and then added there.

## Key Rules

Rules marked ⚙ are enforced by `tools/boundaries.ts` (part of `npm run verify`).

- ⚙ **The mixer page owns all audio.** MediaStreams cannot cross documents — never move capture or graph code into the SW/popup, never add an offscreen document.
- **The service worker is stateless.** Chrome kills it at will; it may only relay messages and open the mixer window.
- ⚙ **streamId is single-use and expires in seconds** — acquire and consume back-to-back in the same task (`src/audio/capture.ts` is the only place this happens).
- **All audible param changes go through `ramps.ts`** — raw `.value` writes cause zipper noise/clicks (only a node's initial value while it is being built is exempt).
- ⚙ **Worklet `process()` must never throw and always return `true`** — wrap the body in try/catch, latch to passthrough on error.
- ⚙ **`src/dsp/` stays pure TS** — no Web Audio / DOM / chrome types, so vitest can run it in node.
- ⚙ **Permissions stay `tabCapture, activeTab, storage, nativeMessaging`** — never add `tabs`, `scripting`, `offscreen`, or host_permissions. (`nativeMessaging` was added in T4 solely for the Ableton Link bridge — Link is UDP multicast and cannot run in-page; the host's `allowed_origins` is pinned to our fixed extension ID.)
- ⚙ **`src/dsp/` is pure TS, but the Link bridge is plain `.mjs`** — `tools/link-bridge/*.mjs` runs in standalone Node (native-messaging host), so its testable logic lives in `protocol.mjs` (+ `.d.mts`) and is imported directly by vitest; never import it from extension code.
- **UI errors must never reach the graph** — engine methods are guarded; panels sit inside `<svelte:boundary>`.
- Svelte 5 runes (`$state`/`$derived`/`$effect`) — no legacy stores in new code.
- **No new dependency, entrypoint or permission** without an ADR in `docs/DECISIONS.md`.
- **Don't weaken tests or delete assertions** to make checks pass. Stop and report instead.
- **Revert failed experiments** instead of patching a patch. After 2 failed fix attempts, stop and diagnose with the human.
- **Control loops get a real loop filter and a closed-loop test**, never a slew clamp or deadband (GUARDRAILS 2026-06-13).
- **Docs hold names, purposes and rules, never copied values.** Constants drift, and git has the history.

Path-scoped detail lives in `.claude/rules/` (dsp, audio, extension, ui, tests, link-bridge).

## Message Protocol

`src/messaging/protocol.ts` is the single source of truth (discriminated union). Flow: popup `assignDeck` → SW → ensure mixer open (ping-poll) → SW `captureDeck` → mixer captures. Update `docs/api/messaging.md` together with the protocol.

## Git

- Commit directly to the current branch (solo repo). Don't create branches unless asked.
- One commit per working increment (each green slice), staging files by name.
- Convention: `type(scope): subject — detail` · types: feat fix docs refactor chore test style perf · scopes: capture, engine, transport, eq, fx, sync, dsp, link, ui, mixer, popup, repo, tools, docs
- Docs ride with code: QA notes, answers, BACKLOG lines and Log entries go in the next `feat/fix` or session-end commit. A standalone `docs` commit only for an approved plan or a session end.
- Tag every build a tester or the store gets: `git tag release-<YYYY-MM-DD>`.

## Code search (ADR-007)

- **Exact name** (`phaseSnap`, who calls `rampAt`): `Grep`, `files_with_matches` first.
- **Concept** ("where does the PLL correct the rate?"): `mcp__code-context__query_repo`, then `Read` only the lines it points to. Always pass `repoUrl: "file://D:/Repositories/TabDecks"`, `compact: true`, `semanticSearch`, `keywordsSearch: []`, `limit` 2–3. **Never pass `branch`** (it runs `git checkout` on the real working tree; a hook denies it).
  - Code: `filePatterns: ["src/**/*.ts", "src/**/*.svelte"]`. Tests: `["test/**/*.ts"]`. Files at a folder's top level need `dir/*.ext` (`dir/**/*.ext` requires a subfolder).
  - The index follows HEAD: uncommitted edits aren't searchable and results may be stale. `Read` before acting.
  - First query on the repo (~2 min) and the first after a commit re-index. A hook starts Ollama on demand.
- **TS symbols**: `code-index` `get_symbol_body` / `get_file_summary` after `set_project_path` and `build_deep_index` (both once per session).

## Voice (ADR-008)

The `caveman` plugin makes replies terse by default (`.caveman.json`), subagents included. **Plain, full prose** instead for: `/handoff`, `/feature` plan levels and briefs, findings relayed from `/verify-plan` and `/review`, any question or decision put to the human, and anything written to a file (docs, plans, commit messages). Code, commands, paths and `npm run verify` output stay exact either way. `/caveman off` for a session if terse gets in the way.

## Context hygiene

- One slice or task per session: 96% of tokens are the conversation re-read every turn (WORKFLOW §5). The
  `context_guard` hook reminds past ~120k tokens.
- Plan sessions and execute sessions are separate. `/clear` between them and feed only the plan file.
- Use subagents for sweeps (Explore, `api-docs-reader`) so file dumps stay out of the main context.
- `Grep` with `files_with_matches` first, then `Read` with `offset`/`limit`. Read a system card before its code. No recursive directory listings.
- When compacting, preserve: active plan path, current slice, modified files, last `npm run verify` result.
