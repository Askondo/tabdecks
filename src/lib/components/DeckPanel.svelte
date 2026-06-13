<script lang="ts">
  import BpmDisplay from './BpmDisplay.svelte';
  import SyncControls from './SyncControls.svelte';
  import EqSection from './EqSection.svelte';
  import Fader from './Fader.svelte';
  import FxSlot from './FxSlot.svelte';
  import Meter from './Meter.svelte';
  import TransportControls from './TransportControls.svelte';
  import WaveformStrip from './WaveformStrip.svelte';
  import WaveformOverview from './WaveformOverview.svelte';
  import { FX_SLOTS } from '@/audio/deck';
  import type { EngineBridge } from '@/lib/stores/engine-bridge.svelte';
  import type { DeckId } from '@/messaging/protocol';

  interface Props {
    bridge: EngineBridge;
    deck: DeckId;
  }
  let { bridge, deck }: Props = $props();

  const state = $derived(bridge.decks[deck]);
  // svelte-ignore state_referenced_locally -- deck/engine are fixed per panel instance
  const analyser = bridge.engine.decks[deck].analyser;
</script>

<section class="deck" class:live={state.status === 'live'} data-deck={deck}>
  <header class="header-row" class:mirror={deck === 'B'}>
    <div class="deck-label">
      <h2>Deck {deck}</h2>
      <p class="status {state.status}" title={state.error ?? state.title}>
        {#if state.status === 'empty'}
          No tab assigned
        {:else if state.status === 'live'}
          ● {state.title}
        {:else if state.status === 'disconnected'}
          Disconnected — {state.title}
        {:else}
          Error: {state.error}
        {/if}
      </p>
    </div>
    <div class="sync-group">
      <SyncControls {bridge} {deck} />
      <button
        class="pfl"
        class:on={bridge.routing.pfl[deck]}
        onclick={() => bridge.setPfl(deck, !bridge.routing.pfl[deck])}
        title="Pre-fade listen (headphone cue)"
      >
        🎧
      </button>
    </div>
    <div class="bpm-group">
      <BpmDisplay {bridge} {deck} />
    </div>
  </header>

  <WaveformStrip {bridge} {deck} />
  <WaveformOverview {bridge} {deck} />

  <EqSection {bridge} {deck} />

  <div class="controls-row">
    <Meter {analyser} />
    <Fader
      label="Vol"
      value={bridge.faders[deck]}
      vertical
      onchange={(v) => bridge.setFader(deck, v)}
    />
    <Fader
      label="Trim"
      value={bridge.trims[deck]}
      min={0}
      max={2}
      vertical
      onchange={(v) => bridge.setTrim(deck, v)}
    />
  </div>

  <TransportControls {bridge} {deck} />

  <div class="fx-slots">
    {#each Array.from({ length: FX_SLOTS }, (_, i) => i) as slot (slot)}
      <FxSlot {bridge} {deck} {slot} />
    {/each}
  </div>
</section>

<style>
  .deck {
    border: 1px solid #2a2a36;
    border-radius: 10px;
    padding: 14px;
    background: #16161e;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .deck.live[data-deck='A'] {
    border-color: #2563eb;
  }
  .deck.live[data-deck='B'] {
    border-color: #d97706;
  }
  /* Single header row: deck-label | sync-group | bpm-group.
     Mirror (deck B) reverses so bpm-group is on the inner (left) edge. */
  .header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .header-row.mirror {
    flex-direction: row-reverse;
  }
  .deck-label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  h2 {
    margin: 0;
    font-size: 14px;
    color: #c9cde0;
  }
  .sync-group {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .bpm-group {
    flex-shrink: 0;
  }
  .pfl {
    padding: 3px 7px;
    border-radius: 4px;
    border: 1px solid #343442;
    background: transparent;
    cursor: pointer;
    filter: grayscale(1) opacity(0.6);
  }
  .pfl.on {
    background: #0891b2;
    border-color: #0891b2;
    filter: none;
  }
  .status {
    margin: 0;
    font-size: 12px;
    color: #9aa0b4;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 200px;
  }
  .status.live {
    color: #4ade80;
  }
  .status.error {
    color: #f87171;
  }
  .controls-row {
    display: flex;
    flex-direction: row;
    justify-content: center;
    align-items: center;
    gap: 24px;
  }
  .fx-slots {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
</style>
