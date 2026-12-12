# Agent habits

Always loaded. Distilled on 2026-12-03 from obra/superpowers, mattpocock/skills, the Karpathy guidelines and ponytail.
`CLAUDE.md` and the workflow skills win on any conflict.

## Before you write

- State the assumptions the task rests on. If a request has two readings, ask. Do not pick one silently.
- List every place the change must reach: callers, tests, fixtures, data, docs. That is the scope. Extra features
  are not.

## The smallest complete change

Take the first rung that fully works:

1. Does it need to exist? Skip options and flexibility nobody asked for, and name them in one line.
2. Is it already in this codebase (a helper, a pattern, a system)? Use it the way the surrounding code does.
3. Is it an engine or standard-library feature? Use it, after checking the local API docs.
4. Otherwise, write the minimum code that works.

- Finish every part the task needs, including the callers and tests that the change breaks.
- Every changed line traces to the request. Do not tidy nearby code, comments or formatting. Mention unrelated dead
  code, but do not delete it. Remove only what your own change made unused.
- A shortcut with a known limit gets a comment: `shortcut: <the limit>, <when to upgrade>`.
- Never cut validation at trust boundaries, error handling that prevents data loss, or security.

## Evidence before claims

- Do not say "done", "fixed" or "passes" until you have run the command that proves it in this turn. Quote its
  summary line.
- A new regression test must be seen red before the fix and green after it. A test that never failed proves nothing.
- A subagent's "success" is a claim. Check `git diff` before you report it.

## Review feedback (from a reviewer agent or the human)

- Check each finding against the code before acting. Push back with a reason when it is wrong for this codebase.
- If any item is unclear, ask about it before implementing any item.
- No performative agreement ("You're right!", "Great catch"). State the fix.
- A suggestion that conflicts with an accepted decision (an ADR or a plan approval) goes to the human.

## Ending a reply

- After a code change, end with one line: what you skipped or did not check, and any risk the human must know.
