---
name: verify-plan
description: Run the adversarial plan-reviewer agent against a docs/plans/*.md file in a bounded loop (round 1 full, round 2 diff, round 3 targeted, then the human decides), relay findings, apply the mechanical ones and mark the plan verified when no HIGH is open.
argument-hint: "[docs/plans/<file>.md]  (default: most recently modified plan)"
---

# /verify-plan

Runs for **High** plans, and for a Moderate brief only when it adds a runtime message, worklet port
message or settings field (`WORKFLOW.md` §3); for any other Moderate brief, say so and point to `/slice`.

Each invocation is one **round**. Round 1 is a full review, round 2 reviews the diff, round 3 audits only
the HIGH findings still open. After round 3, or once the tier's token budget is spent, the **human
decides**. There is no clarity rewrite and no final full reread: the slice `/review` and the tests are the
backstop.

1. Resolve the plan path from the argument, or the most recently modified `docs/plans/*.md` (excluding
   `OPEN.md`, `BACKLOG.md`, `_TEMPLATE.md`, `done/`). Abort clearly if it doesn't exist.
2. **Round, budget, gate.**
   - N = 1 + the number of `/verify-plan round` entries in the plan's Log.
   - Budget from the tier (`docs/WORKFLOW.md` §4). Spent = the tokens of every earlier
     `/verify-plan round` Log line of this plan.
   - **Stop without spawning** and ask the human (accept · split · prototype in a slice · continue) when
     N ≥ 4 or spent ≥ budget, unless a `<date> · Human: continue verification (<reason>)` line comes after
     the last `/verify-plan round` line. When the human says continue, append that line yourself, then run
     the round.
3. **Pick the mode.**
   - N = 1: **full**. N = 2: **diff**. N ≥ 3: **targeted** (only the open HIGH findings and the text that
     fixes them).
   - For N ≥ 2, **full** instead only when the diff changes one of these (name it in the Log line): product
     scope or non-goals · a public message, port or settings contract · context ownership or dependency
     direction · the graph topology · slice order, so that an earlier slice's assumptions break. Approval
     answers, test rows, wording and the size of the diff never trigger full mode.
   - **Full** also when there is no snapshot (step 4). Say so.
   - The diff leaves out the Log: with `C = .claude/cache/verify-plan`, run
     `sed '/^## Log/,$d' <plan> > $C/<plan name>.current.md`, then
     `git diff --no-index $C/<plan name>.md $C/<plan name>.current.md`.
4. **Snapshot, then spawn.** Create `.claude/cache/verify-plan/` if missing (git-ignored, survives `/clear`)
   and write the plan without its Log there as the snapshot `<plan name>.md` (the same `sed` as step 3),
   overwriting the last one. Previous findings for the prompt = the findings file minus the items step 6
   closed (FIXED, slice-resolvable, accepted by the human). Run
   `npx tsx tools/check_plans.ts --list-paths <path>` and keep its output lines for this plan (`PATHS` and
   `WARN`) as the **lint block**; append it to the prompt below as `Plan lint:` followed by those lines.
   Spawn `plan-reviewer` with `model: opus` when the tier is High and the mode is full or targeted,
   otherwise `model: sonnet`:
   - Full:
     ```
     Review this plan for correctness issues. Plan file: <path>
     Mode: full. Check every file reference, platform API claim, context/audio-thread rule, tier, slice
     shape, test mapping and approval against the repo and docs, as your instructions describe.
     ```
   - Diff:
     ```
     Review this plan for correctness issues. Plan file: <path>
     Mode: diff (round <N>). Previous round's findings:
     <findings file content>
     Changes since that round:
     <diff>
     Check that each finding is fixed, then review every section the diff touches and anything those
     sections reference, as your instructions describe.
     ```
   - Targeted:
     ```
     Review this plan for correctness issues. Plan file: <path>
     Mode: targeted (round <N>). Open HIGH findings:
     <the HIGH findings still open>
     Changes since the last round:
     <diff>
     Check only whether each of these is fixed and whether its fix breaks a contract or invariant.
     ```
5. Print the reviewer's output verbatim, without editorializing, and save it as
   `.claude/cache/verify-plan/<plan name>.findings.txt`. Append a Log line:
   `<date> · /verify-plan round N (<full[: trigger]|diff|targeted>, <model>): <k> issues (<h> HIGH, <s>
   slice-resolvable), ~<subagent tokens>k tokens, total ~<spent + this round>k / budget <budget>k`, plus
   what was applied (step 6). Count only ISSUE lines.
6. **Apply.**
   - **Slice-resolvable**: add the reviewer's test to that slice's Verification line (or the L3 test
     list). It is closed; no further round is spent on it.
   - **Mechanical** (a wrong path, a missing doc update, stale text): apply the smallest text that closes it.
   - **Everything else**, including any fix that needs a new rule, state field or decision: ask the human,
     with a recommendation (fix / accept / defer). Accepted MEDIUM/LOW findings are recorded in the plan.
7. **Next step**, first match wins:
   - A HIGH is open, and either N ≥ 3 or the total including this round ≥ budget: stop. The human decides:
     accept (log the reason) · split the plan · prototype the uncertain part in a slice · continue.
   - A HIGH was found: once the answers are applied, the user re-runs `/verify-plan`. Stop.
   - Tier High, N = 1, and step 6 changed plan text for anything other than slice-resolvable items: the
     user re-runs `/verify-plan` (round 2 checks those fixes). Stop.
   - Otherwise (no HIGH): go to step 8 once the questions are answered.
8. **Verified** when every HIGH is fixed or accepted by the human, and every "Human approval required" box
   is ticked or answered (check the boxes yourself). Set Status to `verified`, then run
   `npx tsx tools/check_plans.ts <path>` and show any `WARN` for this plan to the human, who fixes or
   accepts each. Append `<date> · verified by plan-reviewer` (or `verified (human: accept, <reason>)`), and
   tell the user: *verified, run `/clear`, then in a fresh session: `/slice <path> 1`.*
