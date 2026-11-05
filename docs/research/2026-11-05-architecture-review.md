<!-- Outside architecture review answering docs/research/2026-11-05-architecture-review-brief.md (commit a5b6b29). Research only; no code was changed. Bracketed numbers [n] refer to sources from the original review; their URLs were not preserved in this export. Saved verbatim 2026-11-05; the agent's cross-check and the decisions taken are at the end. -->

# TabDecks architecture review
Research date: November 5, 2026

## One-page summary

My recommendation is **evolve**, not rewrite: retain browser-based per-tab capture and the present mixer, prototype an optional native Link Audio companion, and replace the categorical “no ML” stance with a measured comparison.

### The important findings

1. Link Audio is available now, with a public implementation. Ableton supports it in Live 12.4+, Push software 2.4+, Move 2.0+, and Note 2.0+. The official Link repository includes `LinkAudio.hpp`, documentation, and a `LinkAudioHut` example. This is not a closed-protocol feature requiring reverse engineering. Link is dual-licensed GPLv2+ / proprietary; proprietary integration requires discussing terms with Ableton.[1][2]

2. A native companion does not imply a native mixer. My recommended first experiment is to keep capture, buffering, mixing, and UI in the extension, then export timestamped PCM to a small native process that implements Link Audio. Chrome native messaging uses JSON, so I would use it for startup/control rather than make it the default PCM transport. This is an architectural recommendation, not a measured latency result.[2][3]

3. Keep the extension for reliable per-tab selection. Windows loopback and macOS process taps expose process-oriented capture, not a portable browser-tab identity. Chromium’s audio service runs separately from renderer processes, so “capture the tab’s renderer PID” is not a sound cross-platform assumption.[4][5][6]

4. The largest product risk is detection reliability, not TypeScript. Published causal ML systems explicitly model beats and downbeats jointly. However, their results also demonstrate that downbeats remain difficult: BeatNet+ reports 56.51% downbeat F1 on GTZAN, not near-perfect performance. Neither that benchmark nor its CPU result proves suitability for TabDecks’ electronic-music corpus or browser budget.[7]

5. There is already a permissively licensed browser time-stretch option. Signalsmith Stretch has an officially supported WASM/AudioWorklet distribution under MIT. Evaluate it before developing proprietary key-lock DSP or migrating the entire engine. Rubber Band is another serious candidate, but GPLv2+ or a commercial licence changes the distribution decision.[8][9]

6. Do not promise sub-20-ms capture-to-output latency yet. The sources establish latency controls and buffering mechanisms, but I did not find a defensible current Windows/macOS benchmark for this exact chain. Measure the actual extension and its native-export prototype before making a platform decision.

### Ranked risks

| Rank | Risk | Recommended response |
|---|---|---|
| 1 | Unstable beat/bar estimates undermine loops and sync | Separate tempo, beat phase, bar phase, and confidence; benchmark ML and heuristic baselines |
| 2 | Unmeasured capture latency and browser/native clock drift | Build an instrumented end-to-end capture/export experiment |
| 3 | DRM/source compatibility, store policy, and dependency licensing | Publish a tested source-support matrix and audit dependencies before committing to paid Link Audio distribution |

These rankings are my assessment, not published comparative measurements.

### Evidence boundaries

This is a literature/documentation review, not a code review or performance test. Verified findings and my proposed designs are distinguished below. Unresolved items include exact TabDecks latency, browser CPU consumption, current DRM-source behavior, proprietary DJ detector internals, and Carabiner’s precise maintenance cadence.

Sources older than 2024 are explicitly marked where relied upon. Undated living documentation is identified by its current retrieved content rather than assigned a speculative publication date.

***

## A. Link Audio and the platform

### 1. What Link Audio is today

Verdict: change the assumption that Link Audio lacks an accessible SDK.

Verified:

| Product | Minimum version stated by Ableton | Direction |
|---|---|---|
| Ableton Live | 12.4 | Send and receive |
| Push 3 standalone | Push software 2.4 | Send and receive |
| Move | 2.0 | Send |
| Note | 2.0 | Send |

Ableton also documents support for third-party applications that implement Link Audio, but its FAQ is not an exhaustive third-party compatibility registry. Do not infer Link Audio support merely because an application already supports ordinary Link tempo synchronization.[1]

Live 12.4 was announced as released on May 5, 2026. Link Audio works over localhost as well as a local network, with Ethernet recommended over Wi-Fi for stability and lower latency.[10][1]

