---
name: session-start
description: Open a working session. Reads git state, OPEN.md (the Now page) and the active plans, flags leftovers from the last session, and says in a few lines where things stand and what the first command should be. Read-only. Use at the start of every session, before any plan or code work.
---

# /session-start

The mirror of `/session-end`. CLAUDE.md says *how* the project works; this finds out *where it is
now*. **Read-only**: change no files and commit nothing. If `$ARGUMENTS` names a task or area, orient
toward it.

1. **Git state**: `git status -sb` and `git log --oneline -10`. Note uncommitted changes, commits
   not pushed (`ahead N`), and whether the last commit was `docs: session end …`. If it wasn't and
   code commits came after it, the last session didn't close properly.
2. **Now**: read `docs/plans/OPEN.md` only: Active, Next up, Waiting on you, the eight-week review date.
   Don't read `BACKLOG.md` or `docs/ideas/` here (`/session-end` and `/feature` do).
3. **Active plans**: every `docs/plans/*.md` except `OPEN.md`, `BACKLOG.md` and `_TEMPLATE.md` (finished
   plans are in `done/`). For each one, read the header (**Tier**, **Status**) and the **last Log entry**
   only. From these, work out the next step: the level that still needs approval, `/verify-plan`, or
   the next slice number.
4. **If a task or area was named**: read its `docs/systems/<system>.md` card (if any), the matching
   `docs/api/*.md` section and the matching rows in `docs/GUARDRAILS.md`. Don't load anything else yet.
5. **Leftovers**: if the tree is dirty, run `npm run verify:fast` and report the summary line. Don't fix
   anything. Ask the human whether to finish, commit or revert the work.
6. **Report to the human in ≤8 lines**, then stop and wait:
   - Where things stand (active plan · status · last Log line, or "no active plan")
   - Anything unfinished (dirty tree, unpushed commits, missing session end, a red check)
   - Decisions in OPEN.md "Waiting on you", and the eight-week review if its date has come
   - The **Next up** proposal and its reason: ask the human to take it or override it
   - **Suggested first command**, e.g. `/slice docs/plans/<file> 3`, `/verify-plan <file>`,
     `/feature <Next up item or idea file>`, `/slice fix <BACKLOG line>`, or "run `/session-end` for
     the last session first"
   - Session type (WORKFLOW §5). If it's an execute session and this conversation already holds
     planning context, tell the human to `/clear` and start again with only the plan file.
