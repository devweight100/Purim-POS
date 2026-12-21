/** Colour / pattern options and line picks (docs/product-variant-options.md). Runs under backend jest and frontend vitest. */
import {
  normalizeVariantOptions,
  normalizeVariantPicks,
  storedVariantPicks,
  variantMixedQty,
  variantPickedQty,
  variantPicksNote,
} from '../src/variant-picks';

describe('variant options', () => {
  it('cleans the option list', () => {
    expect(normalizeVariantOptions([' แดง ', 'น้ำเงิน', 'แดง', '', 'ลาย  ดอก', 'RED', 'red'])).toEqual(['แดง', 'น้ำเงิน', 'ลาย ดอก', 'RED']);
    expect(normalizeVariantOptions('แดง, เขียว\nเหลือง')).toEqual(['แดง', 'เขียว', 'เหลือง']);
    expect(normalizeVariantOptions(null)).toEqual([]);
    expect(normalizeVariantOptions([1, {}, 'ฟ้า'])).toEqual(['ฟ้า']);
    expect(normalizeVariantOptions(Array.from({ length: 60 }, (_, i) => `สี ${i}`))).toHaveLength(40);
    expect(normalizeVariantOptions(['x'.repeat(80)])[0]).toHaveLength(40);
  });

  it('keeps only valid picks, never more than the line', () => {
    const opts = ['แดง', 'น้ำเงิน', 'เขียว'];
    expect(normalizeVariantPicks([{ name: 'น้ำเงิน', qty: 1 }, { name: 'แดง', qty: 2 }], opts, 5)).toEqual([
      { name: 'แดง', qty: 2 },
      { name: 'น้ำเงิน', qty: 1 },
    ]);
    // unknown option, zero, negative, fractions
    expect(normalizeVariantPicks([{ name: 'ม่วง', qty: 1 }, { name: 'แดง', qty: 0 }, { name: 'เขียว', qty: -2 }, { name: 'น้ำเงิน', qty: 1.7 }], opts, 5)).toEqual([
      { name: 'น้ำเงิน', qty: 1 },
    ]);
    // over the line: cut from the last options
    expect(normalizeVariantPicks([{ name: 'แดง', qty: 3 }, { name: 'เขียว', qty: 3 }], opts, 4)).toEqual([
      { name: 'แดง', qty: 3 },
      { name: 'เขียว', qty: 1 },
    ]);
    // repeated name adds up; case ignored
    expect(normalizeVariantPicks([{ name: 'แดง', qty: 1 }, { name: 'แดง', qty: 1 }], opts, 5)).toEqual([{ name: 'แดง', qty: 2 }]);
    expect(normalizeVariantPicks([{ name: 'red', qty: 1 }], ['RED'], 1)).toEqual([{ name: 'RED', qty: 1 }]);
    expect(normalizeVariantPicks([{ name: 'แดง', qty: 1 }], [], 5)).toEqual([]);
    expect(normalizeVariantPicks('x', opts, 5)).toEqual([]);
  });

  it('note under the line', () => {
    expect(variantPicksNote([{ name: 'แดง', qty: 2 }, { name: 'น้ำเงิน', qty: 1 }], 6)).toBe('แดง 2 · น้ำเงิน 1 · คละ 3');
    expect(variantPicksNote([{ name: 'แดง', qty: 2 }], 2)).toBe('แดง 2');
    expect(variantPicksNote([], 3)).toBe('คละสี/ลาย');
    expect(variantPicksNote(undefined, 3, false)).toBe('');
    expect(variantPickedQty([{ name: 'a', qty: 2 }, { name: 'b', qty: 3 }])).toBe(5);
    expect(variantMixedQty([{ name: 'a', qty: 2 }], 1)).toBe(0);
    expect(storedVariantPicks([{ name: 'a', qty: '2' }, { name: 'b', qty: 0 }, null])).toEqual([{ name: 'a', qty: 2 }]);
  });
});
