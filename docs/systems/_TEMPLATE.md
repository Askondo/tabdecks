# System: <name>

- **Files:** `src/<folder>/…`
- **Context:** mixer page | service worker | popup | AudioWorklet | Link bridge (Node)
- **Plan(s):** `docs/plans/…`
- **Last verified against code:** YYYY-MM-DD

## Purpose
<two sentences: what it owns and why it exists>

## Public API
<!-- names + one-line purpose. No values, no bodies. -->
| Symbol | Kind | Purpose |
|---|---|---|
| | class / function / message / port message / event | |

## Runtime flow
```mermaid
sequenceDiagram
    participant A as …
    participant B as …
    A->>B: …
```

## Invariants
1. …

## Failure modes and how to diagnose
- **Symptom** → where to look (debug panel / SyncScope / console log / test)

## How to extend
<recipe, e.g. "new FX: implement the plugin interface in src/audio/fx/types.ts, register it in registry.ts, add a render test. No engine change.">

## Tests
<which tests cover which invariant>
