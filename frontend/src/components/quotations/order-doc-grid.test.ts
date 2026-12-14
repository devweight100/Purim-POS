import { describe, expect, it } from 'vitest';
import {
  blankDocRow, chooseDocProduct, docProductBlock, docRowError, docRowTotal, docRowsFromLines, docUnits, duplicateOf,
  exactDocUnit, repriceDocRows, stepDocCell, toDocApiItems, withBlankDocRow, type DocProduct,
} from './order-doc-grid';

const P: DocProduct = {
  id: 'p1', name: 'ปูน', sku: 'CEM', unit: 'ถุง', basePrice: 150, priceLevel1: 150, priceLevel2: 140, priceLevel3: null,
  barcodes: [{ barcode: '885001' }],
  packagingUnits: [{ id: 'pk', name: 'พาเลท', qtyPerPrev: 10, barcode: '885010', priceLevel1: 1400, priceLevel2: 1300 }],
};

describe('order document grid', () => {
  it('units and prices follow the customer level', () => {
    expect(docUnits(P, 1).map((u) => [u.id, u.name, u.factor, u.price])).toEqual([[null, 'ถุง', 1, 150], ['pk', 'พาเลท', 10, 1400]]);
    expect(docUnits(P, 2).map((u) => u.price)).toEqual([140, 1300]);
  });

  it('exact codes: SKU / barcode = base unit, pack barcode = the pack', () => {
    expect(exactDocUnit(P, 'cem', 1)?.id).toBeNull();
    expect(exactDocUnit(P, '885001', 1)?.id).toBeNull();
    expect(exactDocUnit(P, '885010', 1)?.id).toBe('pk');
    expect(exactDocUnit(P, 'CE', 1)).toBeNull();
  });

  it('blocked products', () => {
    expect(docProductBlock({ ...P, isService: true })).toMatch(/บริการ/);
    expect(docProductBlock({ ...P, isActive: false })).toMatch(/ปิดขาย/);
    expect(docProductBlock({ id: 'x', name: 'x', sku: 'x', basePrice: 0, priceLevel1: 0 })).toMatch(/ตั้งราคา/);
    expect(docProductBlock(P)).toBeNull();
  });

  it('a picked row: qty 1, level price, discount and total', () => {
    const r = chooseDocProduct(blankDocRow(), P, docUnits(P, 2)[0]);
    expect([r.qty, r.price, r.unitId]).toEqual(['1', '140', null]);
    expect(docRowTotal({ ...r, qty: '3', discount: '5' })).toBe(405);
    expect(docRowTotal({ ...r, qty: '2', discount: '10%' })).toBe(252);
    expect(docRowError({ ...r, discount: '141' })?.col).toBe('discount');
    expect(docRowError({ ...r, discount: '101%' })?.col).toBe('discount');
    expect(docRowError({ ...r, discount: 'x' })?.col).toBe('discount');
    expect(docRowError({ ...r, qty: '1.5' })?.col).toBe('qty');
    expect(docRowError({ ...r, discount: '5%' })).toBeNull();
  });

  it('Enter order: code -> name (no product) -> qty -> unit -> price -> discount -> next code', () => {
    const a = chooseDocProduct(blankDocRow(), P, docUnits(P, 1)[0]);
    const rows = withBlankDocRow([a]);
    expect(rows).toHaveLength(2);
    const seq: string[] = [];
    let at: { row: number; col: 'code' | 'name' | 'qty' | 'unit' | 'price' | 'discount' } | null = { row: 0, col: 'code' };
    while (at && seq.length < 7) { seq.push(`${at.row}:${at.col}`); at = stepDocCell(rows, at, 1); }
    expect(seq).toEqual(['0:code', '0:qty', '0:unit', '0:price', '0:discount', '1:code', '1:name']);
    expect(stepDocCell(rows, { row: 1, col: 'code' }, -1)).toEqual({ row: 0, col: 'discount' });
  });

  it('stored lines, level change, API items, duplicates', () => {
    const rows = docRowsFromLines([
      { productId: 'p1', sku: 'CEM', name: 'ปูน', unitId: null, unitName: 'ถุง', factor: 1, quantity: 2, unitPrice: 150, discountType: 'percent', discountValue: 5 },
    ]);
    expect(rows[0].discount).toBe('5%');
    expect(toDocApiItems(rows)).toEqual([{ productId: 'p1', unitId: null, quantity: 2, unitPrice: 150, discountType: 'percent', discountValue: 5 }]);
    // a typed / stored price stays on a level change; a picked one follows it
    const picked = chooseDocProduct(blankDocRow(), P, docUnits(P, 1)[0]);
    expect(repriceDocRows([{ ...rows[0], product: P }, picked], 2).map((r) => r.price)).toEqual(['150', '140']);
    expect(duplicateOf([rows[0], picked], 1)).toBe(0);
    expect(duplicateOf([rows[0], { ...picked, unitId: 'pk' }], 1)).toBe(-1);
  });
});
