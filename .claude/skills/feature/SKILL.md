---
name: feature
description: Start or continue a plan in docs/plans/. High tier goes through the four design levels (Product → Architecture → Program design → Vertical slices), ONE level per invocation with a human approval stop; Moderate tier is one short brief with one approval stop. Use when the user proposes a feature, control, FX, sync behaviour or a fix that needs a new contract (plain bug fixes take the fix track, WORKFLOW §3).
argument-hint: <idea in a sentence> | <path to existing plan>
---

# /feature

Design before code (`docs/WORKFLOW.md` §3). **Never write implementation code in this skill.**
Plans live in `docs/plans/`, never only in chat or in `~/.claude/plans/`.

## Steps

1. **Resolve the plan.**
   - Argument is a path under `docs/plans/` → open it, find the first level whose "Human approval
     required" items are not all answered. That is the level to work on.
   - Otherwise → create `docs/plans/<today YYYY-MM-DD>-<kebab-name>.md` from `docs/plans/_TEMPLATE.md`,
     and add an Active line to `docs/plans/OPEN.md` linking it. Started from an idea file
     (`docs/ideas/<slug>.md`): move its text into L1 (your words, open questions as approval questions)
     and delete the file (git keeps it). Started from a `BACKLOG.md` line or the Next up proposal: remove
     that line. If the human has already answered a level's questions in chat, record the answers in the
     plan, tick the boxes, then move to the next level.
   - A plan split off an earlier one (`Inherits:` set) keeps a short L1: link the parent's product
     decisions, state only this plan's acceptance criteria and non-goals.
2. **Classify the tier** (`WORKFLOW.md` §4) and write it with a one-line reason. If Low, or a bug fix
   inside the current contracts (fix track, `WORKFLOW.md` §3), say so and suggest `/slice fix <line>` on
   its BACKLOG line instead. Stop unless the user wants a plan anyway. Critical: say the human owns it and
   only help draft.
   - **Moderate → brief.** Fill L1–L4 in one go, each level a few lines (steps 3–5 still apply, briefly),
     keep it under the Moderate plan-size budget, then stop once with all approval questions together.
     After approval set Status `approved`; skip `/verify-plan` unless the brief adds a runtime message,
     worklet port message or settings field, and tell the user: *`/clear`, then `/slice <path> 1`.*
3. **Gather only what this level needs.**
   - L1: `docs/Business/01_product_vision.md`. Then spawn `product-critic` on the draft and fold its
     questions into "Human approval required".
   - L2: `docs/architecture.md`, `docs/api/*.md` for the areas touched, `docs/DECISIONS.md`, relevant
     `docs/systems/*` cards and `docs/GUARDRAILS.md` rows. Use Explore subagents for code sweeps.
   - L3: the actual files it will touch. Verify every platform API against `docs/api/` (or spawn
     `api-docs-reader`); a behaviour the docs don't cover is verified and added there. Signatures typed.
   - L4: slices from L1 criteria. Slice 1 is the thinnest audible/visible path.
4. **Fill that one level** in the plan file. Compact. Tables, signatures and Mermaid over prose.
   Reviewable in under 10 minutes.
   - **L4 only, before step 6: size and clarity self-check.** Plan size (Log excluded) within the tier
     budget (`WORKFLOW.md` §4; `npx tsx tools/check_plans.ts <path>` reports it); if not, trim, or ask
     the human to split (a split this late reopens L2's approval). Then check that a fresh session
     following `/slice`'s reading list finds everything on it without the chat.
5. **List consequential choices not yet specified** under "Human approval required", each with:
   decision · options · recommendation · risk if wrong · blocking?
   - **End of L2: split gate** (thresholds in `WORKFLOW.md` §3 "Plans stay at their altitude"). One plan
     per independently testable architectural commitment, not per product feature. Over a threshold, or
     L3 would exceed the tier's plan-size budget (§4): propose the split as an approval question. Each
     later plan sets `Inherits:` and builds on the public contracts of the previous plan once its slices
     are done (real code, not predictions).
6. **Stop.** Show the level's summary and the approval questions in plain prose. High tier: do not
   continue to the next level in the same turn, even if it seems obvious.
7. After L4 is approved (High): set Status to `ready for verification` and tell the user to run
   `/verify-plan <path>`.

## Level prompts (what "good" looks like)

- **L1**: problem, user-facing sentence, behaviour by mouse *and* keyboard shortcut, success signal
  observable in QA, guardrails (latency, no clicks, sync lock, CPU), non-goals, observable acceptance
  criteria. Flag assumptions instead of inventing product decisions.
- **L2**: modules/contexts table, sequence diagram (UI → engine → graph/worklet → event → UI), runtime
  messages / port messages / settings fields added, "touches topology/worklet/capture/protocol/
  permissions/settings?", audio-thread budget, ≥2 alternatives with trade-offs. Prefer existing patterns
  (FX registry, `ramps.ts`, guarded engine commands, `MasterClock`).
- **L3**: file plan with one-sentence responsibilities, typed signatures (no bodies), messages, invariants,
  audio-thread rules, error/log/UI-feedback behaviour, test list with what each proves, `docs/testing.md`
  rows, decision log. **Altitude:** no branch-level state logic. Write instead "decided in slice N, pinned
  by `<test name>`: <the invariant it must satisfy>".
- **L4**: slices with audible/visible behaviour, verification, stop condition, human QA step in Chrome.
  Mechanical inventories are produced by the slice that needs them, not kept in the plan.
