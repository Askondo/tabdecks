// Shared waveform geometry for the detail strip and the overview minimap.
import type { BeatGridState } from '@/audio/beatgrid';
import type { BandLevels } from '@/audio/transport';
import type { DeckId } from '@/messaging/protocol';
import type { TransportUiState } from '@/lib/stores/engine-bridge.svelte';

export const SR = 48000;
/** Detail-view width in bars when a beat grid is available. */
export const BARS_VISIBLE = 16;
/** Detail-view width (seconds) when there's no grid to derive a bar count. */
const FALLBACK_WINDOW_S = 45;

/**
 * Color for a waveform column from its bucket's band energy. Anchored to each
 * deck's hue (A≈blue, B≈amber); rising intensity ramps the hue toward the deck's
 * **complementary** color and brightens it, so loud/dense sections read as "hot".
 * Band balance (bass↔high) nudges within that ramp.
 */
const HEAT = {
  A: { base: 220, comp: 40 }, // blue → amber
  B: { base: 35, comp: 215 }, // amber → blue
} as const;

export function heatColor(deck: DeckId, b: BandLevels): string {
  const total = b.low + b.mid + b.high;
  const intensity = Math.min(1, total * 2); // RMS sum → 0..1 (tuned in QA)
  const balance = total > 1e-6 ? (b.high - b.low) / total : 0; // -1 bass … +1 high
  const { base, comp } = HEAT[deck];
  // toward the complement with intensity, nudged by band balance
  const t = Math.min(1, Math.max(0, 0.45 * intensity + 0.3 * (balance * 0.5 + 0.5)));
  const hue = base + (comp - base) * t;
  const sat = 55 + 40 * intensity;
  const light = 28 + 44 * intensity;
  return `hsl(${hue.toFixed(0)} ${sat.toFixed(0)}% ${light.toFixed(0)}%)`;
}

/** Width of the detail view in absolute samples (16 bars of 4 beats, or the
 *  time-based fallback when the grid BPM is unknown). */
export function detailWindowSamples(grid: BeatGridState, sr = SR): number {
  if (grid.bpm !== null && grid.bpm > 0) {
    const beatSamples = (60 / grid.bpm) * sr;
    return BARS_VISIBLE * 4 * beatSamples;
  }
  return FALLBACK_WINDOW_S * sr;
}

/**
 * Absolute [from, to] sample range the detail strip shows. Live mode pins the
 * live edge to the right; otherwise the window follows the playhead (centred),
 * clamped to the retained history. The overview draws this same range as its
 * window indicator.
 */
export function detailWindow(t: TransportUiState, grid: BeatGridState, sr = SR): [number, number] {
  const span = detailWindowSamples(grid, sr);
  if (t.mode === 'live') {
    return [Math.max(0, t.written - span), t.written];
  }
  let from = t.readPos - span / 2;
  let to = from + span;
  if (to > t.written) {
    to = t.written;
    from = to - span;
  }
  if (from < t.oldest) {
    from = t.oldest;
    to = from + span;
  }
  if (from < 0) from = 0;
  return [from, to];
}
