# System cards

One card per system, created from [`_TEMPLATE.md`](_TEMPLATE.md) when the system's first slice
lands or when `/handoff` runs on it. The card is the durable "memory" of a system: agents read it
before changing that system, and `/session-end` updates it.

| System | Context | Card |
|---|---|---|
| _(none yet: the BACKLOG `tooling` line schedules them via `/handoff`)_ | | |

`src/dsp/` algorithms are covered by the card of the system that uses them. The message protocol's
reference is `docs/api/messaging.md`, not a card.
