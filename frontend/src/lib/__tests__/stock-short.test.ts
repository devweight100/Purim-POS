import { describe, expect, it } from 'vitest';
import { cartStockShorts, shortsToAnnounce, stockShortText, type StockShort } from '@/lib/pos/stock-short';
import type { CartItem, Product } from '@/lib/types';

const product = (id: string, stock: number, extra: Partial<Product> = {}): Product =>
  ({ id, name: `สินค้า ${id}`, sku: id, categoryId: '', stock, hasVat: false, image: null, units: [], unit: 'ชิ้น', ...extra }) as Product;
const line = (productId: string, quantity: number, conversionFactor = 1): CartItem =>
  ({ productId, quantity, conversionFactor, unitId: `${productId}-${conversionFactor}` }) as CartItem;

describe('cartStockShorts (docs/pos-stock-short.md)', () => {
  const list = new Map<string, Product>([
    ['a', product('a', 1)],
    ['b', product('b', 12)],
    ['part', product('part', 3)],
    ['set', product('set', 1, { isBundle: true, bundleItems: [{ childProductId: 'part', quantity: 2 }] })],
    ['fee', product('fee', 0, { sku: 'SYS-DELIVERY-FEE' })],
    ['svc', { ...product('svc', 0), isService: true } as Product],
  ]);
  const of = (id: string) => list.get(id);

  it('all lines and units of a product count together, in base units', () => {
    expect(cartStockShorts([line('a', 1)], of)).toEqual([]);
    expect(cartStockShorts([line('a', 1), line('a', 1)], of)).toEqual([{ productId: 'a', name: 'สินค้า a', unit: 'ชิ้น', have: 1, need: 2 }]);
    // 1 pack of 12 + 1 piece = 13 of 12
    expect(cartStockShorts([line('b', 1, 12)], of)).toEqual([]);
    expect(cartStockShorts([line('b', 1, 12), line('b', 1)], of).map((s) => s.need)).toEqual([13]);
  });

  it('a set is checked on its parts; services and unknown products never', () => {
    expect(cartStockShorts([line('set', 1)], of)).toEqual([]);
    expect(cartStockShorts([line('set', 2)], of)).toEqual([{ productId: 'part', name: 'สินค้า part', unit: 'ชิ้น', have: 3, need: 4 }]);
    // a set and its part sold apart share the part's stock
    expect(cartStockShorts([line('set', 1), line('part', 2)], of).map((s) => s.productId)).toEqual(['part']);
    expect(cartStockShorts([line('fee', 3), line('svc', 1), line('nope', 9)], of)).toEqual([]);
  });

  it('ยังไม่ได้นับ (docs/stock-uncounted.md): never short, alone or as a set part', () => {
    const l2 = new Map<string, Product>([
      ['u', product('u', 0, { stockUncounted: true })],
      ['set2', product('set2', 0, { isBundle: true, bundleItems: [{ childProductId: 'u', quantity: 5 }] })],
    ]);
    expect(cartStockShorts([line('u', 50), line('set2', 3)], (id) => l2.get(id))).toEqual([]);
  });

  it('the warning text says whether a PIN is needed', () => {
    const s: StockShort = { productId: 'a', name: 'น้ำ', unit: 'ขวด', have: 1, need: 3 };
    expect(stockShortText(s, true)).toBe('"น้ำ" เหลือในสต็อก 1 ขวด แต่ในบิล 3 ขวด · ตอนชำระเงินต้องให้ผู้จัดการใส่ PIN');
    expect(stockShortText({ ...s, have: 0 }, false)).toBe('"น้ำ" ไม่มีสต็อก (0 ขวด) แต่ในบิล 3 ขวด');
  });

  it('announces a product when it goes over, again only when the need grows or after it was back within stock', () => {
    const last = new Map<string, number>();
    const s = (need: number): StockShort => ({ productId: 'a', name: 'a', unit: 'ชิ้น', have: 1, need });
    expect(shortsToAnnounce([s(2)], last)).toHaveLength(1);
    expect(shortsToAnnounce([s(2)], last)).toHaveLength(0); // another product changed: no repeat
    expect(shortsToAnnounce([s(3)], last)).toHaveLength(1);
    expect(shortsToAnnounce([s(2)], last)).toHaveLength(0); // fewer: no warning
    expect(shortsToAnnounce([], last)).toHaveLength(0);
    expect(shortsToAnnounce([s(2)], last)).toHaveLength(1);
  });
});
