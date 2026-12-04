import { describe, expect, it } from 'vitest';
import type { CartItem } from '@/lib/types';
import { buildDisplayLines } from '../snapshot';
import { parseDisplayEvent } from '../protocol';

function item(over: Partial<CartItem>): CartItem {
  return {
    productId: 'p1', name: 'A', sku: 'S', originalPrice: 10, customPrice: null, quantity: 1, unitId: 'u1', unitName: 'ชิ้น',
    conversionFactor: 1, discountType: 'none', discountValue: 0, hasVat: false, ...over,
  } as CartItem;
}

describe('buildDisplayLines', () => {
  const items = [
    item({ productId: 'a', name: 'A' }),
    item({ productId: 'b', name: 'B', quantity: 2, customPrice: 7 }),
    item({ productId: 'c', name: 'C', discountType: 'baht', discountValue: 5, discountPerUnit: true }),
  ];
  const lines = buildDisplayLines(items, (i) => i.quantity * 100, (id) => (id === 'c' ? 'http://x/c.jpg' : null));

  it('is newest first with getter totals and thumbs', () => {
    expect(lines.map((l) => l.name)).toEqual(['C', 'B', 'A']);
    expect(lines[0]).toMatchObject({ lineTotal: 100, thumbUrl: 'http://x/c.jpg', unitPrice: 10 });
    expect(lines[1]).toMatchObject({ lineTotal: 200, unitPrice: 7, qty: 2, unitName: 'ชิ้น', thumbUrl: null });
    expect(new Set(lines.map((l) => l.key)).size).toBe(3);
  });
  it('shows the per-unit discount note only when set', () => {
    expect(lines[0].discountNote).toBe('฿5.00/หน่วย');
    expect(lines[1].discountNote).toBeNull();
  });
});

describe('parseDisplayEvent', () => {
  it('accepts hello and a digit query', () => {
    expect(parseDisplayEvent({ v: 1, type: 'hello' })).toEqual({ v: 1, type: 'hello' });
    expect(parseDisplayEvent({ v: 1, type: 'memberRequest', query: '0812345678' })).toEqual({ v: 1, type: 'memberRequest', query: '0812345678' });
  });
  it('rejects bad input', () => {
    expect(parseDisplayEvent({ v: 1, type: 'memberRequest', query: '08a' })).toBeNull();
    expect(parseDisplayEvent({ v: 1, type: 'memberRequest', query: '1'.repeat(16) })).toBeNull();
    expect(parseDisplayEvent({ v: 1, type: 'memberRequest', query: '' })).toBeNull();
    expect(parseDisplayEvent({ v: 2, type: 'hello' })).toBeNull();
    expect(parseDisplayEvent(null)).toBeNull();
  });
});
