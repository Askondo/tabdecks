# Workflow — how TabDecks gets built

This is the working agreement between the human (owner of product intent, architecture and
system logic) and the agents (implementation, testing, review, explanation). It is carried over
from the Graveworks repo, where it was refined over many plans, and adapted to a Chrome MV3
audio extension.

> **Specify outcomes, make key choices explicit, build in vertical slices, verify from the
> outside, and never outsource ownership of system logic.**

---

## 1. The loop at a glance

```mermaid
flowchart LR
    I[Idea / bug / QA note] --> H["docs/ideas/ file<br/>or BACKLOG.md line"]
    H -->|"/session-end proposes Next up,<br/>human takes it"| O[OPEN.md Active line]
    O --> T{Risk tier?}
    T -->|"Low, or a fix<br/>inside contracts"| S
    T -->|Moderate| B["/feature → one brief<br/>one approval"]
    B --> S
    T -->|High| F["/feature → plan file<br/>Product → Arch → Program → Slices"]
    F -->|human approves each level| V["/verify-plan<br/>plan-reviewer agent"]
    V -->|issues| F
    V -->|clean| S["/slice (fresh session)<br/>one vertical slice"]
    S --> C[npm run verify]
    C -->|red| S
    C -->|green| R["/review<br/>code-reviewer agent"]
    R -->|findings| S
    R -->|clean| K[commit]
    K --> P[human QA in Chrome]
    P -->|next slice| S
    P -->|done| E["/session-end + /handoff<br/>(plan done or Now changed)"]
    E --> O
    P -->|escaped bug| M["/postmortem → guardrail"]
    M --> O
```

## 2. Artifacts and who owns them

