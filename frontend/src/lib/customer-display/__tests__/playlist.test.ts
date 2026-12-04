import { describe, expect, it } from 'vitest';
import type { DisplayAd } from '../protocol';
import type { DisplayMediaItem } from '../media-service';
import { buildAds, nextAdIndex } from '../playlist';

const ad = (id: string): DisplayAd => ({ id, kind: 'IMAGE', url: `/${id}`, durationSec: 8 });
const items = [ad('a'), ad('b'), ad('c')];

describe('nextAdIndex', () => {
  it('advances and wraps', () => {
    expect(nextAdIndex(items, 0, new Set())).toBe(1);
    expect(nextAdIndex(items, 2, new Set())).toBe(0);
    expect(nextAdIndex(items, -1, new Set())).toBe(0);
  });
  it('skips failed ads', () => {
    expect(nextAdIndex(items, 0, new Set(['b']))).toBe(2);
    expect(nextAdIndex(items, 1, new Set(['c']))).toBe(0);
  });
  it('a single playable ad is its own successor', () => {
    expect(nextAdIndex([ad('a')], 0, new Set())).toBe(0);
    expect(nextAdIndex(items, 1, new Set(['a', 'c']))).toBe(1);
  });
  it('null when empty or all failed', () => {
    expect(nextAdIndex([], 0, new Set())).toBeNull();
    expect(nextAdIndex(items, 0, new Set(['a', 'b', 'c']))).toBeNull();
  });
});

describe('buildAds', () => {
  const m = (id: string, sortOrder: number, isActive: boolean, kind: DisplayMediaItem['kind'] = 'IMAGE'): DisplayMediaItem =>
    ({ id, kind, url: `/${id}`, durationSec: 5, isActive, sortOrder, originalName: id, sizeBytes: 1 });
  it('keeps active items in sortOrder and normalizes kind', () => {
    const ads = buildAds([m('c', 3, true), m('x', 2, false), m('b', 1, true, 'video')], 45, false);
    expect(ads).toEqual({
      items: [{ id: 'b', kind: 'VIDEO', url: '/b', durationSec: 5 }, { id: 'c', kind: 'IMAGE', url: '/c', durationSec: 5 }],
      idleSec: 45,
      duringSale: false,
    });
  });
});
