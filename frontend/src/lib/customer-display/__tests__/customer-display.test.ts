import { describe, expect, it, beforeEach } from 'vitest';
import type { CartItem } from '@/lib/types';
import { buildSnapshot, displayModeOf, type SnapshotInput } from '../build-snapshot';
import { qrPaymentAmount, toDisplayPayment, usePaymentDisplay } from '../payment-display-store';
import { displayImageSrc } from '../display-client';
import { promptPayQr } from '@/lib/promptpay-qr';
import { parseDisplaySnapshot, DISPLAY_IDLE_AFTER_MS, DISPLAY_THANKS_MS } from '@shared/customer-display';

const item = (over: Partial<CartItem> = {}): CartItem => ({
  productId: 'p1', name: 'สว่าน', sku: 'S1', originalPrice: 100, customPrice: null, quantity: 2, unitId: 'u1', unitName: 'ชิ้น',
  conversionFactor: 1, discountType: 'baht', discountValue: 0, hasVat: false, ...over,
} as CartItem);

const input = (over: Partial<SnapshotInput> = {}): SnapshotInput => ({
  session: 's', seq: 1, shiftOpen: true, items: [item()], getLineTotal: (i) => i.quantity * (i.customPrice ?? i.originalPrice),
  thumbOf: () => '/api/product-images/1?size=thumb', totals: { total: 200, discount: 0, itemCount: 2 }, member: null,
  paymentPhase: 'none', payment: null, storeName: 'ร้าน', emptySinceMs: null, nowMs: 1000, ...over,
});

describe('displayModeOf', () => {
  it('cart while scanning, payment only with a payment view, thanks after the sale', () => {
    expect(displayModeOf(input())).toBe('cart');
    expect(displayModeOf(input({ paymentPhase: 'paying', payment: null }))).toBe('cart');
    expect(displayModeOf(input({ paymentPhase: 'paying', payment: { method: 'CASH', total: 200, received: 500, change: 300 } }))).toBe('payment');
    expect(displayModeOf(input({ items: [], paymentPhase: 'done' }))).toBe('thanks');
    // the sold bill can still be in the cart while the till shows its success screen
    expect(displayModeOf(input({ paymentPhase: 'done' }))).toBe('thanks');
  });

  it('empty cart: welcome, idle after 30 s, closed without a shift', () => {
    expect(displayModeOf(input({ items: [], emptySinceMs: 0, nowMs: DISPLAY_IDLE_AFTER_MS - 1 }))).toBe('cart');
    expect(displayModeOf(input({ items: [], emptySinceMs: 0, nowMs: DISPLAY_IDLE_AFTER_MS }))).toBe('idle');
    expect(displayModeOf(input({ items: [], shiftOpen: false, emptySinceMs: 0, nowMs: 1 }))).toBe('closed');
    // a bill already on the till still shows, shift or not
    expect(displayModeOf(input({ shiftOpen: false }))).toBe('cart');
  });
});

describe('buildSnapshot', () => {
  it('newest line first, passes the server validation, carries no QR outside payment', () => {
    const s = buildSnapshot(input({
      items: [item(), item({ productId: 'p2', name: 'ดอกสว่าน', quantity: 1, originalPrice: 45 })],
      paymentPhase: 'none',
      payment: { method: 'QR', amount: 1, qrPayload: null, qrImageUrl: null, accountName: '', bankName: null, accountNumber: null },
    }));
    expect(s.lines.map((l) => l.name)).toEqual(['ดอกสว่าน', 'สว่าน']);
    expect(s.lineCount).toBe(2);
    expect(s.payment).toBeNull();
    expect(parseDisplaySnapshot(s)).toEqual(s);
  });
});