The public official implementation includes:

- `LinkAudio.hpp`, containing the public type’s interface documentation.
- `LinkAudioHut`, an integration example.
- Source code and Link concept documentation.

I verified an implementation and integration documentation; I did not establish a separate, independently maintained normative wire-protocol specification.[2]

Licensing is GPLv2+ or a proprietary licence. The repository directs proprietary application developers to `link-devs@ableton.com`; it does not establish a public price or automatic commercial entitlement. A paid application can be open source, so “paid tier” and “requires proprietary licence” are not equivalent.[2]

Latency is configurable, not a universal fixed number. Ableton describes a combination of audio buffers and network transmission time, plus receiving-side buffering and synchronization options. “Sync to Incoming Audio” delays Live’s timeline to align monitored audio; it does not eliminate physical transport delay.[11][1]

What would change my mind: revised SDK terms, an unsupported target platform, or a prototype demonstrating unacceptable export behavior.

### 2. Can the extension be a Link Audio source?

Verdict: keep the native-companion assumption for a practical implementation; reject “the mixer must therefore move native.”

The supported implementation is native C++, whereas Chrome’s native-messaging API explicitly provides a bridge between extensions and installed native applications. A companion using the official SDK is the practical integration route. “Impossible forever in any browser architecture” is stronger than the evidence supports.[3][2]

My proposed first architecture:

```text
Two source tabs
    → chrome.tabCapture
    → existing browser mixer / buffer / DSP
    → timestamped PCM export
    → native companion
    → official Link Audio SDK
    → Live / other Link Audio receivers
```

Transport comparison — engineering assessment, not measured results:

| Route | Assessment | Main concern |
|---|---|---|
| Binary localhost WebSocket | First prototype choice | Scheduling jitter, queued stale audio, authentication |
| Native messaging PCM | Technically possible; not my first choice | JSON serialization and allocation overhead |
| Virtual audio device → companion capture | Useful fallback/interoperability path | Driver installation, routing mistakes, extra audio-clock boundary |

Chrome native messaging serializes UTF-8 JSON through stdin/stdout. Its per-message limits are 1 MB from host to extension and 64 MiB from extension to host. These limits do not prevent streaming small blocks; the objection is suitability and overhead, not impossibility.[3]

For the prototype, I would require sequence numbers, sample-rate/channel metadata, sample positions, clock mapping, queue-depth telemetry, and explicit underrun/discontinuity handling. Authenticate the loopback connection and restrict it to the expected extension origin.

Do not assign invented millisecond advantages to these transports. Compare them experimentally using the same capture and receiving configuration.

What would change my mind: PCM export cannot meet the measured latency/dropout target, while native deck processing demonstrably can.

### 3. Should the mixer move native?

Verdict: keep the browser mixer now; investigate a native engine only behind measurable gates.

A native process can embed the official Link SDK directly. Ableton also documents native audio-clock mapping and output-latency compensation, including a Windows recommendation for ASIO. Those are real integration advantages, but they do not show that TabDecks needs a desktop rewrite.[2]

My assessment:

| Architecture | Main advantage | Main cost |
|---|---|---|
| Existing extension + optional companion | Preserves current work and browser-only mode | Two processes and an export boundary |
| Extension capture + native mixer engine | Native control of output, Link, and heavy DSP | Two incoming deck streams, IPC, installation and engine migration |
| Full desktop UI + extension capture | Unified installed product | Largest packaging/rewrite scope; extension still needed |

Electron or Tauri alone is not an audio-engine decision. Evaluate where the actual real-time processing and device callbacks live, rather than treating a desktop web UI as equivalent to a native audio engine.

For one developer, my migration gates would be:

- Reproducible failures that browser-specific fixes do not resolve.
- A validated requirement for native device routing or output capabilities.
- A prototype proving enough improvement to justify migration.
- Distribution and licensing requirements already understood.

### 4. Per-tab capture outside Chrome

Verdict: keep extension capture as the supported tab-isolation mechanism.

Verified platform capabilities:

- Windows application loopback captures a specified process and its children, or excludes that process tree. Microsoft’s current sample requires Windows build 20348 or later. It does not promise browser-tab selection.[4]
- Apple Core Audio taps capture outgoing audio from a process or group of processes. ScreenCaptureKit provides screen/audio capture and selection/filtering facilities; neither source establishes a general cross-browser tab-audio API.[5][12]
- Chromium’s audio service runs in a separate process on Windows and macOS. Browser tab ownership and OS audio-process ownership therefore must not be assumed to match.[6]

