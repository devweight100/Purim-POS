import { beforeEach, describe, expect, it } from 'vitest';
import { lineKey, useShopCart } from '@/lib/shop/shop-store';
import type { ShopProduct, ShopUnit } from '@/lib/shop/shop-api';

/** Owner 2026-12-22: the LINE shop takes a note per item (docs/online-shop-line-note.md). */
const product = { id: 'p', name: 'ท่อ', imageUrl: null, variantOptions: [] } as unknown as ShopProduct;
const unit = { id: null, name: 'เส้น', price: 50, factor: 1 } as unknown as ShopUnit;

beforeEach(() => useShopCart.setState({ lines: [] }));

describe('shop cart line note', () => {
  it('kept when added, cleaned, merged once when the same item is added again', () => {
    const cart = useShopCart.getState();
    cart.add(product, unit, 1, [], '  ตัด\n2 ม. ');
    expect(useShopCart.getState().lines[0].note).toBe('ตัด 2 ม.');
    useShopCart.getState().add(product, unit, 1, [], 'ตัด 2 ม.');
    useShopCart.getState().add(product, unit, 1, [], 'ห่อแยก');
    expect(useShopCart.getState().lines[0]).toMatchObject({ quantity: 3, note: 'ตัด 2 ม. / ห่อแยก' });
  });
  it('no note = no key; the cart edits it, cleared when emptied, cut at 120 characters', () => {
    useShopCart.getState().add(product, unit, 1);
    const key = lineKey(useShopCart.getState().lines[0]);
    expect('note' in useShopCart.getState().lines[0]).toBe(false);
    useShopCart.getState().setNote(key, 'สีเข้ม ');
    expect(useShopCart.getState().lines[0].note).toBe('สีเข้ม ');
    useShopCart.getState().setNote(key, '   ');
    expect('note' in useShopCart.getState().lines[0]).toBe(false);
    useShopCart.getState().setNote(key, 'ก'.repeat(200));
    expect(useShopCart.getState().lines[0].note).toHaveLength(120);
    // quantity changes keep it
    useShopCart.getState().setQty(key, 4);
    expect(useShopCart.getState().lines[0]).toMatchObject({ quantity: 4, note: 'ก'.repeat(120) });
  });
});
