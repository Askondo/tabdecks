<script lang="ts">
  import type { EngineBridge } from '@/lib/stores/engine-bridge.svelte';
  import type { DeckId } from '@/messaging/protocol';
  import { SR, detailWindow, heatColor } from './waveform';

  interface Props {
    bridge: EngineBridge;
    deck: DeckId;
  }
  let { bridge, deck }: Props = $props();

  let canvas = $state<HTMLCanvasElement | null>(null);
  const t = $derived(bridge.transport[deck]);

  /** Visible absolute sample range — a grid-derived ~16-bar window that follows
   *  the playhead (see ./waveform). */
  function windowRange(): [number, number] {
    return detailWindow(t, bridge.grids[deck], SR);
  }

  // Animation-frame redraw (smooth playhead; the color heat-map reads the
  // per-bucket band store, which fills as audio records).
  $effect(() => {
    let raf = 0;
    const tick = () => {
      draw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  });

  function draw(): void {
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;
    const w = canvas.width;
    const h = canvas.height;
    const [from, to] = windowRange();
    const span = Math.max(1, to - from);

    ctx2d.clearRect(0, 0, w, h);

    // Peaks — each column colored by its bucket's band energy (deck-hued heat map).
    for (let x = 0; x < w; x++) {
      const a0 = from + (x / w) * span;
      const a1 = from + ((x + 1) / w) * span;
      const peak = bridge.peakBetween(deck, a0, a1);
      const bar = Math.max(1, peak * (h - 2));
      ctx2d.fillStyle = heatColor(deck, bridge.bandBetween(deck, a0, a1));
      ctx2d.fillRect(x, (h - bar) / 2, 1, bar);
    }

    // Beat-grid ticks (taller every 4th beat from the anchor)
    const grid = bridge.grids[deck];
    if (grid.bpm !== null && grid.anchor !== null) {
      const period = (60 / grid.bpm) * SR;
      const firstBeat = Math.ceil((from - grid.anchor) / period);
      const lastBeat = Math.floor((to - grid.anchor) / period);
      for (let b = firstBeat; b <= lastBeat; b++) {
        const x = ((grid.anchor + b * period - from) / span) * w;
        const isBar = ((b % 4) + 4) % 4 === 0;
        ctx2d.fillStyle = isBar ? 'rgba(232,232,238,0.35)' : 'rgba(232,232,238,0.12)';
        ctx2d.fillRect(x, 0, 1, isBar ? h : h * 0.5);
      }
    }

    // History boundary (older audio evicted)
    if (t.oldest > from) {
      const x = ((t.oldest - from) / span) * w;
      ctx2d.fillStyle = 'rgba(255,255,255,0.06)';
      ctx2d.fillRect(0, 0, x, h);
    }

    // Bar-loop region
    if (t.loopStart !== null && t.loopEnd !== null && t.loopEnd > from && t.loopStart < to) {
      const x0 = ((Math.max(t.loopStart, from) - from) / span) * w;
      const x1 = ((Math.min(t.loopEnd, to) - from) / span) * w;
      ctx2d.fillStyle = 'rgba(22,163,74,0.18)';
      ctx2d.fillRect(x0, 0, x1 - x0, h);
      ctx2d.fillStyle = '#16a34a';
      ctx2d.fillRect(x0, 0, 1, h);
      ctx2d.fillRect(x1 - 1, 0, 1, h);
    }

    // Cues
    ctx2d.fillStyle = '#facc15';
    for (const cue of t.cues) {
      if (cue == null || cue < from || cue > to) continue;
      const x = ((cue - from) / span) * w;
      ctx2d.fillRect(x - 1, 0, 2, 6);
    }

    // Playhead (purple while a quantized action is armed)
    const px = ((Math.min(t.readPos, to) - from) / span) * w;
    ctx2d.fillStyle = t.pending > 0 ? '#a78bfa' : '#e8e8ee';
    ctx2d.fillRect(px - 1, 0, 2, h);

    // Live edge marker — at the live edge's actual position in the window
    // (the window now follows the playhead, so it isn't always the right edge).
    if (t.mode !== 'track' && t.written >= from && t.written <= to) {
      const x = Math.min(((t.written - from) / span) * w, w - 2);
      ctx2d.fillStyle = '#4ade80';
      ctx2d.fillRect(x, 0, 2, h);
    }
  }

  let scrubbing = false;

  function seekFromEvent(e: PointerEvent): void {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const [from, to] = windowRange();
    bridge.seekAbs(deck, from + frac * (to - from));
  }

  function pointerDown(e: PointerEvent): void {
    scrubbing = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    seekFromEvent(e);
  }
</script>

<canvas
  bind:this={canvas}
  width="460"
  height="56"
  class="waveform"
  onpointerdown={pointerDown}
  onpointermove={(e) => scrubbing && seekFromEvent(e)}
  onpointerup={() => (scrubbing = false)}
  onpointercancel={() => (scrubbing = false)}
  title="Click/drag to scrub"
></canvas>

<style>
  .waveform {
    width: 100%;
    height: 56px;
    background: #0c0c11;
    border: 1px solid #23232e;
    border-radius: 6px;
    cursor: crosshair;
    touch-action: none;
  }
</style>
