import { create } from 'zustand';
import { promptPayOf, promptPayQr } from '@/lib/promptpay-qr';
import type { DisplayPayment } from '@shared/customer-display';

export interface DisplayBank {
  id?: string;
  bankName?: string;
  accountNumber?: string;
  accountName?: string;
  promptpayType?: string | null;
  promptpayId?: string | null;
  qrImageUrl?: string | null;
}

export interface DisplayPaymentInput {
  method: 'CASH' | 'QR' | 'SPLIT' | 'CARD' | 'CREDIT' | string;
  total: number;
  cashReceived: number;
  qrReceived: number;
  bank: DisplayBank | null;
}

function qrFor(bank: DisplayBank | null, amount: number) {
  const pp = promptPayOf(bank);
  // the SAME payload as the cashier's own PromptPayQr (shared/src/promptpay.ts, amount locked)
  const payload = pp ? (promptPayQr(pp.type, pp.id, amount)?.payload ?? null) : null;
  // the account's fixed QR picture is stored inline (data URL): the display loads it by account id with its own token
  const image = bank?.id && bank.qrImageUrl && /^[0-9a-f-]{36}$/i.test(bank.id) ? `/api/customer-display/bank-qr/${bank.id}` : null;
  const qrImageUrl = payload ? null : image;
  // no QR at all (no PromptPay ID, no picture): the customer screen shows the bank and account number as text
  const noQr = !payload && !qrImageUrl;
  return {
    qrPayload: payload,
    // the uploaded image is only the fallback when no payload can be generated
    qrImageUrl,
    accountName: bank?.accountName ?? '',
    bankName: noQr && bank?.accountNumber ? (bank.bankName || null) : null,
    accountNumber: noQr ? (bank?.accountNumber?.trim() || null) : null,
  };
}

/**
 * The amount the QR-only payment locks: the amount typed on the numpad when there is one, else the bill total.
 * PaymentModal's own QR and the customer display both use this, so the two QR codes can never differ.
 */
export function qrPaymentAmount(total: number, qrReceived: number): number {
  return qrReceived > 0 ? qrReceived : total;
}

/** What the customer screen shows for the cashier's payment dialog; null = stay on the cart. Amounts are passed through. */
export function toDisplayPayment(input: DisplayPaymentInput): DisplayPayment {
  const { method, total, cashReceived, qrReceived, bank } = input;
  if (!(total > 0)) return null;
  if (method === 'CASH') {
    return { method: 'CASH', total, received: cashReceived, change: cashReceived >= total ? Math.round((cashReceived - total) * 100) / 100 : 0 };
  }
  if (method === 'QR') {
    const amount = qrPaymentAmount(total, qrReceived);
    return { method: 'QR', amount, ...qrFor(bank, amount) };
  }
  if (method === 'SPLIT') {
    if (!(qrReceived > 0)) return null;
    return { method: 'SPLIT', total, cash: Math.max(0, Math.round((total - qrReceived) * 100) / 100), qrAmount: qrReceived, ...qrFor(bank, qrReceived) };
  }
  return null;
}

interface PaymentDisplayState {
  phase: 'none' | 'paying' | 'done';
  payment: DisplayPayment;
  /** when the sale was saved (ms) */
  doneAt: number | null;
  /** points the saved sale earned for the member (thank-you screen), null = none */
  pointsEarned: number | null;
  set: (payment: DisplayPayment) => void;
  /** The sale was saved: keep the last payment (change) and the points earned for the thank-you screen. */
  markDone: (pointsEarned?: number | null) => void;
  /** Dialog closed / cancelled. A finished sale keeps its thank-you screen until `reset`. */
  clear: () => void;
  reset: () => void;
}

export const usePaymentDisplay = create<PaymentDisplayState>((set, get) => ({
  phase: 'none',
  payment: null,
  doneAt: null,
  pointsEarned: null,
  set: (payment) => set({ phase: 'paying', payment, doneAt: null, pointsEarned: null }),
  markDone: (pointsEarned) => {
    const points = typeof pointsEarned === 'number' && Number.isFinite(pointsEarned) && pointsEarned > 0 ? pointsEarned : null;
    if (get().phase !== 'done') set({ phase: 'done', doneAt: Date.now(), pointsEarned: points });
    else if (get().pointsEarned !== points) set({ pointsEarned: points });
  },
  clear: () => { if (get().phase !== 'done') set({ phase: 'none', payment: null, doneAt: null, pointsEarned: null }); },
  reset: () => set({ phase: 'none', payment: null, doneAt: null, pointsEarned: null }),
}));
