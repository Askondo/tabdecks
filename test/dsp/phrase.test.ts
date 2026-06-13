import { describe, expect, it } from 'vitest';
import { detectPhrase } from '../../src/dsp/phrase';

describe('detectPhrase', () => {
  it('finds the downbeat and a 16-bar phrase', () => {
    const beats = 256; // 64 bars
    const e = new Float32Array(beats);
    for (let i = 0; i < beats; i++) {
      const bar = Math.floor(i / 4);
      const kick = i % 4 === 0 ? 2 : 0.2; // downbeat on beat 0 of each bar
      const phrase = 1 + Math.sin((2 * Math.PI * bar) / 16); // 16-bar energy cycle
      e[i] = kick + phrase;
    }
    const r = detectPhrase(e)!;
    expect(r.downbeatOffset).toBe(0);
    expect(r.phraseBars).toBe(16);
    expect(r.confidence).toBeGreaterThan(0);
  });

  it('detects the downbeat offset when bars start on beat 2', () => {
    const beats = 128;
    const e = new Float32Array(beats);
    for (let i = 0; i < beats; i++) e[i] = i % 4 === 2 ? 3 : 0.3; // strong on offset 2
    expect(detectPhrase(e)!.downbeatOffset).toBe(2);
  });

  it('returns null with too few beats', () => {
    expect(detectPhrase(new Float32Array(8))).toBeNull();
  });

  it('picks 32 bars when the energy cycle is 32 bars', () => {
    const beats = 384; // 96 bars
    const e = new Float32Array(beats);
    for (let i = 0; i < beats; i++) {
      const bar = Math.floor(i / 4);
      e[i] = (i % 4 === 0 ? 1.5 : 0.2) + 1 + Math.sin((2 * Math.PI * bar) / 32);
    }
    expect(detectPhrase(e)!.phraseBars).toBe(32);
  });
});
