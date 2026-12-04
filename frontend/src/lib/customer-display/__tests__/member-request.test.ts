import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CartItem } from '@/lib/types';
import * as customerService from '@/lib/customer-service';
import { useCartStore } from '@/lib/store/cart-store';
import { usePaymentDisplay } from '../payment-display-store';
import { useDisplayMemberStore } from '../use-customer-display';
import { markPaymentOpen } from '@/lib/pos/scan-burst';
import {
  acceptMemberRequest,
  dropMemberRequest,
  handleMemberRequest,
  panelOwnsKeys,
  rejectMemberRequest,
  resolveMemberRequest,
  startMemberRequests,
  useMemberRequest,
} from '../member-request';

const somchai = { id: 'c1', code: 'CUST-0001', name: 'สมชาย ใจดี', phone: '081-234-5678', type: 'INDIVIDUAL', priceLevel: 2, points: 1250 };
const twinA = { id: 'c2', code: '7001', name: 'A', phone: '0899999999', type: 'INDIVIDUAL', priceLevel: 1, points: 0 };
const twinB = { id: 'c3', code: '7002', name: 'B', phone: '089-999-9999', type: 'INDIVIDUAL', priceLevel: 1, points: 0 };
const list = [somchai, twinA, twinB];

describe('resolveMemberRequest', () => {
  it('matches one member by phone digits', () => {
    expect(resolveMemberRequest(list, '0812345678')).toEqual({ kind: 'match', customer: somchai });
  });
  it('matches one member by member code', () => {
    expect(resolveMemberRequest(list, '7001')).toEqual({ kind: 'match', customer: twinA });
  });
  it('two members with the same phone: not found (the cashier picks by hand)', () => {
    expect(resolveMemberRequest(list, '0899999999')).toEqual({ kind: 'notFound' });
  });
  it('unknown number / too short for a phone: not found', () => {
    expect(resolveMemberRequest(list, '0811111111')).toEqual({ kind: 'notFound' });
    expect(resolveMemberRequest(list, '0812')).toEqual({ kind: 'notFound' });
  });
});

describe('panelOwnsKeys', () => {
  const base = { scanBoxValue: '', dropdownOpen: false, dialogOpen: false, pending: true };
  it('true only when pending, scan box empty, no dropdown and no dialog', () => {
    expect(panelOwnsKeys(base)).toBe(true);
    expect(panelOwnsKeys({ ...base, scanBoxValue: '   ' })).toBe(true);
  });
  it.each([
    ['no request', { pending: false }],
    ['text in the scan box', { scanBoxValue: '8851' }],
    ['dropdown open', { dropdownOpen: true }],
    ['dialog open', { dialogOpen: true }],
    ['everything against it', { pending: false, scanBoxValue: 'x', dropdownOpen: true, dialogOpen: true }],
  ])('false: %s', (_name, over) => {
    expect(panelOwnsKeys({ ...base, ...over })).toBe(false);
  });
});

const item = { productId: 'p1', name: 'A', sku: 'S', originalPrice: 10, customPrice: null, quantity: 1, unitId: 'u1', unitName: 'ชิ้น', conversionFactor: 1, discountType: 'none', discountValue: 0, hasVat: false } as CartItem;

