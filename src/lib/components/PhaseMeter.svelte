<script lang="ts">
  import type { EngineBridge } from '@/lib/stores/engine-bridge.svelte';
  import type { DeckId } from '@/messaging/protocol';
  import { SR } from './waveform';

  interface Props {
    bridge: EngineBridge;
  }
  let { bridge }: Props = $props();

  const STEPS = 16;

  function stepOf(deck: DeckId): number | null {
    const g = bridge.grids[deck];
    const t = bridge.transport[deck];
    if (g.bpm === null || g.anchor === null) return null;
    const beatPeriod = (60 / g.bpm) * SR;
    const rawBeat = (t.readPos - g.anchor) / beatPeriod;
    const downbeatOffset = g.downbeatOffset ?? 0;
    const beatInBar = ((Math.floor(rawBeat) - downbeatOffset) % 4 + 4) % 4;
    const beatFrac = rawBeat - Math.floor(rawBeat);
    return Math.floor(((beatInBar + beatFrac) / 4) * STEPS);
  }

  const stepA = $derived(stepOf('A'));
  const stepB = $derived(stepOf('B'));

  // Phase error: the non-master deck's error in beats.
  const slaveId = $derived<DeckId>(bridge.sync.master === 'A' ? 'B' : 'A');
  const phaseErr = $derived(bridge.sync.error[slaveId]);
  const errColor = $derived(
    !Number.isFinite(phaseErr) ? '#6b7088'
    : Math.abs(phaseErr) <= 0.02 ? '#4ade80'
    : Math.abs(phaseErr) <= 0.1  ? '#f59e0b'
    : '#f87171',
  );

  // Beat-length in ms per deck (for grid nudge buttons).
  const beatMsA = $derived(bridge.grids.A.bpm ? 60000 / bridge.grids.A.bpm : 0);
  const beatMsB = $derived(bridge.grids.B.bpm ? 60000 / bridge.grids.B.bpm : 0);
</script>

<div class="phase-meter">
  <!-- Deck A nudge: back-one-beat | fine-back | fine-fwd | fwd-one-beat -->
  <div class="nudge-group">
    <button class="nb" onclick={() => bridge.nudgeGrid('A', -beatMsA)} disabled={!beatMsA} title="Grid back 1 beat">◀◀</button>
    <button class="nb" onclick={() => bridge.nudgeGrid('A', -10)} title="Grid −10 ms">◀</button>
    <button class="nb" onclick={() => bridge.nudgeGrid('A', 10)}  title="Grid +10 ms">▶</button>
    <button class="nb" onclick={() => bridge.nudgeGrid('A', beatMsA)}  disabled={!beatMsA} title="Grid fwd 1 beat">▶▶</button>
    <span class="deck-label">A</span>
  </div>

  <div class="meter-col">
    <div class="steps">
      {#each Array.from({ length: STEPS }, (_, i) => i) as i (i)}
        {@const hasA = stepA === i}
        {@const hasB = stepB === i}
        <div class="step" class:step-a={hasA && !hasB} class:step-b={!hasA && hasB} class:step-ab={hasA && hasB}></div>
      {/each}
    </div>
    <div class="err" style="color:{errColor}" title="Phase error: master−slave in beats">
      {Number.isFinite(phaseErr) ? (phaseErr >= 0 ? '+' : '') + phaseErr.toFixed(2) + ' b' : '—'}
    </div>
  </div>

  <!-- Deck B nudge: mirrored (▶▶ ▶ ◀ ◀◀ reading left-to-right) -->
  <div class="nudge-group flip">
    <span class="deck-label">B</span>
    <button class="nb" onclick={() => bridge.nudgeGrid('B', -beatMsB)} disabled={!beatMsB} title="Grid back 1 beat">◀◀</button>
    <button class="nb" onclick={() => bridge.nudgeGrid('B', -10)} title="Grid −10 ms">◀</button>
    <button class="nb" onclick={() => bridge.nudgeGrid('B', 10)}  title="Grid +10 ms">▶</button>
    <button class="nb" onclick={() => bridge.nudgeGrid('B', beatMsB)}  disabled={!beatMsB} title="Grid fwd 1 beat">▶▶</button>
  </div>
</div>

<style>
  .phase-meter {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .nudge-group {
    display: flex;
    align-items: center;
    gap: 3px;
  }
  .deck-label {
    font-size: 9px;
    font-weight: 700;
    color: #9aa0b4;
    letter-spacing: 0.1em;
    padding: 0 2px;
  }
  .nb {
    font-size: 9px;
    padding: 3px 5px;
    border-radius: 4px;
    border: 1px solid #343442;
    background: transparent;
    color: #9aa0b4;
    cursor: pointer;
  }
  .nb:disabled {
    opacity: 0.3;
    cursor: default;
  }
  .nb:active { background: #4f7cff; color: #fff; }

  .meter-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .steps {
    display: flex;
    gap: 2px;
  }
  .step {
    width: 12px;
    height: 18px;
    border-radius: 2px;
    background: #1d1d26;
    border: 1px solid #2a2a36;
  }
  /* Beat boundaries: every 4th step slightly taller / brighter border */
  .step:nth-child(4n+1) {
    border-color: #3a3a4e;
  }
  .step-a  { background: #06b6d4; border-color: #06b6d4; }
  .step-b  { background: #f59e0b; border-color: #f59e0b; }
  .step-ab { background: #4ade80; border-color: #4ade80; }

  .err {
    font-size: 10px;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.04em;
  }
</style>
