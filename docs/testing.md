# Manual test checklist

Tab capture requires a real user invocation — it cannot be automated. Run these after any
change to capture, engine topology, or the transport.

## Setup

```bash
npm run build && npm run chrome
```

Opens Chrome (dedicated profile) with the extension loaded and two test-tone pages
(440 Hz / 660 Hz). Start the tone on each page.

> Requires **Chrome for Testing** as CHROME_PATH (see dev.local.cfg.example) — branded
> Chrome stable ignores `--load-extension` since v137; the launcher warns if misconfigured.

## 1. Capture

- [x] Click the TabDecks action on tone tab 1 → Capture to Deck A → mixer window opens, Deck A shows LIVE.
- [x] Same for tone tab 2 → Deck B. **Both tones audible simultaneously through the mixer.**
- [x] Captured tabs are locally muted (mute the mixer window from its tab strip → silence).
- [x] Re-assign Deck A to another tab → old capture replaced cleanly, no doubled audio.

## 2. Latency

- [x] tone.html flashes white on each click-tick. Film screen + speaker at 240 fps slow-mo;
      count frames between flash and audible tick. Target: **< 40 ms added by TabDecks** (measure a
      direct-from-tab baseline the same way and subtract; the absolute path includes the OS output).
      2026-11-05: over target, see BACKLOG perf.
- [x] Cross-check `ctx.baseLatency + ctx.outputLatency` in the debug panel (Phase 7).

## 3. Stability drills

- [x] Kill the service worker (`chrome://serviceworker-internals`) mid-mix → audio unaffected;
      next popup assign still works (SW restarts stateless).
- [-] Close a captured tab → that deck shows "Disconnected", other deck unaffected.
the input stops, but the deck is not shown disconnected. ther is a stream error message at the bottom. see debug.png.
- [X] Minimize / background the mixer window 10 min → no glitches.
- [ ] Dev "throw in UI" button (Phase 7) → boundary fallback shown, audio uninterrupted.
- [x] 30-min soak: both decks live, FX active, stutter held intermittently; watch Chrome's
      Task Manager for CPU/memory creep.

## 3b. Tempo / sync / Link / routing (v2)

- [-] BPM detect on a 4/4 techno YouTube tab → within ±0.5 of the track's known BPM; beat LED on the downbeat.
BPM detection works, downbeat is wrong. by the phase meter. Phase meter jumps. as does the downbeat position. it is jumpy. needs fixing.
- [-] Quantize ON, 1-beat: hold STUTTER off-grid → it engages on the next beat; waveform playhead turns purple while armed. stuter button flicker shortly before hitting the downbeat. then it works. but only the play head changes the color and also only for a brief moment. so not as expected.
- [-] Waveform click with quantize ON → jumps in phase on the next boundary.
The jump is no precise soemtimes glitches, it doesn't feel "tight"
- [-] LOOP 4 → 4-bar region wraps seamlessly, stays on grid; clear → continues in place.
Sometimes seamless but never really on the right grid, as again the downbeat is shifting and not properly set.
- [-] SYNC deck B to A → audible beatmatch lock; SYNC button glows "locked"; PHASE one-shot snaps alignment. 
no it doesn't align
- [x] Detection unchanged after the DetectionDriver extraction: a real track (e.g. `test-data/tracks/…All We Got.mp3` opened as a tab) locks to the BPM `npm run detect:eval -- --files "All We Got"` reports; the phrase badge ("16b") / SyncScope "↓bar" appears only where the harness reports a "1". (The tone page never locks: its click is 60 BPM, below `BPM_MIN`.) 2026-11-05: matches the harness — "3 Letters" shows a phrase badge (8b), "All We Got" none.
- [x] Exact tempo (plan 2026-11-05-exact-tempo-stable-grid, slice 1; passed 2026-11-06 on Sunbeam + Laroz, no flam over the 4-bar loop; synced kicks audibly a few ms apart although the UI shows in phase, see BACKLOG bug "per-track beat-phase offset"; Laroz once settled on 120.99, AUTO fixed it): open two `test-data/tracks` files that have a `truth.json` BPM in two tabs, capture to A and B. The BPM shows dim and whole while searching (about 16 s of music), then two decimals at full brightness; the two decimals are within 0.05 of the Traktor BPM. Set a 4-bar loop on deck A and let it run for 1 minute against deck B (SYNC both): no audible flam builds up. Typing a BPM or pressing ± gives a whole number; TAP gives a fractional one. A nudge on deck A stays put across the next BPM updates.
- [ ] Grid holds still (plan 2026-11-05-exact-tempo-stable-grid, slice 2): (a) two locked tracks (two decimals) on A and B, SYNC both for 2 minutes with SCOPE open: "anchorΔ" stays 0, the phase error stays inside the green band, no hint line. (b) Nudge deck A (unsynced) and let it play for a minute: the nudge stays across the BPM updates. Then change the source tab to a track with a clearly different tempo (a seek within the same track keeps the tempo, so the grid and nudge stay: expected): within about 30 s the BPM goes dim and whole, then locks to the new tempo, and the nudge is gone. (c) Capture a track on B and press SYNC within its first seconds (BPM still dim): the grid does not move; later the SCOPE button turns amber and the panel reads "tempo refined, re-SYNC to apply" (only if the first guess was more than about 0.1 BPM off). Release SYNC: the hint is gone and the grid takes the exact tempo; SYNC again: in phase, no hint. (d) SYNC two decks, then let the slave's source tab switch to a different tempo: after about 30 s the hint reads "tempo changed? release SYNC to follow it" and the grid stays; release SYNC and the grid follows.
- [ ] Ableton Link: `npm run link:install`, reload extension, enable LINK → peers/BPM show; open Ableton Live (or LinkHut) on the same machine → tempo follows both directions; "USE AS MASTER" slaves both decks to Live's grid; quantized launch lands on Live's bar.
- [ ] Routing: OUT → speakers, CUE → headphones; PFL (🎧) deck B → B audible only in headphones (pre-fader, independent of crossfader).
- [ ] Key-lock: timeshift a deck, KEY on, varispeed ±8% → pitch stays constant by ear/spectrum; KEY off → pitch follows speed (vinyl). Setting persists across reload (config pane / per-deck KEY).

## 4. Musical QA (real content)

- [x] YouTube tab captures and plays (confirmed working).
- [x] **Spotify web player** — EME/Widevine audio might capture as silence. 2026-11-05: captures and plays.
- [x] EQ low-kill on a bass-heavy track: full kill, no bleed.
- [x] Crossfader sweep: no center dip.
- [x] Brake on a vocal: convincing pitch-drop to stop; release returns to live cleanly.
- [x] Stutter at 125 ms on a beat: clean seams, no clicks.
- [x] Timeshift: pause 30 s, scrub back, varispeed ±8% — then JUMP TO LIVE.
