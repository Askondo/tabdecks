import { describe, expect, it } from 'vitest';
import { BandStore } from '../../src/audio/transport';

const HOP = 512; // PEAK_BUCKET

describe('BandStore', () => {
  it('averages band levels over an absolute sample range (bucket addressing)', () => {
    const s = new BandStore(HOP * 100);
    s.set(0, Float32Array.from([0.1, 0.3]), Float32Array.from([0.2, 0.4]), Float32Array.from([0.5, 0.7]));
    const b = s.between(0, HOP * 2 - 1); // buckets 0 and 1
    expect(b.low).toBeCloseTo(0.2, 6);
    expect(b.mid).toBeCloseTo(0.3, 6);
    expect(b.high).toBeCloseTo(0.6, 6);
  });

  it('returns zeros outside retained history', () => {
    const s = new BandStore(HOP * 100);
    s.set(0, Float32Array.from([0.5]), Float32Array.from([0.5]), Float32Array.from([0.5]));
    expect(s.between(HOP * 50, HOP * 60)).toEqual({ low: 0, mid: 0, high: 0 });
  });

  it('ignores a negative firstBucket (an empty onset flush)', () => {
    const s = new BandStore(HOP * 100);
    s.set(-1, new Float32Array(0), new Float32Array(0), new Float32Array(0));
    expect(s.between(0, HOP)).toEqual({ low: 0, mid: 0, high: 0 });
  });
});