describe('the product scanned last (shown large)', () => {
  const imageOf = (id: string) => `/api/product-images/${id}-full`;
  it('the touched product, else the newest line; full-size photo; cart screen only', () => {
    const items = [item({ productId: 'p1', name: 'สว่าน' }), item({ productId: 'p2', name: 'ปูน' })];
    expect(buildSnapshot(input({ items, imageOf })).featured).toEqual({ name: 'ปูน', imageUrl: '/api/product-images/p2-full' });
    // scanning the drill again (no new line): the drill is shown
    expect(buildSnapshot(input({ items, imageOf, featuredProductId: 'p1' })).featured).toEqual({ name: 'สว่าน', imageUrl: '/api/product-images/p1-full' });
    // a product no longer in the cart: the newest line
    expect(buildSnapshot(input({ items, imageOf, featuredProductId: 'gone' })).featured?.name).toBe('ปูน');
    expect(buildSnapshot(input({ items, featuredProductId: 'p1' })).featured).toEqual({ name: 'สว่าน', imageUrl: null });
    expect(buildSnapshot(input({ items: [], imageOf })).featured).toBeNull();
    expect(buildSnapshot(input({ items, imageOf, afterSale: true })).featured).toBeNull();
    const s = buildSnapshot(input({ items, imageOf }));
    expect(parseDisplaySnapshot(s)).toEqual(s);
  });
  it('the photo the cashier has open on the till wins, on the cart screen only', () => {
    const items = [item({ productId: 'p1', name: 'สว่าน' })];
    const shownPhoto = { name: 'ปูน', imageUrl: '/api/product-images/x' };
    expect(buildSnapshot(input({ items, imageOf, shownPhoto })).featured).toEqual(shownPhoto);
    expect(buildSnapshot(input({ items, imageOf, shownPhoto, paymentPhase: 'done' })).featured).toBeNull();
  });
});

describe('after the change screen', () => {
  it('goes to idle at once and never shows the paid bill again', () => {
    const s = buildSnapshot(input({ afterSale: true, member: { maskedName: 'ก***', points: 1 } }));
    expect(s.mode).toBe('idle');
    expect([s.lines, s.lineCount, s.total, s.itemCount, s.member]).toEqual([[], 0, 0, 0, null]);
    expect(parseDisplaySnapshot(s)).toEqual(s);
    // shift closed meanwhile: the closed screen
    expect(displayModeOf(input({ afterSale: true, shiftOpen: false }))).toBe('closed');
    // without the flag the same cart is a cart
    expect(displayModeOf(input())).toBe('cart');
  });

  it('the change screen lasts 10 s', () => {
    expect(DISPLAY_THANKS_MS).toBe(10_000);
    expect(displayModeOf(input({ paymentPhase: 'done', afterSale: false }))).toBe('thanks');
  });
});

