import { describe, expect, it } from 'vitest';
import { claimStockUnitOptions, nextField } from '../claim-stock-service';
import { claimStockAdjust } from '@shared/claim-stock';

describe('claim stock adjust dialog helpers', () => {
  it('unit options: base unit first, packaging units with cumulative factors (same as the server)', () => {
    expect(claimStockUnitOptions({ unit: 'ขวด', packagingUnits: [{ name: 'แพ็ค', qtyPerPrev: 6 }, { name: 'ลัง', qtyPerPrev: '4' }] })).toEqual([
      { factor: 1, unitName: 'ขวด' },
      { factor: 6, unitName: 'แพ็ค' },
      { factor: 24, unitName: 'ลัง' },
    ]);
    expect(claimStockUnitOptions(null)).toEqual([{ factor: 1, unitName: 'ชิ้น' }]);
    // a broken packaging row stops the chain instead of inventing a factor
    expect(claimStockUnitOptions({ unit: 'ชิ้น', packagingUnits: [{ name: 'กล่อง', qtyPerPrev: 0 }] })).toEqual([{ factor: 1, unitName: 'ชิ้น' }]);
  });

  it('Enter order: next field, null after the last one (= confirm)', () => {
    const f = ['kind', 'qty', 'reason'];
    expect(nextField(f, null)).toBe('kind');
    expect(nextField(f, 'kind')).toBe('qty');
    expect(nextField(f, 'reason')).toBeNull();
    expect(nextField(f, 'other')).toBe('kind');
  });

  it('preview uses the shared rule: never below zero', () => {
    expect(claimStockAdjust('SUB', 3, 5, 'ชิ้น').error).toContain('สต๊อกของเสียไม่พอ');
    expect(claimStockAdjust('SET', 3, 1)).toEqual({ delta: -2, after: 1 });
    expect(claimStockAdjust('ADD', 0.5, 0.25)).toEqual({ delta: 0.25, after: 0.75 });
  });
});
