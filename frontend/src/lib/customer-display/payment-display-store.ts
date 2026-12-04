import { create } from 'zustand';
import { promptPayOf, promptPayQr } from '@/lib/promptpay-qr';
import type { DisplayPayment } from './protocol';

export interface DisplayBank {
  accountName?: string;
  promptpayType?: string | null;
  promptpayId?: string | null;
  qrImageUrl?: string | null;
}

export interface DisplayPaymentInput {
  method: 'CASH' | 'QR' | 'SPLIT' | 'CARD' | 'CREDIT';
  total: number;
  cashReceived: number;
  qrReceived: number;
  bank: DisplayBank | null;
}

function qrFor(bank: DisplayBank | null, amount: number) {
  const pp = promptPayOf(bank);
  const payload = pp ? (promptPayQr(pp.type, pp.id, amount)?.payload ?? null) : null;
  return {
    qrPayload: payload,
    // the uploaded image is only the fallback when no payload can be generated
    qrImageUrl: payload ? null : (bank?.qrImageUrl ?? null),
    accountName: bank?.accountName ?? '',
  };
}

/** What the customer screen shows for the cashier's payment dialog; null = stay on the cart. Amounts are passed through, never recomputed. */
export function toDisplayPayment(input: DisplayPaymentInput): DisplayPayment {
  const { method, total, cashReceived, qrReceived, bank } = input;
  if (!(total > 0)) return null;
  if (method === 'CASH') {
    return { method: 'CASH', total, received: cashReceived, change: cashReceived >= total ? cashReceived - total : 0 };
  }
  if (method === 'QR') return { method: 'QR', amount: total, ...qrFor(bank, total) };
  if (method === 'SPLIT') {
    if (!(qrReceived > 0)) return null;
    return { method: 'SPLIT', total, cash: cashReceived, qrAmount: qrReceived, ...qrFor(bank, qrReceived) };
  }
  return null;
}

interface PaymentDisplayState {
  phase: 'none' | 'paying' | 'done';
  payment: DisplayPayment;
  set: (payment: DisplayPayment) => void;
  /** The sale was saved: keep the last payment, mark the phase done. */
  markDone: () => void;
  clear: () => void;
}

export const usePaymentDisplay = create<PaymentDisplayState>((set) => ({
  phase: 'none',
  payment: null,
  set: (payment) => set({ phase: 'paying', payment }),
  markDone: () => set({ phase: 'done' }),
  clear: () => set({ phase: 'none', payment: null }),
}));
