---
name: check
description: Run all automated checks (boundaries, plan + tracking lint, svelte-check/TypeScript, vitest, production build) via tools/check.ts and explain any failures. Use before claiming any task is done.
argument-hint: "[--fast]"
---

# /check

1. Run `npm run verify` (or `npm run verify:fast` when `$ARGUMENTS` is `--fast`: skips the build).
2. Paste the final summary line (`check: N passed, M skipped, K failed`) verbatim.
3. For each FAIL: the step, the first relevant error lines, the likely cause, and the fix.
   - `boundaries`: an architecture rule broke (CLAUDE.md Key Rules). Move the code to the right context;
     never loosen the checker to pass. A self-test failure means the checker itself broke.
   - `check_plans` / `check_tracking`: fix the plan header, size, paths or approvals; the Now/Backlog/idea
     rules are in `docs/WORKFLOW.md` §2 and §4.
   - `typecheck`: svelte-check + strict TypeScript. Fix the types; no `any` or `// @ts-ignore` without a
     comment giving the reason.
   - `tests`: read the failing assertion. Never loosen or delete it; a render-test tolerance change needs a
     reason in the commit body.
   - `build`: `wxt build` failed (manifest, imports, worklet bundle).
   - Tool not found: point to `npm install`.
4. SKIP lines are fine only when the reason says there's nothing to check yet or `--fast`. Mention them anyway.