describe('points earned and LINE link', () => {
  const member = { maskedName: 'สมชาย ก***', points: 100 };
  it('points only on the thank-you screen of a member sale', () => {
    expect(buildSnapshot(input({ paymentPhase: 'done', member, pointsEarned: 12 })).pointsEarned).toBe(12);
    expect(buildSnapshot(input({ paymentPhase: 'done', member: null, pointsEarned: 12 })).pointsEarned).toBeNull();
    expect(buildSnapshot(input({ paymentPhase: 'done', member, pointsEarned: 0 })).pointsEarned).toBeNull();
    expect(buildSnapshot(input({ member, pointsEarned: 12 })).pointsEarned).toBeNull(); // cart
  });

  it('LINE link only on the idle screen, only a LINE add-friend link', () => {
    const idle = { items: [], emptySinceMs: 0, nowMs: DISPLAY_IDLE_AFTER_MS };
    const s = buildSnapshot(input({ ...idle, lineFriendUrl: 'https://lin.ee/AbCd123' }));
    expect(s.mode).toBe('idle');
    expect(s.lineFriendUrl).toBe('https://lin.ee/AbCd123');
    expect(parseDisplaySnapshot(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(buildSnapshot(input({ ...idle, lineFriendUrl: 'https://evil.example/x' })).lineFriendUrl).toBeNull();
    expect(buildSnapshot(input({ lineFriendUrl: 'https://lin.ee/AbCd123' })).lineFriendUrl).toBeNull(); // cart
  });
});

describe('LINE QR put up by the cashier', () => {
  const link = { kind: 'link' as const, url: '/shop/join?t=eyJrIjoibGluayIsImMiOiJjMSJ9.AbCdEfGhIjKl', maskedName: 'สมชาย ก***', state: 'waiting' as const };
  const friend = { kind: 'friend' as const, url: 'https://lin.ee/AbCd123' };
  it('over the cart, idle and thank-you screens; never over payment or closed', () => {
    expect(buildSnapshot(input({ lineQr: link })).lineQr).toEqual(link);
    expect(buildSnapshot(input({ lineQr: friend, items: [], emptySinceMs: 0, nowMs: DISPLAY_IDLE_AFTER_MS })).lineQr).toEqual(friend);
    expect(buildSnapshot(input({ lineQr: link, paymentPhase: 'done' })).lineQr).toEqual(link);
    expect(buildSnapshot(input({ lineQr: link, paymentPhase: 'paying', payment: { method: 'CASH', total: 200, received: 0, change: 0 } })).lineQr).toBeNull();
    expect(buildSnapshot(input({ lineQr: friend, shiftOpen: false, items: [] })).lineQr).toBeNull();
    expect(buildSnapshot(input()).lineQr).toBeNull();
    const s = buildSnapshot(input({ lineQr: link }));
    expect(parseDisplaySnapshot(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });
  it('the walk-in "สมัครสมาชิก" QR travels the same way, with its done / pending states', () => {
    for (const state of ['waiting', 'done', 'pending'] as const) {
      const signup = { kind: 'signup' as const, url: '/shop/signup?t=eyJrIjoic2lnbnVwIiwibiI6ImFiYyJ9.AbCdEfGhIjKl', state };
      const s = buildSnapshot(input({ lineQr: signup }));
      expect(s.lineQr).toEqual(signup);
      expect(parseDisplaySnapshot(JSON.parse(JSON.stringify(s)))).toEqual(s);
    }
  });
});

describe('toDisplayPayment', () => {
  const bank = { id: '0b8b7c56-3c1e-4d0f-9f3a-2a7f1d2a9c11', accountName: 'ร้านภูริม', promptpayType: 'MOBILE', promptpayId: '0812345678', qrImageUrl: 'data:image/png;base64,AAAA' };

  it('QR uses the same locked-amount payload as the cashier QR', () => {
    const p = toDisplayPayment({ method: 'QR', total: 190.5, cashReceived: 0, qrReceived: 0, bank });
    expect(p).toMatchObject({ method: 'QR', amount: 190.5, accountName: 'ร้านภูริม', qrImageUrl: null });
    expect(p && 'qrPayload' in p ? p.qrPayload : null).toBe(promptPayQr('MOBILE', '0812345678', 190.5)?.payload);
  });

  it('QR follows the amount typed on the numpad, exactly like the cashier QR', () => {
    const p = toDisplayPayment({ method: 'QR', total: 190.5, cashReceived: 0, qrReceived: 100, bank });
    expect(p).toMatchObject({ method: 'QR', amount: 100 });
    expect(p && 'qrPayload' in p ? p.qrPayload : null).toBe(promptPayQr('MOBILE', '0812345678', 100)?.payload);
    expect(qrPaymentAmount(190.5, 0)).toBe(190.5);
  });

  it('fixed QR picture when there is no PromptPay ID; never the data URL itself', () => {
    const p = toDisplayPayment({ method: 'QR', total: 100, cashReceived: 0, qrReceived: 0, bank: { ...bank, promptpayType: null, promptpayId: null } });
    expect(p).toMatchObject({ qrPayload: null, qrImageUrl: `/api/customer-display/bank-qr/${bank.id}` });
    expect(toDisplayPayment({ method: 'QR', total: 100, cashReceived: 0, qrReceived: 0, bank: null })).toMatchObject({ qrPayload: null, qrImageUrl: null });
  });

  it('account with no QR at all: bank name and account number go to the customer screen as text', () => {
    const plain = { id: bank.id, bankName: 'ธนาคารไทยพาณิชย์', accountName: 'บจก. ปุริม', accountNumber: ' 555-2-22222-2 ', promptpayType: null, promptpayId: null, qrImageUrl: null };
    const p = toDisplayPayment({ method: 'QR', total: 100, cashReceived: 0, qrReceived: 0, bank: plain });
    expect(p).toMatchObject({ qrPayload: null, qrImageUrl: null, bankName: 'ธนาคารไทยพาณิชย์', accountNumber: '555-2-22222-2', accountName: 'บจก. ปุริม' });
    expect(parseDisplaySnapshot({ ...buildSnapshot(input({ paymentPhase: 'paying', payment: p })) })?.payment).toEqual(p);
    expect(toDisplayPayment({ method: 'SPLIT', total: 190, cashReceived: 90, qrReceived: 100, bank: plain })).toMatchObject({ accountNumber: '555-2-22222-2' });
    // PromptPay or a QR picture: the QR is shown, so no text bank details
    expect(toDisplayPayment({ method: 'QR', total: 100, cashReceived: 0, qrReceived: 0, bank: { ...bank, bankName: 'กสิกรไทย', accountNumber: '111-1-11111-1' } })).toMatchObject({ bankName: null, accountNumber: null });
    expect(toDisplayPayment({ method: 'QR', total: 100, cashReceived: 0, qrReceived: 0, bank: { ...plain, qrImageUrl: 'data:image/png;base64,AAAA' } })).toMatchObject({ bankName: null, accountNumber: null });
  });

  it('cash change, split cash part, card / zero total -> no payment view', () => {
    expect(toDisplayPayment({ method: 'CASH', total: 190.25, cashReceived: 200, qrReceived: 0, bank: null })).toEqual({ method: 'CASH', total: 190.25, received: 200, change: 9.75 });
    expect(toDisplayPayment({ method: 'CASH', total: 190, cashReceived: 100, qrReceived: 0, bank: null })).toMatchObject({ change: 0 });
    expect(toDisplayPayment({ method: 'SPLIT', total: 190, cashReceived: 90, qrReceived: 100, bank })).toMatchObject({ method: 'SPLIT', cash: 90, qrAmount: 100 });
    expect(toDisplayPayment({ method: 'SPLIT', total: 190, cashReceived: 90, qrReceived: 0, bank })).toBeNull();
    expect(toDisplayPayment({ method: 'CARD', total: 190, cashReceived: 0, qrReceived: 0, bank })).toBeNull();
    expect(toDisplayPayment({ method: 'CASH', total: 0, cashReceived: 0, qrReceived: 0, bank })).toBeNull();
  });
});

describe('usePaymentDisplay', () => {
  beforeEach(() => usePaymentDisplay.getState().reset());

  it('closing the dialog clears a payment but keeps a finished sale for the thank-you screen', () => {
    const s = usePaymentDisplay.getState();
    s.set({ method: 'CASH', total: 1, received: 1, change: 0 });
    usePaymentDisplay.getState().clear();
    expect(usePaymentDisplay.getState().phase).toBe('none');
    usePaymentDisplay.getState().set({ method: 'CASH', total: 1, received: 5, change: 4 });
    usePaymentDisplay.getState().markDone();
    const doneAt = usePaymentDisplay.getState().doneAt;
    usePaymentDisplay.getState().clear();
    usePaymentDisplay.getState().markDone();
    expect(usePaymentDisplay.getState()).toMatchObject({ phase: 'done', doneAt, payment: { change: 4 } });
    usePaymentDisplay.getState().reset();
    expect(usePaymentDisplay.getState().phase).toBe('none');
  });
});

describe('usePaymentDisplay points', () => {
  beforeEach(() => usePaymentDisplay.getState().reset());
  it('markDone keeps the points of the saved sale (also when they arrive with the success screen); reset drops them', () => {
    const st = usePaymentDisplay.getState();
    st.set({ method: 'CASH', total: 200, received: 200, change: 0 });
    st.markDone();
    expect(usePaymentDisplay.getState().pointsEarned).toBeNull();
    usePaymentDisplay.getState().markDone(7);
    expect(usePaymentDisplay.getState()).toMatchObject({ phase: 'done', pointsEarned: 7 });
    usePaymentDisplay.getState().markDone(-3);
    expect(usePaymentDisplay.getState().pointsEarned).toBeNull();
    usePaymentDisplay.getState().markDone(7);
    usePaymentDisplay.getState().reset();
    expect(usePaymentDisplay.getState().pointsEarned).toBeNull();
  });
});

describe('displayImageSrc', () => {
  it('adds the display token only to the display API', () => {
    expect(displayImageSrc('/api/customer-display/bank-qr/x', 'tok')).toBe('/api/customer-display/bank-qr/x?t=tok');
    expect(displayImageSrc('/api/product-images/1?size=thumb', 'tok')).toBe('/api/product-images/1?size=thumb');
    expect(displayImageSrc('/api/customer-display/bank-qr/x', null)).toBe('/api/customer-display/bank-qr/x');
  });
});
