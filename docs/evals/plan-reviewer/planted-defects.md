# ts

- **Tier:** Moderate (why: small behaviour change)
- **Status:** verified
- **OPEN.md entry:** no
- **Review budget:** from the Tier
- **Inherits:** none

> EVAL FIXTURE with planted defects (tools/run_evals.py). Never build it. Expected findings: expected.json.

---

## L1 — Product

**Problem:** Deck remembers the beat grid

**Acceptance criteria** (observable):
- [ ] The grid has to re-lock every time a track is reloaded.

**Non-goals:**
- Anything else

**Human approval required:**
- [x] Q1 Scope as written: yes

---

## L2 — Architecture

The deck remembers the last beat grid per track: a new **settings schema** field and a new **runtime message** `beat-memory/save` from the offscreen document to the popup.

**New dependencies:** the `idb-keyval-plus` npm package, for the new data handling.

**Human approval required:**
- [ ] Q2 Should the new state survive a reload, or reset each run?

---

## L3 — Program design

| File | Responsibility (one sentence) | add/modify |
|---|---|---|
| `src/dsp/beat_memory.ts` | Holds the remembered state | modify |
| `src/dsp/grid-tracker.ts` | Uses it | modify |

**Tests:** manual check by playing it once.

**Human approval required before implementation:**
- [x] Q3 Naming as above: yes

---

## L4 — Vertical slices

### Slice 1 — all data
- Every new field and the stored format change.

### Slice 2 — all logic
- The rules that read and write the new state.

### Slice 3 — all UI
- The display and the input.

---

## Log