describe('member request flow', () => {
  let stop: () => void = () => {};
  beforeEach(() => {
    vi.spyOn(customerService, 'fetchCustomers').mockResolvedValue(list as never);
    useCartStore.getState().clearCart();
    usePaymentDisplay.getState().clear();
    useDisplayMemberStore.setState({ member: null, lastEvent: null });
    useMemberRequest.setState({ customer: null });
    stop = startMemberRequests();
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
  });

  const request = async (query: string) => {
    useDisplayMemberStore.getState().setLastEvent({ v: 1, type: 'memberRequest', query });
    await vi.waitFor(() => expect(customerService.fetchCustomers).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
  };

  it('a match waits for the cashier; the display shows pending', async () => {
    await request('0812345678');
    expect(useMemberRequest.getState().customer?.id).toBe('c1');
    expect(useDisplayMemberStore.getState().member).toEqual({ pending: true });
    expect(useCartStore.getState().customerId).toBeNull();
  });

  it('accept applies the member and level like the picker and shows masked name + points', async () => {
    const setCustomer = vi.spyOn(useCartStore.getState(), 'setCustomer');
    await request('0812345678');
    acceptMemberRequest();
    expect(setCustomer).toHaveBeenCalledWith('c1', 'สมชาย ใจดี', 2);
    expect(useMemberRequest.getState().customer).toBeNull();
    expect(useDisplayMemberStore.getState().member).toEqual({ maskedName: 'สมชาย ใ***', points: 1250 });
  });

  it('reject leaves the bill alone and shows rejected', async () => {
    await request('0812345678');
    rejectMemberRequest();
    expect(useCartStore.getState().customerId).toBeNull();
    expect(useMemberRequest.getState().customer).toBeNull();
    expect(useDisplayMemberStore.getState().member).toEqual({ rejected: true });
  });

  it('not found: no panel, the display says not found', async () => {
    await request('0899999999');
    expect(useMemberRequest.getState().customer).toBeNull();
    expect(useDisplayMemberStore.getState().member).toEqual({ notFound: true });
  });

  it('a new request replaces the old one', async () => {
    await request('0812345678');
    await request('7001');
    expect(useMemberRequest.getState().customer?.id).toBe('c2');
  });

  it('ignored while paying', async () => {
    usePaymentDisplay.getState().set({ method: 'CASH', total: 10, received: 0, change: 0 });
    await handleMemberRequest('0812345678');
    expect(useMemberRequest.getState().customer).toBeNull();
    expect(useDisplayMemberStore.getState().member).toBeNull();
  });

  it('ignored while the payment dialog is open on any step (method choice: phase not paying yet)', async () => {
    const close = markPaymentOpen();
    try {
      expect(usePaymentDisplay.getState().phase).toBe('none');
      await handleMemberRequest('0812345678');
      expect(useMemberRequest.getState().customer).toBeNull();
      expect(useDisplayMemberStore.getState().member).toBeNull();
    } finally {
      close();
    }
  });

  it('a lookup that answers after the payment dialog opened is dropped', async () => {
    let answer: (v: never) => void = () => {};
    vi.mocked(customerService.fetchCustomers).mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const pending = handleMemberRequest('0812345678');
    const close = markPaymentOpen();
    try {
      answer(list as never);
      await pending;
      expect(useMemberRequest.getState().customer).toBeNull();
      expect(useDisplayMemberStore.getState().member).toBeNull();
    } finally {
      close();
    }
  });

  it('the payment dialog opening drops a pending request; the display goes back to no member', async () => {
    await request('0812345678');
    dropMemberRequest();
    expect(useMemberRequest.getState().customer).toBeNull();
    expect(useDisplayMemberStore.getState().member).toBeNull();
    expect(useCartStore.getState().customerId).toBeNull();
  });

  it('the bill ending (cart emptied) clears a pending request and a stale notice', async () => {
    useCartStore.setState({ items: [item] });
    await request('0812345678');
    useCartStore.getState().clearCart();
    expect(useMemberRequest.getState().customer).toBeNull();
    expect(useDisplayMemberStore.getState().member).toBeNull();

    useCartStore.setState({ items: [item] });
    await request('0899999999');
    expect(useDisplayMemberStore.getState().member).toEqual({ notFound: true });
    usePaymentDisplay.getState().markDone();
    expect(useDisplayMemberStore.getState().member).toBeNull();
  });

  it('a member picked by hand afterwards replaces a rejected / confirmed notice', async () => {
    await request('0812345678');
    rejectMemberRequest();
    useCartStore.getState().setCustomer('c2', 'A', 1);
    expect(useDisplayMemberStore.getState().member).toBeNull();
  });
});
