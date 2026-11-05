# Research brief: is TabDecks built on the right foundations?

**For:** an independent researcher (human or AI deep-research tool). Self-contained: no access to our code
is needed. **Date:** 2026-11-05. **Requested by:** the TabDecks owner (solo developer).

## 1. What TabDecks is

A DJ mixer for audio that plays in web browser tabs (YouTube, SoundCloud, Bandcamp, Spotify Web, web synths).
The user assigns two browser tabs to two "decks" and mixes them in a dedicated window: volume, 3-band EQ
with kills, crossfader, a time-shift buffer (pause, scrub, varispeed, brake, stutter, loops on the last
~10 minutes of each deck), automatic beat grid and BPM detection, deck-to-deck tempo and phase sync, and
tempo sync with other music software via Ableton Link. A paid tier was planned to stream the mix into a
DAW via Ableton **Link Audio**.

**Users:** (1) live DJs and performers mixing web sources, often next to Ableton Live or Traktor;
(2) producers auditioning web references in sync with their DAW; (3) live coders using browser synths
(e.g. Strudel) next to Link-enabled apps. Electronic music (techno/house) first.

**Product priority today:** reliable automatic beat/downbeat detection and loop/buffer manipulation come
first; beatmatching is built on top. An offline test on 31 tracks with hand-set reference grids shows our
current non-ML detector gets the tempo within ±1 BPM on about two-thirds of the tracks, but the bar
downbeat ("the 1") is almost never right and the grid jumps often.

**Team:** one developer, with AI coding agents doing most of the implementation. Windows is the main dev
machine; macOS users matter.

## 2. Decisions we made (please challenge them)

| # | Decision | Our reason | Known cost |
|---|---|---|---|
| D1 | **Chrome extension (Manifest V3)**, TypeScript, Svelte 5 UI, all audio in the **Web Audio API** plus one AudioWorklet (our own time-shift ring buffer and DSP in TypeScript) | Only a browser extension can capture **one specific tab's** audio (`chrome.tabCapture`); zero install friction via the Chrome Web Store | Chrome-only; Web Audio latency and threading limits; DSP in JS rather than native/WASM |
| D2 | The **mixer window owns all audio**; the extension service worker only relays messages; no offscreen document | Media streams cannot cross documents; the service worker is killed at will | Closing the mixer window stops all audio |
| D3 | **Minimal permissions**: tabCapture, activeTab, storage, nativeMessaging; no host permissions | Store review and user trust (tab audio is sensitive) | Cannot control the source page (seek/play the YouTube player) |
| D4 | **Ableton Link via Carabiner** (a third-party Link-to-TCP daemon) and a Node.js native-messaging bridge the user installs | Link uses UDP multicast, which a browser page cannot do | Separate native install; tempo and beat phase only, **no audio** |
| D5 | **No machine learning** for beat/downbeat detection for now; signal-processing heuristics (onset flux, autocorrelation, per-beat energy) | Simplicity, CPU, explainability, no model shipping | Accuracy; we may be reinventing what ML already solved |
| D6 | Offline render tests with `node-web-audio-api` in vitest; capture tested manually | Real Web Audio behaviour in CI without a browser | Capture and latency are not covered by automated tests |

## 3. Questions

Answer each with a short verdict (keep / change / unclear), the evidence, and what would change our mind.

**A. Link Audio and the platform (most important).**
1. What is Ableton **Link Audio** today: which apps and versions support it, is there a public SDK or
   protocol spec, what licence applies (open source, commercial terms), same machine vs LAN, latency?
2. Our understanding is that a browser extension can never be a Link Audio source; it needs a native
   process. Correct? What is the realistic architecture to get a browser mix into Link Audio: the page
   streams PCM to a local native daemon (localhost WebSocket / native messaging), vs. a virtual audio
   device the daemon captures? Latency and reliability of each.
3. If a native companion is required anyway, should the **mixer itself move native** (desktop app, e.g.
   C++/JUCE, Rust, or Electron/Tauri with native audio), with the browser extension reduced to a thin
   capture source? What do we lose and gain: install friction, store distribution, latency, DSP quality,
   development cost for one developer.
4. **Per-tab capture outside Chrome:** can a native app capture one browser tab (not the whole browser)?
   Check Windows process-loopback capture, macOS ScreenCaptureKit / Core Audio process taps, and how
   Chrome routes the audio of all tabs (one audio service process?). If only the extension can isolate a
   tab, the extension stays essential for per-tab decks.
5. Alternatives to Carabiner for Link tempo sync: the official Link SDK embedded in a native host (e.g.
   Node addons), maintenance status of Carabiner, licensing (Link SDK is GPL or commercial licence).

**B. The audio engine in the browser.**
6. Real-world latency of `chrome.tabCapture` → Web Audio → output on Windows and macOS. Is under 20 ms
   end-to-end achievable? What dominates?
7. Is TypeScript DSP in an AudioWorklet a sound choice, or should DSP (time-stretch, filters, detection)
   be **WebAssembly** (Rust/C++)? Mature WASM options for key-lock time-stretching (e.g. Rubber Band,
   Signalsmith Stretch, SoundTouch) and their licences.
8. Memory and stability limits of a ~10-minute stereo ring buffer per deck in a worklet
   (hundreds of MB per deck): known Chrome limits or better designs (e.g. compressed history, SharedArrayBuffer).

**C. Beat and downbeat detection (our biggest product problem).**
9. State of the art for **real-time, causal** beat and **downbeat** tracking on electronic music, with and
   without ML (e.g. madmom, BeatNet, "Beat This!", Essentia/essentia.js, aubio, BTrack). Reported accuracy
   on downbeats specifically, latency, CPU, and whether any run in a browser (WASM, ONNX Runtime Web,
   TensorFlow.js) within a ~5 % CPU budget.
10. Which non-ML methods work best for the bar downbeat in 4/4 club music, where all four kicks are equally
    loud? (Our current method picks the loudest beat of four and fails exactly there.) Phrase/structure
    cues, self-similarity, bass-line or hi-hat patterns, track-start cues.
11. How do Traktor, rekordbox, Serato and Mixxx detect beat grids and downbeats (published or reverse-engineered),
    and how often do DJs still correct them by hand?
12. Our stance is "no ML". What concretely do we lose, and is there a small, licence-compatible model we
    could run in-browser later?

**D. Platform, legal and store risk.**
13. Chrome Web Store policy on extensions that capture and re-process tab audio (including DRM-protected
    Spotify Web / Widevine content); MV3 changes that could break `tabCapture` or long-running mixer windows.
14. Firefox, Safari and Edge equivalents of per-tab capture (feasibility of ports).

**E. Overall.**
15. If you were starting TabDecks today for these users, which architecture would you choose, and why?
    Name the top 3 risks in our current decisions, ranked.

## 4. What we want back

- One section per question group (A–E), each answer led by a one-line verdict.
- Every factual claim with a source: official documentation, specs, source code, papers or benchmarks
  first; forum posts only when flagged as such. Give dates; flag anything older than 2024.
- Separate **verified facts** from **opinions/estimates**.
- A final table: decision D1–D6 → keep / change / investigate, with the single strongest reason.
- Length: as long as the evidence needs, but put a one-page summary first.

## 5. Out of scope

Pricing and marketing, UI design, code-level review.
