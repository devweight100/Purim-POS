import { describe, expect, it } from 'vitest';
import { DEFAULT_HOME_SECTIONS, homeCategoryRows, normalizeHomeSections } from '@shared/shop-home';

/** Owner 2026-12-23: the owner picks which categories (and สินค้าใหม่) the shop home shows. */
describe('shop home sections', () => {
  it('nothing saved = the old home page (first 3 categories, newest grid at the bottom)', () => {
    expect(normalizeHomeSections(null)).toEqual(DEFAULT_HOME_SECTIONS);
    expect(normalizeHomeSections({ newest: 'sideways', categories: 'x' })).toEqual({ categories: 'auto', newest: 'bottom' });
  });
  it('a chosen list is trimmed, de-duplicated and capped at 8; [] = no category rows', () => {
    const ids = [' a ', 'a', '', 7, 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
    expect(normalizeHomeSections({ categories: ids, newest: 'top' })).toEqual({ categories: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], newest: 'top' });
    expect(normalizeHomeSections({ categories: [], newest: 'off' })).toEqual({ categories: [], newest: 'off' });
  });
  it('rows: auto = first 3 with products; chosen = owner order, empty or removed categories skipped', () => {
    const cats = [{ id: 'a', count: 2 }, { id: 'b', count: 0 }, { id: 'c', count: 5 }, { id: 'd', count: 1 }, { id: 'e', count: 4 }];
    expect(homeCategoryRows(DEFAULT_HOME_SECTIONS, cats).map((c) => c.id)).toEqual(['a', 'c', 'd']);
    expect(homeCategoryRows({ categories: ['e', 'b', 'gone', 'a'], newest: 'bottom' }, cats).map((c) => c.id)).toEqual(['e', 'a']);
  });
});
