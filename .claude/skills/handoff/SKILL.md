---
name: handoff
description: Teach a system back to its human owner. Creates or updates the system card, explains the runtime flow with a sequence diagram, names invariants and failure modes, then quizzes the human. Use after a system's slices land, or when the human feels they no longer understand an area.
argument-hint: <system name or src/ folder>
---

# /handoff

Purpose: the human must be able to answer "if X happens, what runs next and why?" for every core system
(`docs/WORKFLOW.md` §9). Everything here is in plain, full prose.

1. Read the system's code, its plan(s) and its card `docs/systems/<system>.md` (create from `_TEMPLATE.md`
   if missing), plus the matching `docs/api/*.md` and `docs/architecture.md` sections.
2. **Update the card** so it matches the code: public API (names + purpose, no values), runtime flow
   Mermaid, invariants, failure modes → where to look, how to extend, tests. Set "Last verified".
3. **Explain in chat** in plain language:
   - Runtime flow from the DJ's action → engine command → graph/worklet → event → UI.
   - The three most important invariants and what the DJ hears or sees if each is violated.
   - The two likeliest failure modes mid-set and how to diagnose each (debug panel, SyncScope, console,
     which test).
4. **Ask five short questions** that test understanding of behaviour (not syntax), e.g. "Deck B is synced
   and the master tab buffers for two seconds. What does the PLL do, and what do you hear?" Wait for answers.
5. Grade the answers kindly and precisely. A wrong answer means the design or card is unclear: fix the card
   (or propose a simplification plan) rather than just correcting the human.
6. Update the `docs/systems/README.md` index if the card is new, and remove the BACKLOG `tooling` line's
   mention of this system once its card exists.
7. **Owner check** (once per system): ask the human to do three things themselves, with exact pointers
   (file, constant, command): change one tuning constant and hear the result in Chrome; change one test
   case and see it fail then pass; trace one command from the click to the graph. Offer help, never do it
   for them.