Conclusion: process capture can be useful for a whole-browser deck or fallback, but it is not an evidence-backed replacement for independently selecting two tabs.

What would change my mind: a supported OS/browser mechanism that reliably maps individual tab audio to independent capturable streams across supported releases.

### 5. Alternatives to Carabiner

Verdict: keep Carabiner for existing tempo sync; use the official SDK directly in a new Link Audio companion.

Carabiner embeds Link and exposes a local TCP protocol. Its own README says direct integration is preferable when practical because Carabiner does not expose Link’s full capabilities. Its documented protocol covers timing and transport operations, not a Link Audio PCM publishing API.[13]

Options:

1. Standalone C++ companion using the official SDK.
2. Node native addon wrapping the SDK.
3. Rust companion with an appropriate C/C++ binding layer.

My preference is the standalone companion: it avoids making the audio/link layer depend on Node’s addon lifecycle. That preference is a maintainability judgment.

Carabiner is GPLv2+; its README also identifies licensing considerations for embedded dependencies. Do not assume that communicating over TCP automatically settles the legal classification of an entire distributed product.[13]

Maintenance limitation: I verified the current repository and documentation, but not enough dated release/commit history to responsibly label it abandoned or actively maintained at a particular cadence.

***

## B. The browser audio engine

### 6. Capture-to-output latency

Verdict: unclear until measured; do not promise under 20 ms.

Chrome documents tab capture and routing the resulting stream into an `AudioContext`, but does not provide an end-to-end latency guarantee for this chain.[14]

Distinguish three measurements:

1. Source-tab sound generation → mixer output.
2. Mixer gesture → audible processing change.
3. Source-tab sound generation → Link Audio receiver output.

My proposed measurement plan:

- Use a controlled test source with impulses or a known sequence.
- Measure against a common reference or loopback recording.
- Record median, p95, p99, worst-case delay, and dropouts.
- Test Windows/macOS, built-in output/USB interface, both decks, and UI load.
- Repeat with and without key lock, analysis, and native export.
- Test device changes, sleep/wake, minimize/restore, and long sessions.

Separate source-player/network buffering from the delay added after audio reaches the capture path. Otherwise a streaming website’s startup buffering will contaminate the mixer measurement.

What would change my mind: repeatable measurements meeting the target across the supported hardware matrix—not one favorable development-machine result.

### 7. TypeScript versus WASM DSP

Verdict: keep simple processing in JS/Web Audio; evaluate WASM selectively.

Chrome’s AudioWorklet design guidance supports ring buffers, WASM integration, and Worker/shared-memory designs. It specifically notes that repeated message allocation and messaging latency make ordinary message passing suboptimal for some real-time processing patterns. This guidance predates 2024; verify current deployment requirements rather than copying its historical experimental setup literally.[15]

Candidate assessment:

| Library | Verified licence/support | Recommendation |
|---|---|---|
| Signalsmith Stretch | MIT; official WASM + AudioWorklet release | First key-lock evaluation |
| Rubber Band | GPLv2+ or commercial licence | Compare quality/latency if licensing fits |
| SoundTouch | LGPLv2.1 | Evaluate an exact build/wrapper and its compliance obligations |

Signalsmith’s official Web Audio release supports live pitch shifting and sample pitch/time stretching. Its existence substantially weakens the argument that browser key lock necessarily requires a bespoke DSP project.[16][8]

Rubber Band provides independent tempo and pitch manipulation; its publisher explicitly requires a commercial licence for proprietary distribution outside GPL terms.  SoundTouch’s upstream licence is LGPLv2.1.[9][17][18]

My recommendation: leave UI/state logic, straightforward ring-buffer indexing, and already-adequate processing alone. Port only a measured bottleneck or a specialist algorithm whose quality you need. WASM is not a guarantee of lower latency.

### 8. Ten-minute ring buffers

Verdict: investigate memory layout and failure handling; the requirement is not automatically unreasonable.

Calculated storage for Float32 stereo, excluding all overhead:

\[
\text{bytes}=\text{seconds}\times\text{sample rate}\times2\times4
\]

| Sample rate | One ten-minute deck | Two decks |
|---|---:|---:|
| 44.1 kHz | 211.68 MB / 201.9 MiB | 423.36 MB / 403.7 MiB |
| 48 kHz | 230.40 MB / 219.7 MiB | 460.80 MB / 439.5 MiB |

