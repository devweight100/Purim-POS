/**
 * Defective stock adjustment rule (docs/claim-stock-supplier-and-adjust.md). Runs under backend jest and frontend vitest.
 */
import { claimStockAdjust, CLAIM_STOCK_REASONS } from '../src/claim-stock';

describe('claim stock adjustment', () => {
  it('ADD / SUB change by the quantity, SET by the difference to the count', () => {
    expect(claimStockAdjust('ADD', 2, 3)).toEqual({ delta: 3, after: 5 });
    expect(claimStockAdjust('SUB', 5, 2)).toEqual({ delta: -2, after: 3 });
    expect(claimStockAdjust('SET', 4, 1)).toEqual({ delta: -3, after: 1 });
    expect(claimStockAdjust('SET', 1, 4)).toEqual({ delta: 3, after: 4 });
    expect(claimStockAdjust('SET', 3, 3)).toEqual({ delta: 0, after: 3 });
    expect(claimStockAdjust('SET', 3, 0)).toEqual({ delta: -3, after: 0 });
  });
  it('never below 0 for the product + supplier; 0 is allowed', () => {
    expect(claimStockAdjust('SUB', 2, 2)).toEqual({ delta: -2, after: 0 });
    const r = claimStockAdjust('SUB', 2, 3, 'กล่อง');
    expect(r.error).toBe('สต๊อกของเสียไม่พอให้ปรับลด (คงเหลือ 2 กล่อง ต้องการลด 3)');
  });
  it('quantities: 2 decimals without float residue; ADD / SUB need more than 0; no negatives', () => {
    expect(claimStockAdjust('ADD', 0.1, 0.2)).toEqual({ delta: 0.2, after: 0.3 });
    expect(claimStockAdjust('ADD', 1, 0).error).toBe('จำนวนปรับเพิ่มต้องมากกว่า 0');
    expect(claimStockAdjust('SUB', 1, 0).error).toBe('จำนวนปรับลดต้องมากกว่า 0');
    expect(claimStockAdjust('SET', 1, -1).error).toBeTruthy();
    expect(claimStockAdjust('ADD', 1, Number.NaN).error).toBeTruthy();
  });
  it('every kind has preset reasons', () => {
    for (const k of ['ADD', 'SUB', 'SET'] as const) expect(CLAIM_STOCK_REASONS[k].length).toBeGreaterThan(1);
  });
});
