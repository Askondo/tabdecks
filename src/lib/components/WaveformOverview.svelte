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

  /** Full retained span: the marked region in track mode, else the whole
   *  rolling history (oldest → live edge). */
  function overviewRange(): [number, number] {
    if (t.mode === 'track' && t.trackStart !== null && t.trackEnd !== null) {
      return [t.trackStart, t.trackEnd];
    }
    return [t.oldest, Math.max(t.oldest + 1, t.written)];
  }

  $effect(() => {
    void t.written;
    void t.readPos;
    void t.mode;
    void t.oldest;
    void bridge.grids[deck].bpm;
    void t.loopStart;
    void t.loopEnd;
    draw();
  });

  function draw(): void {
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;
    const w = canvas.width;
    const h = canvas.height;
    const [from, to] = overviewRange();
    const span = Math.max(1, to - from);

    ctx2d.clearRect(0, 0, w, h);

    // Peaks — same deck-hued band heat map as the detail strip.
    for (let x = 0; x < w; x++) {
      const a0 = from + (x / w) * span;
      const a1 = from + ((x + 1) / w) * span;
      const peak = bridge.peakBetween(deck, a0, a1);
      const bar = Math.max(1, peak * (h - 2));
      ctx2d.fillStyle = heatColor(deck, bridge.bandBetween(deck, a0, a1));
      ctx2d.fillRect(x, (h - bar) / 2, 1, bar);
    }

    // Bottom-anchored beat/bar/phrase grid markers.
    const grid = bridge.grids[deck];
    if (grid.bpm !== null && grid.anchor !== null) {
      const period = (60 / grid.bpm) * SR;
      const offset = grid.downbeatOffset ?? 0;
      const phraseBars = grid.phraseBars ?? 16;
      const firstBeat = Math.ceil((from - grid.anchor) / period);
      const lastBeat  = Math.floor((to   - grid.anchor) / period);
      for (let b = firstBeat; b <= lastBeat; b++) {
        const x = ((grid.anchor + b * period - from) / span) * w;
        const beatInBar = ((b - offset) % 4 + 4) % 4;
        const barIndex  = Math.floor((b - offset) / 4);
        const isBar1    = beatInBar === 0;
        const isPhrase1 = isBar1 && barIndex % phraseBars === 0;
        if (isPhrase1) {
          ctx2d.fillStyle = 'rgba(255,255,255,0.75)';
          ctx2d.fillRect(x, h - 6, 1, 6);
        } else if (isBar1) {
          ctx2d.fillStyle = 'rgba(255,255,255,0.40)';
          ctx2d.fillRect(x, h - 4, 1, 4);
        } else {
          ctx2d.fillStyle = 'rgba(255,255,255,0.10)';
          ctx2d.fillRect(x, h - 2, 1, 2);
        }
      }
    }

    // Bar-loop region (same green as the detail strip)
    if (t.loopStart !== null && t.loopEnd !== null && t.loopEnd > from && t.loopStart < to) {
      const x0 = ((Math.max(t.loopStart, from) - from) / span) * w;
      const x1 = ((Math.min(t.loopEnd, to) - from) / span) * w;
      ctx2d.fillStyle = 'rgba(22,163,74,0.22)';
      ctx2d.fillRect(x0, 0, Math.max(1, x1 - x0), h);
      ctx2d.fillStyle = '#16a34a';
      ctx2d.fillRect(x0, 0, 1, h);
      ctx2d.fillRect(x1 - 1, 0, 1, h);
    }

    // Track markers
    ctx2d.fillStyle = '#f59e0b';
    for (const m of [t.trackStart, t.trackEnd]) {
      if (m === null || m < from || m > to) continue;
      const x = ((m - from) / span) * w;
      ctx2d.fillRect(x - 1, 0, 2, h);
    }

    // Window indicator — the slice the detail strip is currently showing.
    const [wf, wt] = detailWindow(t, bridge.grids[deck], SR);
    if (wt > from && wf < to) {
      const ix0 = ((Math.max(wf, from) - from) / span) * w;
      const ix1 = ((Math.min(wt, to) - from) / span) * w;
      const iw = Math.max(2, ix1 - ix0);
      ctx2d.fillStyle = 'rgba(232,232,238,0.10)';
      ctx2d.fillRect(ix0, 0, iw, h);
      ctx2d.strokeStyle = 'rgba(232,232,238,0.7)';
      ctx2d.lineWidth = 1;
      ctx2d.strokeRect(ix0 + 0.5, 0.5, iw - 1, h - 1);
    }

    // Playhead
    const px = ((Math.min(t.readPos, to) - from) / span) * w;
    ctx2d.fillStyle = t.pending > 0 ? '#a78bfa' : '#e8e8ee';
    ctx2d.fillRect(px - 1, 0, 2, h);
  }

  let scrubbing = false;

  function seekFromEvent(e: PointerEvent): void {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const [from, to] = overviewRange();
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
  height="28"
  class="overview"
  onpointerdown={pointerDown}
  onpointermove={(e) => scrubbing && seekFromEvent(e)}
  onpointerup={() => (scrubbing = false)}
  onpointercancel={() => (scrubbing = false)}
  title="Overview — click/drag to scrub"
></canvas>

<style>
  .overview {
    width: 100%;
    height: 28px;
    background: #0a0a0e;
    border: 1px solid #1d1d26;
    border-radius: 6px;
    cursor: crosshair;
    touch-action: none;
  }
</style>
