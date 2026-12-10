/**
 * Bill picture with payment details (docs/pos-bill-image.md, owner 2026-12-10): when the POS copies the bill picture
 * or sends it to the member's LINE, the cashier picks how the customer pays:
 * - COD: cash collected on delivery;
 * - TRANSFER: a bank account of the shop. Its QR goes with the picture: a PromptPay QR with the amount locked when the
 *   account has a PromptPay ID, else the account's fixed QR image, else only bank / number / account name;
 * - PAID: a closed bill with nothing left to pay (no choice is asked, the picture is stamped "ชำระแล้ว").
 * A credit bill asks for what is still owed on it. Used by the backend (LINE text) and the POS (picture, dialog).
 */
import { round2n } from './money';

export type BillShareMethod = 'COD' | 'TRANSFER' | 'PAID';
export const BILL_SHARE_METHODS: readonly BillShareMethod[] = ['COD', 'TRANSFER', 'PAID'];
export const isBillShareMethod = (v: unknown): v is BillShareMethod => typeof v === 'string' && (BILL_SHARE_METHODS as readonly string[]).includes(v);

export const BILL_SHARE_METHOD_LABEL: Record<BillShareMethod, string> = {
  COD: 'เงินสด เก็บเงินปลายทาง',
  TRANSFER: 'โอนเงิน',
  PAID: 'ชำระเงินแล้ว',
};

export interface BillShareBank {
  bankName: string;
  accountNumber: string;
  accountName: string;
  promptpayType?: string | null;
  promptpayId?: string | null;
  /** the account's fixed QR picture (data URL or address) */
  qrCodeUrl?: string | null;
  qrImageUrl?: string | null;
}

/** which QR goes with a transfer: PromptPay with the amount locked, the account's own QR picture, or none */
export type BillQrKind = 'promptpay' | 'image' | 'none';

export function billQrKind(bank: BillShareBank | null | undefined, amount: number): BillQrKind {
  if (!bank) return 'none';
  if (bank.promptpayType && bank.promptpayId && round2n(amount) > 0) return 'promptpay';
  if ((bank.qrCodeUrl || bank.qrImageUrl || '').trim()) return 'image';
  return 'none';
}

const baht = (n: number) => '฿' + round2n(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** What is owed on a closed bill: a credit bill's remaining debt, else nothing (paid). */
export function closedBillDue(order: { totalAmount: unknown; debt?: { remainingAmount: unknown } | null }): { due: number; paid: number } {
  const total = round2n(order.totalAmount);
  const due = order.debt ? Math.max(0, round2n(order.debt.remainingAmount)) : 0;
  return { due, paid: Math.max(0, round2n(total - due)) };
}

export interface BillShareTextInput {
  customerName: string;
  storeName: string;
  orderNumber?: string | null;
  method?: BillShareMethod | null;
  /** what the customer is asked to pay now */
  amount?: number;
  /** a closed credit bill: already paid on it (shown next to the amount still owed) */
  paidSoFar?: number;
  /** a closed bill (credit): the amount is "ยอดค้างชำระ" */
  closed?: boolean;
  bank?: BillShareBank | null;
  /** a QR picture is sent after the bill picture */
  qr?: BillQrKind;
}

/** The LINE text sent before the pictures. */
export function billShareText(i: BillShareTextInput): string {
  const lines = [`รายการสินค้าในบิลของคุณ${i.customerName} จาก${i.storeName}`];
  if (i.orderNumber) lines.push(`บิลเลขที่ ${i.orderNumber}`);
  if (i.method === 'PAID') {
    lines.push('บิลนี้ชำระเงินครบแล้ว ขอบคุณที่ใช้บริการ');
    return lines.join('\n');
  }
  if (!i.method) return lines.join('\n');
  const amount = round2n(i.amount);
  lines.push(`${i.closed ? 'ยอดค้างชำระ' : 'ยอดที่ต้องชำระ'} ${baht(amount)}${i.closed && i.paidSoFar && i.paidSoFar > 0 ? ` (ชำระแล้ว ${baht(i.paidSoFar)})` : ''}`);
  if (i.method === 'COD') {
    lines.push('วิธีชำระ: เงินสด เก็บเงินปลายทาง (ชำระตอนรับสินค้า)');
    return lines.join('\n');
  }
  lines.push('วิธีชำระ: โอนเงิน');
  if (i.bank) {
    lines.push(i.bank.bankName, `เลขที่บัญชี ${i.bank.accountNumber}`, `ชื่อบัญชี ${i.bank.accountName}`);
  }
  if (i.qr === 'promptpay') lines.push(`สแกน QR พร้อมเพย์ในรูปถัดไปได้เลย (ล็อกยอด ${baht(amount)} ไว้แล้ว)`);
  else if (i.qr === 'image') lines.push('สแกน QR ในรูปถัดไป แล้วใส่ยอดตามบิล');
  lines.push('โอนแล้วส่งสลิปในแชทนี้ได้เลย');
  return lines.join('\n');
}