These are arithmetic storage requirements, not measured Chrome memory usage.

I did not verify a current universal Chrome limit that makes this categorically safe or unsafe. Temporary copies, analysis buffers, decoded source media, runtime overhead, and memory pressure remain outside those totals.

My design recommendation:

- Allocate predictably outside real-time callbacks.
- Avoid copying entire histories between threads.
- Separate playback-critical storage from analysis data.
- Maintain a lower-rate mono analysis representation.
- Add allocation-failure handling and shorter-history fallback.
- Stress-test repeated capture/release and hours-long sessions.

SharedArrayBuffer can reduce transfer/copy costs; it does not compress PCM or reduce the intrinsic history size. Chrome documents the shared-memory Worker/AudioWorklet pattern.[15]

Compressed history is a possible second-tier design, not a free replacement: prototype seeking and loop retrieval before adopting it.

***

## C. Beat and downbeat detection

### 9. Causal state of the art and browser suitability

Verdict: change the evaluation strategy; no reviewed evidence proves a suitable model already meets the 5% browser CPU target.

The most useful directly comparable source found is the peer-reviewed BeatNet+ paper, published December 6, 2024. It evaluates causal joint beat/downbeat tracking on GTZAN and defines the evaluation tolerance, latency convention, and hardware.[7]

| System | Beat F1 | Downbeat F1 | Reported latency | RTF |
|---|---:|---:|---:|---:|
| BeatNet+ | 80.62% | 56.51% | 20 ms | 0.08 |
| BeatNet+ without auxiliary training | 78.43% | 49.74% | 20 ms | 0.08 |
| BEAST, reported in its own paper | 80.04% | 46.78% | 46 ms | 0.41 |

The BeatNet+ results use a ±70-ms matching tolerance; reported RTF was measured on a Ryzen 9 3900X Windows machine. BEAST’s figures come from its own publication, so this is not a fresh controlled browser comparison.[19][7]

Three important qualifications:

- F1 is not the percentage of whole tracks with a correct, stable DJ grid.
- The paper’s “20-ms latency” is its STFT-hop convention, not a verified capture-to-action delay or time to confidently acquire the correct bar.
- RTF 0.08 is not a demonstration of 5% browser CPU consumption, especially for two decks.[7]

Candidate roles:

| Candidate | Appropriate role in TabDecks research |
|---|---|
| BeatNet / BeatNet+ | Causal joint tracking reference and potential streaming prototype |
| BEAST | Streaming-model comparison |
| Beat This! | Buffered/offline accuracy reference; browser/causal adaptation remains work |
| madmom | Research baseline with important model-licence restrictions |
| Essentia.js | Existing WASM analysis infrastructure, not automatic proof of adequate downbeats |
| aubio / BTrack | Conventional beat baselines; not established here as sufficient bar-downbeat solutions |

BeatNet’s original causal CRNN/particle-filter paper is from 2021, so it is an older-than-2024 foundation rather than a new result.  Essentia.js has published browser/WASM analysis support, but that does not establish a particular downbeat model’s deployment or performance.[20][21]

Unresolved: I did not verify a maintained, ready-to-ship ONNX Runtime Web or TensorFlow.js package that combines a suitable licence, strict causality, robust electronic-music downbeats, and the requested CPU budget.

### 10. Non-ML downbeats in four-on-the-floor music

Verdict: change “loudest of four”; keep a heuristic baseline with explicit uncertainty.

Research has used harmony, melody, rhythm, and bass information for downbeats rather than relying solely on beat loudness. The cited multi-feature downbeat work is from 2016 and uses neural networks; it supports the relevance of those cues, not a claim that a particular non-ML replacement is proven best.[22]

My proposed non-ML baseline:

1. Estimate tempo and beat phase independently of bar phase.
2. Maintain four competing bar-phase hypotheses.
3. Score them using multi-band rhythmic patterns, bass/harmonic changes, fills, and phrase transitions.
4. Accumulate evidence over several bars.
5. Require a confidence margin before changing the committed bar phase.
6. Preserve a user correction separately from the detector’s tentative estimate.

A useful limit follows directly from the problem: if the observed pattern repeats identically on every beat, those observations cannot distinguish the four possible bar offsets. Track-start position can be a prior, not proof.

What would change my mind: a held-out comparison showing one simpler cue delivers stable bar alignment across the actual target material.

### 11. Traktor, rekordbox, Serato, and Mixxx

