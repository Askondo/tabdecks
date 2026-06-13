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

<section class="deck" class:live={state.status === 'live'} class:mirror={deck === 'B'} data-deck={deck}>
  <div class="deck-main">
  <header>
    <div class="head-row">
      <h2>Deck {deck}</h2>
      <BpmDisplay {bridge} {deck} />
    </div>
    <div class="sync-row" class:mirror={deck === 'B'}>
      <SyncControls {bridge} {deck} />
      <div class="xfassign" title="Crossfader assign: A side · thru (always on) · B side">
        {#each ['A', 'thru', 'B'] as const as mode (mode)}
          <button
            class="xfa"
            class:on={bridge.xfAssign[deck] === mode}
            onclick={() => bridge.setXfAssign(deck, mode)}
            aria-label="Assign deck {deck} to {mode}"
          >
            {mode === 'thru' ? '⊘' : mode}
          </button>
        {/each}
      </div>
      <button
        class="pfl"
        class:on={bridge.routing.pfl[deck]}
        onclick={() => bridge.setPfl(deck, !bridge.routing.pfl[deck])}
        title="Pre-fade listen (headphone cue)"
      >
        🎧
      </button>
    </div>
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
  </header>

  <WaveformStrip {bridge} {deck} />
  <WaveformOverview {bridge} {deck} />

  <EqSection {bridge} {deck} />

  <TransportControls {bridge} {deck} />

  <div class="fx-slots">
    {#each Array.from({ length: FX_SLOTS }, (_, i) => i) as slot (slot)}
      <FxSlot {bridge} {deck} {slot} />
    {/each}
  </div>
  </div><!-- end deck-main -->

  <div class="controls">
    <Fader
      label="Trim"
      value={bridge.trims[deck]}
      min={0}
      max={2}
      vertical
      onchange={(v) => bridge.setTrim(deck, v)}
    />
    <Fader
      label="Vol"
      value={bridge.faders[deck]}
      vertical
      onchange={(v) => bridge.setFader(deck, v)}
    />
    <Meter {analyser} />
  </div>
</section>

<style>
  .deck {
    border: 1px solid #2a2a36;
    border-radius: 10px;
    padding: 14px;
    background: #16161e;
    display: flex;
    flex-direction: row;
    align-items: stretch;
    gap: 12px;
  }
  .deck-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .deck.mirror .controls {
    order: -1;
  }
  .deck.live[data-deck='A'] {
    border-color: #2563eb;
  }
  .deck.live[data-deck='B'] {
    border-color: #d97706;
  }
  h2 {
    margin: 0 0 6px;
    font-size: 14px;
    color: #c9cde0;
  }
  .head-row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 10px;
  }
  .sync-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .sync-row.mirror {
    flex-direction: row-reverse;
  }
  .xfassign {
    display: flex;
    gap: 2px;
  }
  .xfa {
    width: 22px;
    height: 22px;
    border: 1px solid #343442;
    background: transparent;
    color: #9aa0b4;
    font-size: 11px;
    border-radius: 4px;
    cursor: pointer;
  }
  .xfa.on {
    background: #4f7cff;
    border-color: #4f7cff;
    color: #fff;
    font-weight: 700;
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
    max-width: 100%;
  }
  .status.live {
    color: #4ade80;
  }
  .status.error {
    color: #f87171;
  }
  .controls {
    display: flex;
    justify-content: center;
    gap: 28px;
  }
  .fx-slots {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
</style>
