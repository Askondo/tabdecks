---
name: debug
description: Find the root cause of a bug, test failure, crash or perf regression before any fix. Builds a red-capable feedback loop, ranks falsifiable hypotheses, instruments with tagged logs, then hands the fix to the fix track. Use when the cause is unknown, or when a first fix did not work.
argument-hint: <symptom in one sentence>
---

# /debug

No fix without a root cause. Merged from superpowers `systematic-debugging` and mattpocock `diagnosing-bugs`.

1. **Read the evidence.** Read the full error text, stack trace and file:line. Copy crash logs out before a relaunch
   overwrites them. Check `git log` and `git diff` for what changed recently, and the `docs/GUARDRAILS.md` rows for
   the area.
2. **Build a feedback loop.** This is the core of the skill. You need one command, already run once, that:
   - drives the real code path and asserts the human's exact symptom (red now, green when fixed);
   - gives the same verdict on every run (fixed inputs, fixed seeds, no wall-clock waits);
   - runs in seconds without a human.

   Usually: a test in the project's test suite, run through `python tools/check.py` or the test runner directly.

   For a flaky bug, raise the reproduction rate (loop it, stress it) until it is debuggable. If no loop is possible,
   stop. Say what you tried and ask the human for a log, a recording or repro steps.
3. **Minimise.** Cut inputs, steps and setup one at a time. Keep only what still goes red.
4. **Hypothesise.** Write 3–5 ranked hypotheses. Each one is falsifiable: "If X is the cause, changing Y makes the bug
   go away." Show the list to the human before you test it. They may re-rank it at once.
5. **Instrument.** One probe per prediction, one variable at a time. Tag every debug print `[DEBUG-<4 hex>]` so that
   cleanup is one Grep. For perf, measure a baseline first. A suspected platform/device fault is proven in a bare
   minimal repro outside the app before any workaround (GUARDRAILS).
6. **Hand off the fix.** State the root cause with file:line. The minimised repro becomes the failing regression test,
   seen red. Then take the fix track (`/slice fix …`), or `/feature` if the fix needs a new contract. After two failed
   fixes, stop and question the design with the human. Do not try a third patch.
7. **Clean up.** No `[DEBUG-` left (Grep). Throwaway harnesses are deleted. The commit body names the confirmed
   hypothesis. If the bug escaped to users or a commit, run `/postmortem` after.
