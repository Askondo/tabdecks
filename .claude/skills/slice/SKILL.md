---
name: slice
description: Implement exactly one vertical slice of an approved plan, or one fix-track bug from BACKLOG.md, run checks, get an independent review, commit, and stop with an evidence report. Use in a fresh execute session.
argument-hint: <docs/plans/<file>.md> <slice number> | fix <BACKLOG.md line text>
model: sonnet
---

# /slice

You are implementing an **approved design, not redesigning it.**

## Fix track (argument `fix <BACKLOG line>`, `WORKFLOW.md` §3)

No plan. Read the BACKLOG line, its linked plan's `Deviations / open:` lines, the system card and the
`GUARDRAILS.md` rows. If the fix needs a new runtime message, worklet port message, settings field, graph
topology change or permission, stop and suggest `/feature`. Otherwise: write a test that fails for the bug
(where it is testable in node), then the smallest fix, then steps 4–5 below (`/review` if it touches
`src/audio/` or the worklet). Remove the BACKLOG line and commit once: `fix(<scope>): … — <cause>`, the body
naming the cause and the test. Skip steps 6–7 unless a card or contract text changed. Report as in step 9.

## Preconditions (stop if any fail)

- Plan Status is `verified`, `approved` (a Moderate brief, no verify needed) or `slice N-1 done`.
  Otherwise tell the user to run `/verify-plan` (High) or finish the brief's approval first.
- Read **only** these parts of the plan: the header, the L1 Non-goals, every Human-approval answer, L3,
  this slice's L4 section, and the `Deviations / open:` lines of earlier Log entries (Grep for them, don't
  read the whole Log). Read L1/L2 rationale only where L3 points to it. Then the files in the L3 file plan,
  the relevant system cards, `docs/api/*.md` sections and `docs/GUARDRAILS.md` rows. Don't rely on earlier
  chat context.

## Steps

1. **Restate** the slice: audible/visible behaviour, files to touch, stop condition.
2. **Ambiguities:** list anything the plan doesn't pin down. If any is blocking, ask and stop.
   Non-blocking ones: choose the conservative option and log it as a deviation.
3. **Implement the smallest diff** that makes the slice work end to end:
   - Only files in the L3 plan. Anything else is a deviation that needs a reason.
   - Strict TypeScript, Svelte 5 runes. Platform calls verified in `docs/api/`. Audible changes via
     `ramps.ts`; worklet `process()` never throws.
   - No new dependency, entrypoint, permission or public contract change without approval.
   - Add the tests the slice names. Never weaken or delete assertions to go green.
4. **Verify:** `npm run verify`. On red: fix, up to 2 attempts per distinct failure. Then stop and report.
   Don't patch a patch. Prefer `git restore`/`git stash` and rethink.
5. **Review** (tier ≥ Moderate): run the `/review` flow on the working tree for this slice. Fix HIGH
   findings. MEDIUM/LOW: fix, or defer to `docs/plans/BACKLOG.md` (`review-low`, or `test-gap` for a
   missing test) with a reason.
6. **Update docs touched by the slice:** system card (create from `docs/systems/_TEMPLATE.md` on a system's
   first slice), `docs/architecture.md` diagrams, `docs/api/messaging.md`, `docs/testing.md` rows.
7. **Append one entry to the plan Log**, at most 3 lines: date · slice N · verify summary · review result,
   ending with `Deviations / open: …` (`none` if empty). Measurements and evidence go in the commit body.
   Set Status `slice N done` and update the plan's OPEN.md Active line (next step), plus any new BACKLOG lines.
8. **Commit** the slice with its docs in the same commit: `feat(<scope>): <slice behaviour> — <detail>`
   (or fix/test/…; scopes in CLAUDE.md), staging files by name. This closes an execute session;
   `/session-end` is only needed when the plan is done or decisions changed.
9. **Stop and report**, no next slice:
   - Changed files
   - Commands run + results (exact summary lines)
   - Acceptance-criteria evidence
   - Design deviations
   - Residual risks
   - **How the human QA's it**: `npm run build && npm run chrome`, which tabs, which clicks/keys, what they
     should hear and see, and which `docs/testing.md` rows to tick
   - Proposed next slice
