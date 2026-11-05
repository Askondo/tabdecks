# Link Audio companion: stream the TabDecks mix into Ableton Live

- **Date:** 2026-11-05
- **Source:** owner question ("what about routing audio via Link?") and the outside architecture review
  ([review](../research/2026-11-05-architecture-review.md) §A, §E)
- **Status:** parked (revisit after better detection; licence answer from Ableton first)

## In the owner's words

- "For ADR-1, what about routing audio via Link? Would that change our needs and framework?"
- The product vision lists "Link Audio stream to DAW" as the Pro tier.

## What we know

- The extension can't send Link Audio itself; it needs a native companion process. Ableton's official Link SDK
  now includes Link Audio (`LinkAudio.hpp`, example `LinkAudioHut`), so no reverse engineering is needed.
- Licence: GPLv2+ or a proprietary licence from Ableton. A closed-source paid build needs Ableton's terms
  (Critical tier: the owner decides).
- The review's recommendation: keep capture, buffer, mixer and UI in the extension; export timestamped PCM to a
  small standalone native companion (localhost binary WebSocket first, a virtual audio device as fallback);
  native messaging for start/control only. The mixer moves native only if measurements demand it.
- Carabiner stays for tempo sync until the companion proves itself.

## Open questions

- Ableton's licence terms for a proprietary companion (email `link-devs@ableton.com`).
- Measured latency, drift and dropouts of browser → companion → Live, against the virtual-device route.
- Windows build/toolchain effort for the SDK example; signing and install flow for a second native program.
