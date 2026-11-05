---
name: session-end
description: Close a working session. Syncs the plan log, OPEN.md and BACKLOG.md, system cards, docs/architecture.md, docs/api/*, DECISIONS and GUARDRAILS with what actually changed, then commits the docs. Use when a plan is done, a plan session ends, or Now/Backlog/decisions changed; an execute session that only ran /slice is already closed by its commit.
---

# /session-end

Look at what changed: `git log --oneline` since the session started and `git status`. Then:

1. **Plan log**: append one entry to each plan worked on, at most 3 lines (date · what was done ·
   verify result), ending with a `Deviations / open: …` line (`none` if empty). Measurements go in commit
   bodies. Work that `/slice` or `/verify-plan` already logged gets no second entry; add only what came
   after it. This replaces separate session notes.
2. **Work tracking** (`docs/WORKFLOW.md` §2: one item, one home):
   - **Now** (`docs/plans/OPEN.md`): a done item leaves this session (delete its line, `git mv` its plan to
     `docs/plans/done/`); never leave a ticked line. Update each Active line's status and next step (≤ 2
     lines, a link for the rest). Add decisions waiting on the human. Update the "Updated" date. Keep it
     under the Now size cap (WORKFLOW §4).
   - **Backlog** (`docs/plans/BACKLOG.md`): new accepted leftovers (bugs, test gaps, perf notes, deferred
     review findings) as one line each under their kind section, with a link; parked items name their
     revisit trigger. Remove lines whose work is done.
   - **Ideas** (`docs/ideas/<slug>.md`): a new idea from the human or a QA session that needs more than
     2 lines gets its own file (header: Date, Source, Status raw · accepted · parked), in the human's words.
   - **Next up**: replace the proposal with one backlog item and a one-line reason. Propose a `review-low`
     item only when no other item fits; if nothing fits, write "none, pick from ideas". The human takes or
     overrides it.
3. **Docs triggered by changes:**

   | If this changed | Update |
   |---|---|
   | entrypoint added or removed | `docs/architecture.md` extension-context diagram |
   | capture handshake step | `docs/architecture.md` capture-handshake diagram, `docs/api/tabcapture.md` |
   | audio graph topology, a new node or FX slot | `docs/architecture.md` audio-graph diagram |
   | worklet port message or param | `docs/architecture.md` worklet port protocol |
   | runtime message | `docs/api/messaging.md` + `docs/architecture.md` protocol table |
   | settings field | schema version + migration (code), the settings system card |
   | verified platform behaviour (a quirk found) | the matching `docs/api/*.md` |
   | a system's public API, invariants or extension recipe | `docs/systems/<system>.md` |
   | a new manual check | `docs/testing.md` |
   | a decision was made or reversed | `docs/DECISIONS.md` (new ADR as Proposed; human accepts) |
   | a bug escaped and was fixed | run `/postmortem` if not done |

4. **No copied values.** Docs name constants, fields and functions and say what they're *for* and which
   rules bind them. Never snapshot current numbers; git has them.
5. **Stale check**: if you notice any doc claim contradicted by the code, fix it or mark it
   `[STALE YYYY-MM-DD: reason]`.
6. Run `npm run verify:fast` and fix any `check_tracking` / `check_plans` WARN, then commit docs:
   `docs(docs): session end — <topic>`. This is the session's only `docs` commit: notes and answers from
   during the session go into it (or into the code commits), never into commits of their own.
7. Tell the user in ≤5 lines: what's done, what's open, the suggested next session's first command.
