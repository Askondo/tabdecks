// Pure phrase / downbeat detection from per-beat low-band energy — no Web Audio
// types. Input is the recorded track's low-band energy sampled once per beat
// (from the grid + BandStore). Picks the bar's downbeat and the phrase length.

export interface PhraseResult {
  /** Beat offset within the bar (0..3) carrying the downbeat ("the 1"). */
  downbeatOffset: number;
  /** Phrase length in bars (one of PHRASE_CANDIDATES), best-scoring. */
  phraseBars: number;
  /** 0..1 — how strongly that phrase period stands out. */
  confidence: number;
}

export const PHRASE_CANDIDATES = [8, 16, 32] as const;

/**
 * @param beatEnergy low-band energy per beat (recent beats, oldest→newest).
 *   Needs ≥ ~32 beats; more (≥128 = 32 bars) gives a confident phrase length.
 */
export function detectPhrase(beatEnergy: ArrayLike<number>): PhraseResult | null {
  const n = beatEnergy.length;
  if (n < 16) return null;

  // Downbeat: the beat-of-bar (0..3) with the highest mean energy (kick on 1).
  const sums = [0, 0, 0, 0];
  const counts = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const o = i % 4;
    sums[o]! += beatEnergy[i]!;
    counts[o]!++;
  }
  let downbeatOffset = 0;
  let bestBeat = -Infinity;
  for (let o = 0; o < 4; o++) {
    const mean = sums[o]! / Math.max(1, counts[o]!);
    if (mean > bestBeat) {
      bestBeat = mean;
      downbeatOffset = o;
    }
  }

  // Per-bar energy (4 beats from the downbeat).
  const bars: number[] = [];
  for (let b = downbeatOffset; b + 4 <= n; b += 4) {
    let e = 0;
    for (let k = 0; k < 4; k++) e += beatEnergy[b + k]!;
    bars.push(e);
  }
  const m = bars.length;
  if (m < 16) return { downbeatOffset, phraseBars: 8, confidence: 0 };

  // Autocorrelation of mean-removed bar energy at the candidate phrase lengths.
  let mean = 0;
  for (const e of bars) mean += e;
  mean /= m;
  const x = bars.map((e) => e - mean);
  let energy = 0;
  for (const v of x) energy += v * v;
  if (energy < 1e-9) return { downbeatOffset, phraseBars: 16, confidence: 0 };

  let phraseBars = 16;
  let bestScore = -Infinity;
  let scoreSum = 0;
  let count = 0;
  for (const L of PHRASE_CANDIDATES) {
    if (L >= m) continue;
    let sum = 0;
    for (let i = L; i < m; i++) sum += x[i]! * x[i - L]!;
    const score = sum / energy;
    scoreSum += score;
    count++;
    if (score > bestScore) {
      bestScore = score;
      phraseBars = L;
    }
  }
  const meanScore = scoreSum / Math.max(1, count);
  const confidence =
    Math.min(1, Math.max(0, bestScore) * 2) * Math.min(1, Math.max(0, bestScore - meanScore) * 4);
  return { downbeatOffset, phraseBars, confidence };
}
