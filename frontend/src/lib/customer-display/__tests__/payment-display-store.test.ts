import { describe, it, expect, beforeEach } from 'vitest';
import { toDisplayPayment, usePaymentDisplay } from '../payment-display-store';
import { promptPayQr } from '@/lib/promptpay-qr';

const pp = { accountName: 'ร้านปูริม', promptpayType: 'MOBILE', promptpayId: '0812345678', qrImageUrl: null };
const base = { total: 320, cashReceived: 0, qrReceived: 0, bank: null };

describe('toDisplayPayment', () => {
  it('CASH computes change', () => {
    expect(toDisplayPayment({ ...base, method: 'CASH', cashReceived: 500 })).toEqual({ method: 'CASH', total: 320, received: 500, change: 180 });
  });
  it('CASH short of total has no change', () => {
    expect(toDisplayPayment({ ...base, method: 'CASH', cashReceived: 100 })).toMatchObject({ received: 100, change: 0 });
  });
  it('QR with PromptPay uses the generated payload', () => {
    const p = toDisplayPayment({ ...base, method: 'QR', bank: pp });
    expect(p).toEqual({ method: 'QR', amount: 320, qrPayload: promptPayQr('MOBILE', '0812345678', 320)!.payload, qrImageUrl: null, accountName: 'ร้านปูริม' });
  });
  it('QR bank without PromptPay falls back to the image', () => {
    const p = toDisplayPayment({ ...base, method: 'QR', bank: { accountName: 'A', qrImageUrl: '/qr.png' } });
    expect(p).toMatchObject({ method: 'QR', qrPayload: null, qrImageUrl: '/qr.png' });
  });
  it('SPLIT builds the QR for the transfer part only', () => {
    const p = toDisplayPayment({ ...base, method: 'SPLIT', cashReceived: 100, qrReceived: 220, bank: pp });
    expect(p).toMatchObject({ method: 'SPLIT', total: 320, cash: 100, qrAmount: 220, qrPayload: promptPayQr('MOBILE', '0812345678', 220)!.payload });
  });
  it('SPLIT before a transfer amount is entered stays on the cart', () => {
    expect(toDisplayPayment({ ...base, method: 'SPLIT', cashReceived: 100, bank: pp })).toBeNull();
  });
  it('total 0, CARD and CREDIT are null', () => {
    expect(toDisplayPayment({ ...base, method: 'CASH', total: 0 })).toBeNull();
    expect(toDisplayPayment({ ...base, method: 'CARD' })).toBeNull();
    expect(toDisplayPayment({ ...base, method: 'CREDIT' })).toBeNull();
  });
});

describe('usePaymentDisplay', () => {
  beforeEach(() => usePaymentDisplay.getState().clear());
  it('set -> paying, markDone -> done keeps payment, clear -> none', () => {
    const p = toDisplayPayment({ ...base, method: 'CASH', cashReceived: 320 });
    usePaymentDisplay.getState().set(p);
    expect(usePaymentDisplay.getState()).toMatchObject({ phase: 'paying', payment: p });
    usePaymentDisplay.getState().markDone();
    expect(usePaymentDisplay.getState()).toMatchObject({ phase: 'done', payment: p });
    usePaymentDisplay.getState().clear();
    expect(usePaymentDisplay.getState()).toMatchObject({ phase: 'none', payment: null });
  });
});