Verdict: unclear on proprietary internals; verified manual correction support is not correction-frequency evidence.

- Serato documents analyzed beatgrids and editing workflows. That establishes product behavior, not its internal detector architecture.[23]
- rekordbox documents BPM/grid analysis and grid adjustment. Its 2026 manual also distinguishes a slower, higher-precision BeatGrid analysis option.[24]
- Mixxx documents constant-tempo analysis, offset correction, and manual fixes when detected grid positions are wrong. The cited 2.3 manual is older-version documentation and should not be treated as an exact description of today’s entire implementation.[25]
- I did not verify authoritative Traktor detector internals in this review.

I found no credible representative statistic establishing how often DJs correct grids manually. It would be misleading to invent a percentage or infer prevalence from the presence of correction controls.

Product implication: provide correction tools regardless of detector choice. Do not use proprietary-product anecdotes as an accuracy benchmark.

### 12. What “no ML” costs, and a licence-compatible option

Verdict: change “no ML” into “ML must win a benchmark and pass deployment/licensing gates.”

The evidence supports learned activation models as serious candidates, not automatic winners. BeatNet+ specifically finds improved beat/downbeat results from its learned representation/training changes, while the absolute downbeat score still leaves substantial error.[7]

Two concrete licence findings matter:

- Beat This! releases code and published weights under MIT, with approximately 8.1-MB smaller checkpoints and 78-MB main checkpoints. Its authors separately warn about training-data rights. This is a promising buffered-analysis candidate, not a verified causal browser solution.[26]
- madmom distinguishes permissively licensed source from model/data files under CC BY-NC-SA 4.0. Do not bundle its pretrained models into a commercial feature on the assumption that the source licence covers them. The licence text has pre-2024 origins.[27]

BeatNet’s repository declares CC BY 4.0, but the exact selected checkpoint, dependencies, and any reused offline components still require an artifact-level audit.[28]

My experiment:

- Run the current detector, a strengthened heuristic baseline, a causal BeatNet-family baseline, and Beat This! on the same references.
- Keep buffered and strictly causal evaluation separate.
- Measure tempo accuracy, beat timing, bar-phase accuracy, time to lock, jump rate, and correction burden.
- Port only a demonstrated winner to the target runtime.

Your existing 31 tracks are useful regression cases, but repeated tuning against them should not substitute for a held-out evaluation set.

***

## D. Platform, legal, and store risk

### 13. Chrome Web Store, DRM, and MV3 lifecycle

Verdict: keep the extension approach; change the support promises and lifecycle rationale.

Chrome officially supports user-invoked tab capture, including re-routing captured audio for playback. Tab-audio processing is therefore a documented API use, although that is not a guarantee of store acceptance for every implementation.[14]

Current policy requirements include an accurate privacy policy, narrow permissions, disclosed user-data handling, and purpose-limited use. Local-only processing still requires disclosure. The July 2026 policy update tightened the single-purpose necessity requirement, with enforcement beginning August 1, 2026.[29][30][31]

For WASM/ML, package executable JS and WASM with the extension. Chrome’s remote-hosted-code guidance explicitly includes remotely loaded WASM as executable code; that guidance originated before 2024.[32]

DRM limitation: I did not verify an authoritative current guarantee that Spotify Web/Widevine audio is capturable through this architecture. Neither “all DRM always works” nor “all DRM always fails” is justified by the reviewed evidence.

Recommended policy:

- Treat each protected source as separately tested and potentially unsupported.
- Do not implement protection circumvention.
- Distinguish technical capture success from rights to record, redistribute, or publicly perform.
- Obtain a targeted legal review before making protected-stream compatibility a commercial promise.

D2’s rationale needs correction: since Chrome 116, a stream ID obtained in a service worker can be consumed in an offscreen document under documented restrictions. “Streams cannot cross documents” does not establish that the visible mixer must own the audio engine.[14]

An offscreen document is a legitimate alternative, but it has lifecycle rules: `AUDIO_PLAYBACK` causes closure after 30 seconds without audio; other reasons do not impose that same lifetime limit. Choose reasons that match actual behavior.[33]

My recommendation: keep visible-window ownership if closing it is intentionally “stop the session.” Investigate offscreen ownership if UI reconnection or accidental-window-close resilience becomes a requirement.

### 14. Firefox, Safari, and Edge

Verdict: keep Chromium as the first platform; prioritize Edge before promising Firefox/Safari parity.