| Artifact | Purpose | Written by | Approved by |
|---|---|---|---|
| `docs/Business/01_product_vision.md` | What TabDecks is, for whom, its USP | Human (agent drafts) | Human |
| `docs/architecture.md` | Contexts, capture handshake, audio graph, protocol. Always matches code | Agent | Human on change |
| `docs/api/*.md` | Verified platform behaviour (tabCapture, Web Audio, messaging, beat sync, Link) | Agent | Human on change |
| `docs/DECISIONS.md` | Why things are the way they are (ADRs) | Agent drafts | Human accepts |
| `docs/plans/<date>-<name>.md` | One feature/fix, all four design levels plus a log | Agent drafts | Human, per level |
| `docs/plans/OPEN.md` | **Now**: active plans with their next step, one Next up proposal, decisions waiting on the human, the eight-week review date. One line per item, under the size cap (§4) | Agent | Human takes or overrides Next up |
| `docs/plans/BACKLOG.md` | Accepted work that isn't now, one line each under its kind (feature · bug · test-gap · perf · tooling · review-low); parked items name a revisit trigger | Agent | — |
| `docs/ideas/<slug>.md` | One idea in the human's words (Date, Source, Status raw · accepted · parked) and its open questions; `/feature` moves it into a plan's L1 and deletes the file | Agent, on request | Human promotes |
| `docs/systems/<system>.md` | Per-system card: API, invariants, extension recipe | Agent | Human reads via `/handoff` |
| `docs/GUARDRAILS.md` | Escaped failures → the check that now prevents them | Agent | Human |
| `docs/testing.md` | Manual QA checklist (capture can't be automated) | Agent | Human runs it |

**One place per fact.** A memory index that re-describes modules grows into paragraphs and goes
stale. Here the system card *is* the module memory, the plan's log *is* the session note, and the
ADR *is* the rationale. `CLAUDE.md` only points to them. Open work follows the same rule (ADR-004):
each item lives in exactly one of Now, Backlog or an idea file, and the others link to it. A
session reads only Now; the backlog and ideas are read by `/session-end` (backlog), `/feature` and
the eight-week review. `tools/check_tracking.ts` (a `verify` step, blocking like the plan lint)
checks the homes' rules.

## 3. The four design levels

Each level ends with **"Human approval required"** questions. **High** tier: the agent does not
start the next level until they are answered. **Moderate** tier is a **brief**: one file, all four
levels short, written in one go, with one approval stop for the whole brief (under the Moderate
plan-size budget, §4). Levels are never skipped for tier ≥ Moderate.

**Spike track.** When the open question is "can this work at all?" (an engine or platform behaviour, a perf
ceiling, a feel), don't plan around a guess: `/spike <question>`. Time-boxed, on a throwaway branch or worktree,
never merged; it ends with a short finding written into the plan or idea file it serves. `/verify-plan` can send an
uncertain part to a spike instead of another review round.

**Fix track.** A bug from QA or a review that stays inside the current contracts (no new runtime
message, worklet port message, settings field, graph topology change or permission) gets no plan:
its BACKLOG line → `/slice fix <line>` → a failing test first (where the bug is testable in node:
`src/dsp/`, render tests, router, settings), the fix, `npm run verify`, `/review` if it touches
`src/audio/` or the worklet, and one `fix(...)` commit whose body says the cause and the test. A
fix that needs a new contract moves to `/feature`.

| Level | Question | TabDecks-specific must-haves |
|---|---|---|
| **1 Product** | What does the DJ experience, and how do we know it worked? | Which **user and USP row** it serves (product vision §Target Users, §USP). Mouse *and* keyboard-shortcut behaviour. The QA observation that proves it ("deck B stays locked through a drop"). What it costs in latency, CPU or UI space |
| **2 Architecture** | Which contexts and modules change, and how do they talk? | Context placement (mixer page / SW / popup / worklet / Link bridge). New runtime messages, worklet port messages, settings fields. Does it touch **the audio graph topology, the worklet, capture, the message protocol, permissions or the settings schema**? (If yes, the tier goes up.) Audio-thread budget |
| **3 Program design** | What must be fixed before coding? | File plan under `src/`. Typed signatures. Invariants (no clicks: ramps; worklet never throws; `src/dsp` pure). Test plan (dsp unit, render test via node-web-audio-api, router/settings unit) plus the `docs/testing.md` rows it adds |
| **4 Vertical slices** | What is the thinnest audible path? | Slice 1 = one real thing audible and visible in the mixer, crossing UI → engine command → graph/worklet → event → UI. Each slice has a stop condition and a human QA step in Chrome |

Prompts for each level live in the `/feature` skill.

### Design-time habits

- **Ask before assuming.** Before coding, list every consequential choice not in the plan
  (decision · options · recommendation · risk if wrong · blocking?). Blocking ones need a human answer.
- **Write the user-facing sentence first.** If a feature can't be explained as a changelog line or
  a 15-second clip, the product level isn't done.
- **Hear it before you polish it.** No styling pass until the behaviour sounds right on a real tab.

### Verifying and executing a plan

Repeated full plan reviews are a token sink that doesn't converge: a full reread of a large plan
always finds something. So the loop is bounded and the human decides when it ends (details in the
`/verify-plan` skill):

- **Round 1 full, round 2 diff, round 3 targeted** (only the open HIGH findings). A later round is
  full only when the diff changes scope or non-goals, a public message/port/settings contract, context
  ownership, the graph topology, or a slice order that earlier slices rely on. Approval answers and
  test rows never do.
- **`/verify-plan` runs for High plans**, and for a Moderate brief only when it adds a runtime message,
  worklet port message or settings field (then verified after round 1 when it has no HIGH). Other
  Moderate briefs go straight to `/slice`; the slice `/review` and the tests are the backstop.
- **Stop for the human** after round 3 or at the tier's review budget (§4): accept · split · prototype
  the uncertain part in a slice · continue.
- **Severity is about rework.** HIGH means building as written forces rework across slices or breaks a
  contract. Edge cases a slice test can pin are *slice-resolvable*: the test goes into that slice, no
  further round.
- **Plans stay at their altitude.** Contracts, invariants, message shapes and tests; branch-level state
  logic is decided in the slice and pinned by a named test. Split a plan that changes more than two
  major modules (engine, deck chain, transport worklet, sync, Link client, UI shell) or has more than
  three independently valuable slices.
- **Plan lint.** `tools/check_plans.ts` (a `verify` step, blocking: any WARN fails it) checks the header,
  the size budget, that L3's existing files exist, no open approval under verified, and the token total.
  `/verify-plan` passes its output to the reviewer, who skips the existence checks it already did.
- **No clarity rewrite, no final full reread.** The author makes the plan followable before round 1.
- **The Log is short.** One entry per slice or plan session, at most 3 lines: date · what landed ·
  `Deviations / open: …`. Numbers and evidence go in the commit body; the entry names the commit.
- **`/slice` reads part of the plan:** header, L1 Non-goals, every approval answer, L3, its own L4
  section and the earlier `Deviations / open:` lines.

## 4. Risk tiers → autonomy

| Tier | TabDecks examples | Plan? | Review | Human |
|---|---|---|---|---|
| **Low** | UI copy and styling, a default value, a new keyboard shortcut, debug readouts, tools scripts, a new FX *preset* inside an existing plugin; a bug fix inside the current contracts (fix track, §3) | No (a BACKLOG.md line or an OPEN.md Active line is enough) | `npm run verify` (+ `/review` for a fix in `src/audio/` or the worklet) | Spot-check in Chrome |
| **Moderate** | A new FX plugin through the registry, a new UI panel, a new `src/dsp` algorithm behind an existing interface, a refactor inside one module | One brief (§3), one approval | `/review` | Approves the brief, QA's each slice |
| **High** | Audio graph topology, the transport worklet and its port protocol, capture handshake, runtime message protocol, settings schema and migrations, PLL/sync and the MasterClock, the Link bridge protocol, a new entrypoint, anything on the audio thread's hot path | Yes, all levels in full, plus `/verify-plan` | `/review` with `opus`, plus a render or closed-loop test | Approves architecture *and* program design, reads the diff of core files |
| **Critical** | Permissions and the manifest, Chrome Web Store listing, licensing/payment (Gumroad), privacy, DRM/Widevine and platform-ToS questions (`docs/Business/02_legal_risk.md`), anything touching user data | Human-owned | Agents assist only | Human decides and signs off |

When unsure, pick the higher tier. A plan can downgrade its own tier only with a written reason.

**Calibrate the tier by its triggers, not by importance** (evidence review 2026-12-12). High needs one of the High
triggers above, named in the header's `why:`. Here 2 of 2 reviewed plans were High, at
~100–300k review tokens each; across Graveworks, Deathzone and TabDecks it was 49 of 59. Work inside one system
that adds no contract is a Moderate brief, even when it matters a lot. `plan-reviewer` now flags over-tiered plans.

**Plan budgets** (escalation points, not a reason to skip a check). Plan size excludes the Log;
review tokens count every `/verify-plan` round. An oversize plan is split or trimmed before review.
Past the review budget no further round runs without the human (accept, split, prototype or
continue); a round with no HIGH still verifies.

| Tier | Plan size | Review tokens |
|---|---|---|
| Low | no plan | 0 |
| Moderate | ≤ 12k chars | ≤ 120k |
| High | ≤ 50k chars | ≤ 300k |
| Critical | case by case | human-owned |

**Tracking page cap** (the only place this number lives; the tracking lint reads it):

| Page | Cap |
|---|---|
| Now page | ≤ 3,000 characters (`docs/plans/OPEN.md`, rules header included) |

## 5. Sessions and context

Long mixed sessions balloon past 150k tokens and anchor on early guesses.

| Session | Starts with | Ends with |
|---|---|---|
| Plan (`/model opusplan` or Opus) | `/feature <idea>` | Plan file verified by `/verify-plan`, committed |
| Execute (fresh, `/clear`) | "Execute slice N of `docs/plans/<file>`" → `/slice` | Green `npm run verify`, `/review` clean, commit, **stop** |
| Review | `/review` spawns a fresh-context agent automatically | Findings list |
| Debug / incident | Symptom + `docs/GUARDRAILS.md` + relevant system card | Root cause, fix, `/postmortem` |

**Session size** (evidence review 2026-12-12). 96% of all tokens were cache reads: the conversation re-read every
turn. Sessions over 20M tokens carried 100% (one 43M-token session) of this repo's usage, and some ran 20–48 hours. One slice or task
per session, `/clear` between them; the `context_guard` hook reminds past ~120k tokens of context.

**Parallel work.** Independent slices or spikes can run at the same time in separate git worktrees, one session each.
Never two sessions on the same files; merge one at a time, each with green checks.

Every session opens with `/session-start` (where things stand, what to run first) and, if it changed
code or decisions, closes with `/session-end`.

Feed each session **the approved artifacts**, not the transcript of the previous one.

## 6. Verification ladder ("back pressure")

Strongest first. Prefer to prove things with the higher rungs.

1. **Deterministic DSP tests**: pure `src/dsp/` functions in node (`test/dsp/`), including closed-loop
   simulations (PLL: no oscillation, steady rate).
2. **Render tests**: real Web Audio graphs rendered offline with `node-web-audio-api` (`test/render/`):
   frequency response, crossover sums, no clicks at a ramp.
3. **Unit tests** on engine-side logic that runs in node (router, settings, registry, beat grid, sync engine).
4. Static checks: `svelte-check` + TypeScript strict, `tools/boundaries.ts`, the production build.
5. **Manual QA in Chrome** (`npm run build && npm run chrome`, `docs/testing.md`): capture, latency,
   stability drills, musical QA on real content. Capture needs a user gesture, so this rung can't be automated.
6. LLM review (`/review`).
7. The agent saying it's done. **This counts as nothing on its own.**

## 7. Definition of done

A slice/feature is done when all *applicable* items hold. The final report lists each one with evidence.

- [ ] Acceptance criteria mapped to tests or observed evidence
- [ ] `npm run verify` green (paste the summary line)
- [ ] Public interfaces typed; no `any` at a module boundary
- [ ] At least one automated test covers the core rule (dsp, render or unit)
- [ ] Every audible param change goes through `ramps.ts` (no zipper noise or clicks)
- [ ] Worklet `process()` still never throws and always returns `true`
- [ ] Message protocol changes mirrored in `docs/api/messaging.md` and `docs/architecture.md`
- [ ] Settings schema change: version bump + migration + a test loading the previous version
- [ ] Engine methods the UI calls are guarded; new panels sit inside `<svelte:boundary>`
- [ ] Audio-thread cost considered (no per-block allocation in `process()`)
- [ ] `docs/testing.md` has a row for the new behaviour, and the human ran it
- [ ] System card updated, including "how to extend". `docs/architecture.md` updated if structure/flow changed
- [ ] `/review` run (tier ≥ Moderate), findings resolved or explicitly deferred to `BACKLOG.md` (`review-low` or `test-gap`)
- [ ] Final report: changed files · commands + results · design deviations · residual risks · next slice

## 8. Failure → guardrail

When something escapes (QA bug, glitch, click, sync drift, capture failure, wrong agent assumption):

1. Diagnose the technical cause *and* the process gap.
2. Ask which earlier artifact would have caught it: acceptance criterion, invariant, test, boundary
   rule, `.claude/rules` line, reviewer checklist item or hook.
3. Add the **smallest durable** one of those.
4. Log it in `docs/GUARDRAILS.md` (one row), which is what `/postmortem` does.

## 9. Keeping the human in command of the system

Agents may write most of the code, but the human must be able to answer "if X happens, what runs
next and why?" for every core system. After each system lands, `/handoff` produces a runtime-flow
explanation, a sequence diagram, the three key invariants, the two likeliest failure modes, and
**five questions for the human**. Wrong answers point at the design or the doc to fix, not at the human.

Every eight weeks (date in OPEN.md) an **evidence review** reads the commit mix
(`git log --since=<last review> --pretty=%s`) and plan sizes as evidence, decides continue / simplify /
pivot and sweeps `BACKLOG.md` (review LOWs included) and `docs/ideas/`: keep · drop · promote. If the
next change keeps getting harder, stop adding features and schedule a simplification plan.

## 10. Anti-patterns (seen before)

- One giant prompt → one giant diff. Use slices.
- "Tests pass, so the design is fine." Check boundaries, the audio thread and the cost of the next change too.
- Silent product decisions by the agent. They surface as "Human approval required" items.
- Author reviewing its own work. Reviews always run in a fresh context.
- Memory/docs that snapshot values (a config mirror goes stale within weeks).
- A plan left only in chat, a temp dir or `~/.claude/plans/`.
- A four-level plan for a bug fix (use the fix track, §3), or a standalone `docs` commit for a QA note
  or an answer (it rides with the next code or session-end commit).
- Done items left in OPEN.md, or prose growing there. A done item leaves the same session (plan to
  `plans/done/`); anything longer than 2 lines goes to an idea file or the plan and is linked.
- A control loop "fixed" with a slew limit or deadband (GUARDRAILS 2026-06-13): use a real loop filter
  and prove it with a closed-loop test.
- Every plan marked High "because it matters" (tier inflation, §4), and day-long sessions (§5).

## 11. Enforcement (gates over prompts)

Rules that can be checked automatically are, so they hold even when an instruction is missed (evidence review
2026-12-12):

| Gate | Where | Blocks |
|---|---|---|
| Stop hook | `.claude/hooks/stop_check.*` | The agent ending a turn with `npm run verify:fast` red on uncommitted changes |
| pre-commit | `.githooks/pre-commit`, installed with `cp .githooks/pre-commit .git/hooks/` | A commit with fast checks red |
| Context guard | `.claude/hooks/context_guard.*` | Nothing; reminds to `/clear` past ~120k context tokens |
| Secret scan | gitleaks in GitHub Actions | A push that leaks a key or token |
| Dependabot | `.github/dependabot.yml` | Stale actions and packages (updates still go through the normal checks) |
| Agent evals | `python tools/run_evals.py` (costs tokens; after editing an agent, and at the eight-week review) | A `plan-reviewer` that stops catching the planted defects in `docs/evals/` |

The eight-week evidence review runs `python tools/workflow_stats.py` (commit mix, fix share, plan review rounds and
tokens, session token use). Keep `cleanupPeriodDays` at 120 in `~/.claude/settings.json` so sessions stay countable.

