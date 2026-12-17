import { describe, expect, it } from 'vitest';
import { changedCartLine } from './pos-camera-scan';
import type { CartItem } from '@/lib/types';

const line = (productId: string, quantity: number, unitId = 'u1') => ({ productId, unitId, quantity, name: productId, unitName: 'ชิ้น' }) as CartItem;

describe('changedCartLine', () => {
  it('a new line', () => {
    expect(changedCartLine([line('a', 1)], [line('a', 1), line('b', 1)])?.productId).toBe('b');
  });
  it('a line whose quantity went up', () => {
    expect(changedCartLine([line('a', 1), line('b', 1)], [line('a', 2), line('b', 1)])?.productId).toBe('a');
  });
  it('another unit of the same product is another line', () => {
    expect(changedCartLine([line('a', 1)], [line('a', 1), line('a', 1, 'pack')])?.unitId).toBe('pack');
  });
  it('nothing changed', () => {
    expect(changedCartLine([line('a', 1)], [line('a', 1)])).toBeUndefined();
  });
});
