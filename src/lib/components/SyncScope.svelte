<script lang="ts">
  import type { EngineBridge } from '@/lib/stores/engine-bridge.svelte';
  import type { SyncDiag } from '@/audio/sync';
  import type { DeckId } from '@/messaging/protocol';
  import { DEFAULT_PLL } from '@/dsp/pll';

  interface Props {
    bridge: EngineBridge;
  }
  let { bridge }: Props = $props();

  let open = $state(false);
  let copied = $state(false);

  // The non-master deck is the one being driven — that's what we scope.
  const slaveId = $derived<DeckId>(bridge.sync.master === 'A' ? 'B' : 'A');
  const diag = $derived<SyncDiag[]>(bridge.syncDiag[slaveId]);
  const last = $derived<SyncDiag | null>(diag.length ? diag[diag.length - 1]! : null);
  const engaged = $derived(bridge.sync.engaged[slaveId]);

  // The slave's detector knows something its frozen grid does not (the grid never moves under the loop).
  // Both synced grids are frozen (the chased master too), so either deck can have something to tell.
  function describe(h: string, who: string): string {
    if (h === 'changed') return `${who}: tempo changed? release SYNC to follow it`;
    if (h === 'refined') return `${who}: grid refined, re-SYNC to apply`;
    return '';
  }
  const hintText = $derived(
    [describe(last?.tempoHint ?? 'none', slaveId), describe(last?.masterTempoHint ?? 'none', String(bridge.sync.master))]
      .filter(Boolean)
      .join(' · '),
  );
  const hint = $derived(hintText ? 'on' : 'none');

  // Audible tempos (should converge once locked).
  const masterAudible = $derived(last ? last.ratio * last.deckBpm : null);
  const deckAudible = $derived(last ? last.deckBpm * last.actualRate : null);

  // Raw detection on the slave deck (pre-grid) — exposes BPM jitter / octave
  // ambiguity vs the frozen grid. altBpm near 2×/0.5× rawBpm = octave wobble.
  const det = $derived(bridge.gridDiag[slaveId]);

  const W = 240;
  const H = 38;

  /** SVG path over `values`, mapping [lo,hi]→[H,0]; breaks the line on non-finite. */
  function linePath(values: number[], lo: number, hi: number): string {
    const span = hi - lo || 1;
    let d = '';
    let pen = false;
    for (let i = 0; i < values.length; i++) {
      const v = values[i]!;
      if (!Number.isFinite(v)) { pen = false; continue; }
      const x = values.length > 1 ? (i / (values.length - 1)) * W : 0;
      const yClamped = Math.min(1, Math.max(0, (v - lo) / span));
      const y = H - yClamped * H;
      d += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)} `;
      pen = true;
    }
    return d.trim();
  }

  function yAt(v: number, lo: number, hi: number): number {
    const span = hi - lo || 1;
    return H - Math.min(1, Math.max(0, (v - lo) / span)) * H;
  }

  // ── Series ────────────────────────────────────────────────────────────────
  const errVals = $derived(diag.map((d) => d.errorBeats));
  const ERR_LO = -0.1;
  const ERR_HI = 0.1;

  // Rate window: pad around the min/max of all three traces.
  const rateBounds = $derived.by(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const d of diag) {
      for (const v of [d.commandedRate, d.actualRate, d.ratio]) {
        if (!Number.isFinite(v)) continue;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (!Number.isFinite(lo)) return { lo: 0.98, hi: 1.02 };
    const pad = Math.max(0.002, (hi - lo) * 0.15);
    return { lo: lo - pad, hi: hi + pad };
  });

  const CLAMP = DEFAULT_PLL.integralClamp;

  // Disturbance / coast shading: x-ranges (px) where the loop wasn't correcting.
  const shades = $derived.by(() => {
    const out: Array<{ x: number; w: number; kind: 'gap' | 'coast' }> = [];
    const n = diag.length;
    if (n < 2) return out;
    const dx = W / (n - 1);
    for (let i = 0; i < n; i++) {
      const d = diag[i]!;
      if (d.inGap || d.coasting) {
        out.push({ x: i * dx - dx / 2, w: dx, kind: d.inGap ? 'gap' : 'coast' });
      }
    }
    return out;
  });

  // Anchor-jump markers (x px) — a step in either grid anchor between samples.
  const anchorJumps = $derived.by(() => {
    const out: Array<{ x: number; who: 'm' | 'd' }> = [];
    const n = diag.length;
    if (n < 2) return out;
    const dx = W / (n - 1);
    for (let i = 1; i < n; i++) {
      if (diag[i]!.masterAnchor !== diag[i - 1]!.masterAnchor) out.push({ x: i * dx, who: 'm' });
      if (diag[i]!.deckAnchor !== diag[i - 1]!.deckAnchor) out.push({ x: i * dx, who: 'd' });
    }
    return out;
  });

  // How often the slave grid anchor moved over the window — should be ~0 while
  // synced (the grid is frozen). A non-zero count points back at anchor fighting.
  const deckAnchorMoves = $derived(anchorJumps.filter((j) => j.who === 'd').length);

  async function copyTrace() {
    try {
      await navigator.clipboard.writeText(bridge.dumpSyncTrace());
      copied = true;
      setTimeout(() => (copied = false), 1200);
    } catch {
      copied = false;
    }
  }

  function fmtBpm(v: number | null): string {
    return v === null ? '—' : v.toFixed(1);
  }
</script>

<div class="scope">
  <button
    class="toggle"
    class:on={open}
    class:hinted={hint !== 'none'}
    onclick={() => (open = !open)}
    title={hintText ? `Sync diagnostics scope: ${hintText}` : 'Sync diagnostics scope'}
  >
    SCOPE
  </button>

  {#if open}
    <div class="panel">
      <div class="head">
        <span class="title">SYNC · {slaveId} → {bridge.sync.master}</span>
        <button class="copy" onclick={copyTrace}>{copied ? 'copied ✓' : 'Copy trace'}</button>
      </div>

      {#if !engaged}
        <div class="empty">Engage sync to capture telemetry.</div>
      {:else if diag.length < 2}
        <div class="empty">Collecting…</div>
      {:else}
        {#if hintText}<div class="hint" role="status">{hintText}</div>{/if}
        <div class="readout">
          <span>master <b>{fmtBpm(masterAudible)}</b></span>
          <span>deck <b>{fmtBpm(deckAudible)}</b></span>
          <span class:warn={last && Math.abs(last.errorBeats) > 0.02}>
            err <b>{last && Number.isFinite(last.errorBeats) ? (last.errorBeats >= 0 ? '+' : '') + last.errorBeats.toFixed(3) : '—'}</b> b
          </span>
        </div>

        <div class="readout det">
          <span>detect <b>{det ? det.rawBpm.toFixed(1) : '—'}</b></span>
          <span>grid <b>{det && det.gridBpm !== null ? det.gridBpm.toFixed(2) : '—'}</b></span>
          <span class:warn={!!det && det.altBpm > 0 && det.altScore > 0.6 * (det.confidence || 1)}>
            alt <b>{det && det.altBpm > 0 ? det.altBpm.toFixed(1) : '—'}</b>
          </span>
          <span class:warn={deckAnchorMoves > 0}>anchorΔ <b>{deckAnchorMoves}</b></span>
          <span title="Detected downbeat (beat-of-bar). Bars only auto-align if both decks agree.">
            ↓bar <b>{det && det.downbeatOffset !== null ? det.downbeatOffset : '—'}</b>
          </span>
        </div>

        <!-- Phase error -->
        <div class="chart">
          <span class="lbl">phase err (b)</span>
          <svg viewBox="0 0 {W} {H}" preserveAspectRatio="none">
            <!-- good band ±0.02 -->
            <rect x="0" y={yAt(0.02, ERR_LO, ERR_HI)} width={W} height={yAt(-0.02, ERR_LO, ERR_HI) - yAt(0.02, ERR_LO, ERR_HI)} class="band" />
            <line x1="0" y1={yAt(0, ERR_LO, ERR_HI)} x2={W} y2={yAt(0, ERR_LO, ERR_HI)} class="zero" />
            {#each shades as s (s.x)}<rect x={s.x} y="0" width={s.w} height={H} class={s.kind} />{/each}
            {#each anchorJumps as j (j.x + j.who)}<line x1={j.x} y1="0" x2={j.x} y2={H} class="jump {j.who}" />{/each}
            <path d={linePath(errVals, ERR_LO, ERR_HI)} class="trace err" />
          </svg>
        </div>

        <!-- Rate: commanded vs actual vs ratio baseline -->
        <div class="chart">
          <span class="lbl">rate</span>
          <svg viewBox="0 0 {W} {H}" preserveAspectRatio="none">
            {#each shades as s (s.x)}<rect x={s.x} y="0" width={s.w} height={H} class={s.kind} />{/each}
            <path d={linePath(diag.map((d) => d.ratio), rateBounds.lo, rateBounds.hi)} class="trace ratio" />
            <path d={linePath(diag.map((d) => d.commandedRate), rateBounds.lo, rateBounds.hi)} class="trace cmd" />
            <path d={linePath(diag.map((d) => d.actualRate), rateBounds.lo, rateBounds.hi)} class="trace act" />
          </svg>
        </div>

        <!-- Integral (windup) -->
        <div class="chart">
          <span class="lbl">integral</span>
          <svg viewBox="0 0 {W} {H}" preserveAspectRatio="none">
            <line x1="0" y1={yAt(0, -CLAMP, CLAMP)} x2={W} y2={yAt(0, -CLAMP, CLAMP)} class="zero" />
            <path d={linePath(diag.map((d) => d.integral), -CLAMP, CLAMP)} class="trace integ" />
          </svg>
        </div>

        <div class="legend">
          <span class="k cmd">commanded</span>
          <span class="k act">actual</span>
          <span class="k ratio">ratio</span>
          <span class="k jm">▏master anchor</span>
          <span class="k jd">▏deck anchor</span>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .scope { position: relative; }
  .toggle {
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.1em;
    padding: 4px 7px;
    border-radius: 4px;
    border: 1px solid #343442;
    background: transparent;
    color: #9aa0b4;
    cursor: pointer;
  }
  .toggle.on { background: #4f7cff; border-color: #4f7cff; color: #fff; }
  .toggle.hinted:not(.on) { border-color: #f59e0b; color: #f59e0b; }
  .hint {
    font-size: 10px;
    font-weight: 700;
    color: #f59e0b;
    margin-bottom: 6px;
  }

  .panel {
    position: absolute;
    top: 26px;
    right: 0;
    z-index: 30;
    width: 280px;
    padding: 8px 10px 10px;
    border-radius: 8px;
    border: 1px solid #2a2a36;
    background: #16161e;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
  }
  .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
  .title { font-size: 9px; font-weight: 700; letter-spacing: 0.08em; color: #9aa0b4; }
  .copy {
    font-size: 9px;
    padding: 2px 6px;
    border-radius: 4px;
    border: 1px solid #343442;
    background: transparent;
    color: #9aa0b4;
    cursor: pointer;
  }
  .copy:active { background: #4f7cff; color: #fff; }
  .empty { font-size: 10px; color: #6b7088; padding: 8px 0; text-align: center; }

  .readout {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: #9aa0b4;
    font-variant-numeric: tabular-nums;
    margin-bottom: 6px;
  }
  .readout b { color: #e8e8ee; font-weight: 700; }
  .readout .warn b { color: #f59e0b; }
  .readout.det { font-size: 9px; opacity: 0.85; }

  .chart { margin-bottom: 5px; }
  .lbl { font-size: 8px; color: #6b7088; letter-spacing: 0.05em; }
  svg {
    display: block;
    width: 100%;
    height: 38px;
    background: #0e0e14;
    border: 1px solid #21212c;
    border-radius: 3px;
  }
  .band { fill: rgba(74, 222, 128, 0.12); }
  .zero { stroke: #2a2a36; stroke-width: 1; }
  .gap { fill: rgba(248, 113, 113, 0.14); }
  .coast { fill: rgba(245, 158, 11, 0.12); }
  .jump { stroke-width: 1; }
  .jump.m { stroke: rgba(6, 182, 212, 0.7); }
  .jump.d { stroke: rgba(245, 158, 11, 0.7); }

  .trace { fill: none; stroke-width: 1.3; vector-effect: non-scaling-stroke; }
  .trace.err { stroke: #67e8f9; }
  .trace.ratio { stroke: #6b7088; stroke-dasharray: 3 3; }
  .trace.cmd { stroke: #f59e0b; }
  .trace.act { stroke: #4ade80; }
  .trace.integ { stroke: #c084fc; }

  .legend { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 4px; font-size: 8px; }
  .k { color: #6b7088; }
  .k.cmd { color: #f59e0b; }
  .k.act { color: #4ade80; }
  .k.ratio { color: #9aa0b4; }
  .k.jm { color: #06b6d4; }
  .k.jd { color: #f59e0b; }
</style>
