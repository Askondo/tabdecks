---
name: postmortem
description: Turn an escaped failure (QA bug, click/glitch, sync drift, capture failure, crash, wrong agent assumption) into the smallest durable guardrail, and log it in docs/GUARDRAILS.md. Use after diagnosing or fixing any bug that reached QA or a commit.
argument-hint: <symptom in one sentence>
---

# /postmortem

1. **Evidence first.** Collect the console output (mixer window DevTools, the SW's console in
   `chrome://extensions`, the Link bridge's stderr), repro steps, the content that triggered it (site,
   BPM), SyncScope/debug-panel readings, and the commit range.
2. **Technical root cause.** State it with file:line. If not yet fixed, fix via a normal slice/plan (tier by
   risk) and include a regression test that fails before and passes after (dsp, render or unit; for a
   control loop, a closed-loop simulation).
3. **Process gap.** Which artifact should have caught it earlier? Pick one: L1 acceptance criterion ·
   invariant in a system card · dsp/render/unit test · `tools/boundaries.ts` rule · `docs/api/*.md` entry ·
   `docs/testing.md` row · `.claude/rules/*` line · reviewer checklist item (`.claude/agents/*`) · hook ·
   CLAUDE.md Key Rule.
4. **Add the smallest durable guardrail** of that kind. Prefer executable checks (tests, boundary rules)
   over prose rules.
5. **Log one row** in `docs/GUARDRAILS.md`: date · area · what escaped · root cause · guardrail (file) ·
   process gap closed.
6. Run `npm run verify`. Commit `fix(<scope>): … — <cause>` or `test(<scope>): …` plus the guardrail.
