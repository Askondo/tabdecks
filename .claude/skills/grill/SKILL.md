---
name: grill
description: Interview the human about an idea, plan or decision in rounds until nothing is silently assumed. Use for "grill me", to stress-test an idea before /feature, or when approval questions keep reopening.
argument-hint: <idea, plan path or decision>
---

# /grill

Adapted from mattpocock `grilling`. Ask in plain, full sentences (the caveman voice is off for questions).

1. **Map a design tree.** Every decision branches into the decisions that depend on it. Read the idea file, plan or
   system card first. Facts are your job: look them up (Grep, Read, a subagent). Never ask the human for a fact
   that the repo can answer. Decisions belong to the human.
2. **Ask in rounds.** The frontier is every decision whose prerequisites are settled. Ask the whole frontier in one
   round. A question that depends on another open question in this round waits for a later round. Format:

   ```
   **Q1 - <title>**: <question, with the options>
   Recommended: <your answer and the reason in one line>
   ```

   Word each question so that "yes" accepts the recommendation. Then wait for the answers.
3. **Recompute** the frontier from the answers and ask the next round.
4. **Done** when the frontier is empty: every branch visited, nothing assumed. Confirm the shared understanding with
   the human. Then write the answers where they belong (the idea file, or the plan's "Human approval required"
   answers). Do not start building.
