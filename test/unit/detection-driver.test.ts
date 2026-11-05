// Mixer/harness parity: the mixer runs detection inside DeckTransport's port handler, the offline harness
// (tools/detect-eval/simulate.ts) drives the DetectionDriver directly. Both must end in the same grid for
// the same PCM, or detect:eval numbers say nothing about what the DJ sees.
import { describe, expect, it, vi } from 'vitest';

// DeckTransport builds an AudioWorkletNode; node has none. A port stub is all the handler needs.
class FakeWorkletNode {
  port: { onmessage: ((e: { data: unknown }) => void) | null; postMessage: (m: unknown) => void } = {
    onmessage: null,
    postMessage: () => {},
  };
  parameters = new Map<string, { value: number }>();
}
vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);

import { DeckTransport } from '../../src/audio/transport';
import { simulateRun, workletMessages } from '../../tools/detect-eval/simulate';

const SR = 48000;

/** Phrased kick track; by default 125 BPM with a 4 s break (silence) in the middle, to exercise the gap/re-lock
 *  path. `into` writes into an existing buffer from `fromS` (a second track captured onto the deck). */
function track(bpm = 125, seconds = 70, breakAt: number | null = 30, into?: Float32Array, fromS = 0): Float32Array {
  const pcm = into ?? new Float32Array(seconds * SR);
  const period = (60 / bpm) * SR;
  for (let k = 0; ; k++) {
    const pos = Math.round((fromS + 0.5) * SR + k * period);
    if (pos >= pcm.length || pos >= (fromS + seconds) * SR) break;
    if (breakAt !== null && pos > breakAt * SR && pos < (breakAt + 4) * SR) continue;
    const gain = (k % 4 === 0 ? 1 : 0.6) * (Math.floor(k / 4) % 16 >= 8 ? 0.5 : 1);
    for (let i = 0; i < 0.12 * SR && pos + i < pcm.length; i++) {
      pcm[pos + i]! += gain * Math.exp(-i / (0.03 * SR)) * Math.sin((2 * Math.PI * 55 * i) / SR);
    }
  }
  return pcm;
}

describe('detection-driver', () => {
  it('DeckTransport and simulate.ts produce identical grid states for the same PCM', () => {
    const pcm = track();
    const opts = { startSample: 0, durationS: 70 };

    const sim = simulateRun(pcm, SR, opts).snaps;

    const transport = new DeckTransport({ sampleRate: SR } as unknown as AudioContext);
    let estimates = 0;
    let peaksPathEstimates = 0; // estimates made on the fast re-lock path (inside a peaks message)
    let inPeaks = false;
    transport.onEstimate = () => {
      estimates++;
      if (inPeaks) peaksPathEstimates++;
    };
    const port = (transport.node as unknown as FakeWorkletNode).port;
    const live: typeof sim = [];
    for (const m of workletMessages(pcm, SR, opts)) {
      inPeaks = m.type === 'peaks';
      port.onmessage!({ data: m.type === 'status' ? { ...m, status: { ...m.status } } : m });
      inPeaks = false;
      if (m.type === 'status') {
        const g = transport.grid.state;
        live.push({
          atSample: m.status.written,
          bpm: g.bpm,
          anchor: g.anchor,
          downbeatOffset: g.downbeatOffset,
          confidence: g.confidence,
          tempoLock: g.tempoLock,
        });
      }
    }

    expect(live).toEqual(sim);
    expect(sim.length).toBeGreaterThan(1000);
    expect(estimates).toBeGreaterThan(40); // the sequence really exercised estimation
    expect(peaksPathEstimates).toBeGreaterThan(0); // …including the fast re-lock path after the break
    const last = transport.grid.state;
    expect(Math.abs(last.bpm! - 125)).toBeLessThan(0.01);
    expect(last.tempoLock).toBe('locked');
    expect(last.downbeatOffset).not.toBeNull(); // phrase path ran, not just tempo
  });

  /** Feed `pcm` through a DeckTransport; `at(seconds, transport)` runs once when the live edge passes `seconds`. */
  function play(pcm: Float32Array, at?: [number, (t: DeckTransport) => void]): { t: DeckTransport; states: { s: number; bpm: number | null; lock: string }[] } {
    const t = new DeckTransport({ sampleRate: SR } as unknown as AudioContext);
    const port = (t.node as unknown as FakeWorkletNode).port;
    const states: { s: number; bpm: number | null; lock: string }[] = [];
    let fired = false;
    for (const m of workletMessages(pcm, SR, { startSample: 0, durationS: pcm.length / SR })) {
      port.onmessage!({ data: m });
      if (m.type !== 'status') continue;
      const s = m.status.written / SR;
      if (at && !fired && s >= at[0]) {
        fired = true;
        at[1](t);
      }
      states.push({ s, bpm: t.grid.state.bpm, lock: t.grid.state.tempoLock });
    }
    return { t, states };
  }

  it('a grid reset (new tab captured onto the deck, AUTO) restarts tempo finding', () => {
    const both = new Float32Array(90 * SR);
    track(124, 45, null, both, 0);
    track(140, 45, null, both, 45);

    const before = play(both).states.find((x) => x.s >= 45)!;
    expect(before.lock).toBe('locked'); // precondition: the first track's tempo was locked

    // Deck.attach calls grid.clearManual() when a new tab is captured: the tracker must start over, so the
    // first grid after the reset is the NEW tempo, still searching — not the old locked one handed back.
    const { states } = play(both, [45, (t) => t.grid.clearManual()]);
    const after = states.filter((x) => x.s > 45);
    expect(after[0]!.bpm).toBeNull();
    const firstGrid = after.find((x) => x.bpm !== null)!;
    expect(firstGrid.lock).toBe('searching');
    expect(Math.abs(firstGrid.bpm! - 140)).toBeLessThan(2);
    const last = after.at(-1)!;
    expect(Math.abs(last.bpm! - 140)).toBeLessThan(0.05);
    expect(last.lock).toBe('locked');
  });
});
