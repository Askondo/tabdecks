---
name: review
description: Independent fresh-context code review of the current changes (or a commit range) against the plan, via the code-reviewer agent. Use after every slice at tier Moderate or higher, after a fix-track fix in src/audio or the worklet, or on request.
argument-hint: "[git range, e.g. HEAD~1..HEAD]  (default: uncommitted working tree)"
---

# /review

1. Determine scope: the argument range, else the uncommitted working tree (`git status`,
   `git diff --stat HEAD`). If empty, say so and stop.
2. Find the plan: the most recent `docs/plans/*.md` whose Log or L3 file plan mentions the changed files,
   or "fix track" with its BACKLOG line, or ask. Note its tier and the slice number.
3. Spawn `code-reviewer` in a fresh context. Use `model: opus` when the tier is High, otherwise the agent
   default. Prompt:
   ```
   Review <range | "the uncommitted working tree"> for TabDecks.
   Plan: <path>, slice <n>, tier <tier>. Untracked new files: <list>.
   Follow your instructions; findings only.
   ```
4. Relay the findings verbatim, grouped by severity, in plain prose. Do **not** auto-fix unless the user
   (or the `/slice` flow) asked for fixes.
5. For High tier, suggest the built-in `/code-review` as a second, differently-configured opinion.
   Correlated blind spots are the risk.