| Browser | Finding |
|---|---|
| Edge | Microsoft explicitly lists `tabCapture` for desktop MV3 extensions |
| Firefox | Do not confuse `tabs.captureTab()` screenshots with a live tab-audio stream |
| Safari | Equivalent extension capture was not verified; native capture does not automatically provide tab isolation |
| Web-page `getDisplayMedia()` | A possible alternate UX, not a drop-in replacement |

Edge’s support is explicitly documented for Windows, Linux, and macOS.[34]

Mozilla documents `tabs.captureTab()` as image capture. `getDisplayMedia()` requires user selection, includes video, and may return no audio even when requested; audio support varies by browser and chosen surface.[35][36]

What would change my mind: a tested port proving equivalent independent two-tab capture, permissions, lifecycle, and audio behavior—not just shared WebExtensions syntax.

***

## E. Overall architecture and decision

### 15. What I would build today

Verdict: keep the extension-first product and add optional native capability incrementally.

My proposed target:

```text
Extension
  Per-tab capture
  Svelte UI / session state
  Web Audio mixing
  AudioWorklet buffer / playback
  Worker-based analysis
  Selective WASM DSP

Optional native companion
  Authenticated control / PCM endpoint
  Queue and clock management
  Official Link / Link Audio SDK
  Diagnostics and installation support
```

This preserves a browser-only mode while allowing the native feature to earn its complexity. The key foundations exist: supported tab capture, supported browser WASM time stretching, and a public native Link Audio implementation. Their coexistence makes a staged architecture more defensible than an immediate rewrite.[8][14][2]

### Implementation sequence I recommend

These are proposed next steps, not work performed in this review.

1. Establish detection and latency baselines.
   - Expand held-out musical coverage.
   - Measure grid stability and bar accuracy, not only BPM.
   - Build repeatable end-to-end latency measurement.

2. Compare detection approaches outside the production engine.
   - Current heuristic.
   - Improved non-ML baseline.
   - Causal learned baseline.
   - Buffered high-accuracy reference.

3. Prototype one stereo browser mix → native companion → Live.
   - Keep the present mixer.
   - Instrument queues, drift, underruns, and reconnects.
   - Resolve SDK distribution terms before committing to proprietary shipping.

4. Evaluate existing key-lock DSP.
   - Start with Signalsmith’s supported browser implementation.
   - Compare sound quality, latency, memory, and sustained CPU.

5. Reconsider native engine migration only after those measurements.
   - Do not make a rewrite the prerequisite for fixing downbeats.

### Final decision table

| Decision | Verdict | Single strongest reason |
|---|---|---|
| D1 — MV3, TypeScript, Svelte, Web Audio | Keep | Chrome provides the required per-tab capture; existing WASM DSP can supplement the engine without a rewrite. [14][8] |
| D2 — Visible mixer owns audio | Investigate | Offscreen ownership is officially supported, so visible-window ownership is a product/lifecycle choice, not a platform necessity. [14][33] |
| D3 — Minimal permissions | Keep | Current store policy explicitly favors narrow, purpose-necessary data access and permissions. [29][37] |
| D4 — Carabiner + Node bridge | Change incrementally | Direct official SDK integration is the appropriate basis for a new Link Audio companion; retain existing tempo sync while proving it. [13][2] |
| D5 — No ML | Change | Causal joint beat/downbeat models warrant benchmarking, while blanket exclusion prevents an evidence-based product decision. [7] |
| D6 — Offline render tests, manual capture | Change | The documented capture/lifecycle boundary is outside an offline render test; add real-browser integration tests and measured device-level checks. [14][33] |

***

## Cross-check and outcome (TabDecks, 2026-11-05)

- **Verified by the agent:** Ableton's `Ableton/link` README names `LinkAudio.hpp` and the `LinkAudioHut` example
  and states the GPLv2+ / proprietary dual licence. `docs/api/link_carabiner.md` corrected accordingly.
- **Already true in our docs:** the Chrome 116 streamId-across-documents behaviour (`docs/api/tabcapture.md`);
  ADR-002 rejected the offscreen document for its own reasons (UI reach, extra permission), so D2 stays.
- **Decisions taken by the owner ("as suggested"):** product stays ML-free; learned models may be used only as
  offline benchmark references (ADR-009, Accepted). Link Audio companion parked as an idea
  (`docs/ideas/link-audio-companion.md`); contact Ableton about licence terms now. Backlog: key-lock library
  evaluation, end-to-end latency measurement, real-browser tests (feasibility doubtful), held-out track split.
