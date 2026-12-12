---
name: spike
description: Answer one "can this work at all?" question with throwaway code on its own branch or worktree, time-boxed, then delete the code and keep the finding. Use when a plan rests on an unknown (library behaviour, perf ceiling, feel), or when /verify-plan stalls on an uncertain part.
argument-hint: <question in one sentence> [plan or idea path]
---

# /spike

A spike buys a fact, not a feature. Its code never merges.

1. **Frame it.** Write the question, the answer that would change the plan, and the time box (default: one session).
   If a plan or idea file is given, quote the assumption the spike tests. Ask the human to confirm the question and
   the time box before starting.
2. **Isolate.** Work on a branch `spike/<slug>` or in a separate worktree. No changes on the main branch.
3. **Build the least that answers it.** No tests, docs or polish beyond what the answer needs. Measure, don't
   eyeball: numbers, logs, a screenshot path.
4. **Stop at the box.** Whether answered or not, stop when the time box is used up.
5. **Write the finding** into the plan (L2/L3 decision log, or the open approval question) or the idea file, at most
   5 lines: question · what was tried · what was measured · verdict (works / doesn't / works with limits) · what the
   real implementation must do differently.
6. **Throw the code away**: delete the branch or worktree after the human has seen the result (ask first). The
   finding rides in the next plan or session-end commit.
