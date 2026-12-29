import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/api', () => ({ apiFetch: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { holdBodyFromCart, sameAsOrder } from './online-order-hold';
import type { CartItem, Product } from '@/lib/types';

const line = (p: Partial<CartItem>): CartItem => ({
  productId: 'p1', name: 'ปูน', sku: 'P1', originalPrice: 180, customPrice: null, quantity: 2, unitId: 'u-p1-base', unitName: 'ถุง',
  conversionFactor: 1, discountType: 'none', discountValue: 0, discountPerUnit: true, hasVat: true, ...p,
});
const product = {
  id: 'p1', name: 'ปูน', sku: 'P1', units: [
    { id: 'u-p1-base', unitName: 'ถุง', factor: 1, price: 200 },
    { id: 'unit-pack', unitName: 'แพค', factor: 10, price: 1900 },
  ],
} as unknown as Product;

describe('holding an online order writes the cart back to it (docs/pos-hold-online-order.md)', () => {
  it('goods lines at the cart prices, packs matched to the order unit, ค่าส่ง from its line, notes kept', () => {
    const body = holdBodyFromCart([
      line({}),
      line({ unitId: 'pkg-p1-แพค', unitName: 'แพค', conversionFactor: 10, originalPrice: 1700, customPrice: 1650, quantity: 1, discountType: 'baht', discountValue: 10 }),
      line({ productId: 'fee', sku: 'SYS-DELIVERY-FEE', name: 'ค่าส่ง', originalPrice: 50, unitId: 'u-fee-base', quantity: 1 }),
    ], [product], [{ productId: 'p1', unitId: null, quantity: 1, unitPrice: 180, note: 'ตัด 2 ม.' }]);
    expect(body).toEqual({
      deliveryFee: 50,
      items: [
        { productId: 'p1', unitId: null, quantity: 2, unitPrice: 180, discountType: null, discountValue: null, note: 'ตัด 2 ม.' },
        { productId: 'p1', unitId: 'unit-pack', quantity: 1, unitPrice: 1650, discountType: 'baht', discountValue: 10 },
      ],
    });
  });

  it('unchanged cart = nothing to write (a picked order stays picked)', () => {
    const current = [{ productId: 'p1', unitId: null, quantity: 2, unitPrice: 180, discountType: null, discountValue: null, note: 'x' }];
    const body = holdBodyFromCart([line({})], [product], current);
    expect(sameAsOrder(body, current, 0)).toBe(true);
    expect(sameAsOrder(holdBodyFromCart([line({ quantity: 3 })], [product], current), current, 0)).toBe(false);
    expect(sameAsOrder(body, current, 40)).toBe(false);
  });
});
