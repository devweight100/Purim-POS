import { describe, expect, it } from 'vitest';
import type { CartItem } from '@/lib/types';
import { buildSnapshot, type SnapshotInput } from '../build-snapshot';

const item = { productId: 'p1', name: 'A', sku: 'S', originalPrice: 10, customPrice: null, quantity: 2, unitId: 'u1', unitName: 'ชิ้น', conversionFactor: 1, discountType: 'none', discountValue: 0, hasVat: false } as CartItem;
const ads = { items: [], idleSec: 30, duringSale: true };
const cashPayment = { method: 'CASH', total: 20, received: 50, change: 30 } as const;

function input(over: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    items: [item], getLineTotal: (i) => i.quantity * 10, thumbOf: () => null,
    totals: { total: 18, discount: 2, itemCount: 2 },
    member: null, paymentPhase: 'none', payment: null, ads, storeName: 'ร้าน', emptySinceMs: null, nowMs: 1000, ...over,
  };
}

describe('buildSnapshot', () => {
  it('passes totals and lines through', () => {
    const s = buildSnapshot(input());
    expect(s).toMatchObject({ v: 1, mode: 'cart', storeName: 'ร้าน', total: 18, discount: 2, itemCount: 2, member: null, ads });
    expect(s.lines[0]).toMatchObject({ name: 'A', lineTotal: 20 });
  });
  it('empty cart stays cart until idleSec elapsed', () => {
    const empty = { items: [], totals: { total: 0, discount: 0, itemCount: 0 }, emptySinceMs: 0 };
    expect(buildSnapshot(input({ ...empty, nowMs: 29_000 })).mode).toBe('cart');
    expect(buildSnapshot(input({ ...empty, nowMs: 30_000 })).mode).toBe('idle');
  });
  it('empty cart with unknown empty time is cart', () => {
    expect(buildSnapshot(input({ items: [], emptySinceMs: null })).mode).toBe('cart');
  });
  it('done is thanks, paying with a payment is payment', () => {
    expect(buildSnapshot(input({ paymentPhase: 'done', payment: cashPayment })).mode).toBe('thanks');
    const s = buildSnapshot(input({ paymentPhase: 'paying', payment: cashPayment }));
    expect(s.mode).toBe('payment');
    expect(s.payment).toEqual(cashPayment);
  });
  it('paying without a payment (card/credit) shows the cart', () => {
    expect(buildSnapshot(input({ paymentPhase: 'paying', payment: null })).mode).toBe('cart');
  });
});
