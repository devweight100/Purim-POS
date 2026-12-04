import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CartItem } from '@/lib/types';
import { useCartStore } from '@/lib/store/cart-store';
import * as customerService from '@/lib/customer-service';
import { usePaymentDisplay } from '../payment-display-store';
import { startCustomerDisplay, useDisplayMemberStore } from '../use-customer-display';

const bridge = vi.hoisted(() => ({ current: undefined as undefined | { available: () => boolean; publish: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn>; onEvent: (cb: (e: unknown) => void) => () => void }, cb: null as null | ((e: unknown) => void) }));
vi.mock('@/lib/electron-api', () => ({ getCustomerDisplay: () => bridge.current }));

const item = { productId: 'p1', name: 'A', sku: 'S', originalPrice: 10, customPrice: null, quantity: 1, unitId: 'u1', unitName: 'ชิ้น', conversionFactor: 1, discountType: 'none', discountValue: 0, hasVat: false } as CartItem;

function makeBridge() {
  bridge.cb = null;
  bridge.current = { available: () => true, publish: vi.fn(), send: vi.fn(), onEvent: (cb) => { bridge.cb = cb; return () => { bridge.cb = null; }; } };
  return bridge.current;
}

describe('startCustomerDisplay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCartStore.getState().clearCart();
    usePaymentDisplay.getState().clear();
    useDisplayMemberStore.getState().setMember(null);
  });
  afterEach(() => { vi.useRealTimers(); bridge.current = undefined; });

  it('coalesces 10 cart changes within 50 ms into one publish', () => {
    const b = makeBridge();
    const stop = startCustomerDisplay();
    vi.advanceTimersByTime(100);
    b.publish.mockClear();
    for (let i = 0; i < 10; i++) { useCartStore.setState({ items: [{ ...item, quantity: i + 1 }] }); vi.advanceTimersByTime(4); }
    expect(b.publish).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(b.publish).toHaveBeenCalledTimes(1);
    expect(b.publish.mock.calls[0][0]).toMatchObject({ v: 1, mode: 'cart', itemCount: 10 });
    stop();
  });

  it('answers hello with an immediate publish', () => {
    const b = makeBridge();
    const stop = startCustomerDisplay();
    vi.advanceTimersByTime(100);
    b.publish.mockClear();
    bridge.cb?.({ v: 1, type: 'hello' });
    expect(b.publish).toHaveBeenCalledTimes(1);
    stop();
  });

  it('stores valid events as lastEvent and ignores malformed ones', () => {
    makeBridge();
    const stop = startCustomerDisplay();
    bridge.cb?.({ v: 1, type: 'memberRequest', query: '081' });
    expect(useDisplayMemberStore.getState().lastEvent).toEqual({ v: 1, type: 'memberRequest', query: '081' });
    bridge.cb?.({ v: 1, type: 'memberRequest', query: 'abc' });
    expect(useDisplayMemberStore.getState().lastEvent).toEqual({ v: 1, type: 'memberRequest', query: '081' });
    stop();
  });

  it('publishes the cashier-picked member with masked name and points', () => {
    const b = makeBridge();
    vi.spyOn(customerService, 'loadCustomers').mockReturnValue([{ id: 'c1', name: 'สมชาย ใจดี', phone: '0812345678', type: 'INDIVIDUAL', points: 42 } as never]);
    const stop = startCustomerDisplay();
    useCartStore.setState({ customerId: 'c1', items: [item] });
    vi.advanceTimersByTime(100);
    expect(b.publish.mock.calls.at(-1)?.[0].member).toEqual({ maskedName: 'สมชาย ใ***', points: 42 });
    useDisplayMemberStore.getState().setMember({ pending: true });
    vi.advanceTimersByTime(100);
    expect(b.publish.mock.calls.at(-1)?.[0].member).toEqual({ pending: true });
    stop();
  });

  it('resets the member store when the customer is cleared', () => {
    makeBridge();
    const stop = startCustomerDisplay();
    useCartStore.setState({ customerId: 'c1' });
    useDisplayMemberStore.getState().setMember({ maskedName: 'x', points: 1 });
    useCartStore.setState({ customerId: null });
    expect(useDisplayMemberStore.getState().member).toBeNull();
    stop();
  });

  it('is a no-op without a bridge', () => {
    bridge.current = undefined;
    const stop = startCustomerDisplay();
    useCartStore.setState({ items: [item] });
    vi.advanceTimersByTime(200);
    expect(vi.getTimerCount()).toBe(0);
    stop();
  });

  it('never throws when publish throws', () => {
    const b = makeBridge();
    b.publish.mockImplementation(() => { throw new Error('boom'); });
    const stop = startCustomerDisplay();
    expect(() => vi.advanceTimersByTime(100)).not.toThrow();
    stop();
  });

  it('stop unsubscribes and cancels timers', () => {
    const b = makeBridge();
    const stop = startCustomerDisplay();
    stop();
    expect(bridge.cb).toBeNull();
    useCartStore.setState({ items: [item] });
    vi.advanceTimersByTime(200);
    expect(b.publish).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
