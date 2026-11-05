# <Feature / fix name>

- **Tier:** Low | Moderate | High | Critical (why: …)
- **Status:** L1 draft → L1 approved → L2 approved → L3 approved → verified → slice N done → closed
- **Serves:** (product vision §Target Users / §USP row)
- **OPEN.md entry:** yes/no (yes = it has an Active line in OPEN.md while open)
- **Review budget:** from the Tier (`docs/WORKFLOW.md` §4; don't copy the numbers here); running total in the Log
- **Inherits:** none | <parent plan path> (split off it: L1 linked, builds on its done slices' contracts)

> Levels are filled one at a time. Each ends with **Human approval required**. Nothing below an
> unapproved level is written. Keep each level reviewable in under 10 minutes. Over the size
> budget or the split thresholds (`docs/WORKFLOW.md` §3): split at the end of L2.

---

## L1 — Product

**User problem / opportunity:** <what's missing or broken in a mix today>

**User-facing sentence:** <the changelog line or 15-second clip caption>

**Desired behaviour:** <what the DJ can do or hear. Mouse gesture + keyboard shortcut>

**Success signal:** <QA observation or measurable number, and how it's measured>

**Guardrails:** <what must not regress, e.g. end-to-end latency, no clicks, sync lock, CPU>

**Non-goals:**
- …

**Acceptance criteria** (observable):
- [ ] …

**Human approval required:**
- [ ] …

---

## L2 — Architecture

**Affected contexts/modules:**

| Module | Context | Change |
|---|---|---|
| | mixer page / SW / popup / worklet / Link bridge | |

**Flow:**

```mermaid
sequenceDiagram
    participant UI as mixer UI (Svelte)
    participant E as AudioEngine
    participant G as graph / worklet
    UI->>E: command(…)
    E->>G: ramp / port message
    G-->>E: event / peaks
    E-->>UI: state
```

**New/changed runtime messages, worklet port messages:** (update `docs/api/messaging.md`, `docs/architecture.md`)

**New/changed settings fields:** (schema version + migration)

**Touches graph topology / worklet / capture / protocol / permissions / settings schema?** yes/no. If yes, tier is High (permissions: Critical).

**Audio-thread budget:** <expected cost; how it's measured>

**Alternatives considered:** (at least two for Moderate+)
1. …
2. …

**Human approval required:**
- [ ] …

---

## L3 — Program design

**File plan:**

| File | Responsibility (one sentence) | add/modify |
|---|---|---|
| `src/…` | | |

**Types and signatures** (no bodies):

```ts
export interface Example {
  apply(cmd: ExampleCommand): ExampleResult;
}
```

**Invariants:**
- …

> Altitude: no branch-level state logic here (flag resets, retry timers, scratch fields). Write
> "decided in slice N, pinned by `<test name>`: <invariant it must satisfy>".

**Errors / logging:** <what's rejected, what's logged, what the UI shows>

**Tests:** <each test and what it proves: dsp unit / render / unit / closed-loop sim> + `docs/testing.md` rows

**Decision log:** <choice · rejected alternative · confidence>

**Human approval required before implementation:**
- [ ] …

---

## L4 — Vertical slices

> Mechanical inventories (tests to re-pin, line ranges, grep results) are slice work: the slice that
> needs them generates them. Not kept here.

### Slice 1 — <thinnest end-to-end path>
- Audible/visible: …
- Crosses: UI → engine command → graph/worklet → event → UI
- Verification: `npm run verify` + <test names> + <manual QA step in Chrome>
- Stop condition: <evidence required before slice 2>

### Slice 2 — <core rules>
- …

### Slice 3 — <edge cases, hardening, perf, polish>
- …

---

## Log

<!-- Append-only. One entry per session or slice: date · what was done · verify result. Numbers and evidence go in the commit body. Each entry ends with "Deviations / open: …" (`none` if empty): /slice reads only those lines of earlier entries. /verify-plan round lines are exempt. This replaces separate session notes. -->
