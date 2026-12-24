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

/** Pictures of one bill: at most this many lines each, then ALWAYS one more picture with the total and the QR (owner 2026-12-25). */
export const BILL_IMAGE_LINES = 12;
/** at most this many pictures per send (39 x 12 = 468 lines) */
export const BILL_IMAGE_MAX_PICTURES = 40;

/** The lines of each picture before the total picture; `from` = number of its first line. */
export function billImagePages<T>(lines: T[]): { from: number; lines: T[] }[] {
  const out: { from: number; lines: T[] }[] = [];
  for (let i = 0; i < lines.length; i += BILL_IMAGE_LINES) out.push({ from: i + 1, lines: lines.slice(i, i + BILL_IMAGE_LINES) });
  return out;
}

/** First message to the shop's own LINE group: whose bill it is. The next messages can be forwarded as they are. */
export function billForwardText(i: { customerName?: string | null; phone?: string | null; orderNumber?: string | null; sentBy?: string | null }): string {
  return [
    'บิลรอส่งต่อให้ลูกค้า',
    `ลูกค้า: ${i.customerName || 'ลูกค้าทั่วไป'}${i.phone ? ` ${i.phone}` : ''}`,
    ...(i.orderNumber ? [`บิลเลขที่ ${i.orderNumber}`] : []),
    ...(i.sentBy ? [`ส่งจากหน้าขายโดย ${i.sentBy}`] : []),
    'ส่งต่อข้อความและรูปด้านล่างนี้ให้ลูกค้าได้เลย',
  ].join('\n');
}

const baht = (n: number) => '฿' + round2n(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** What is owed on a closed bill: a credit bill's remaining debt, else nothing (paid). */
export function closedBillDue(order: { totalAmount: unknown; debt?: { remainingAmount: unknown } | null }): { due: number; paid: number } {
  const total = round2n(order.totalAmount);
  const due = order.debt ? Math.max(0, round2n(order.debt.remainingAmount)) : 0;
  return { due, paid: Math.max(0, round2n(total - due)) };
}

export interface BillShareTextInput {
  /** empty = a walk-in bill */
  customerName?: string | null;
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
  /** the QR in the last picture (total and how to pay) */
  qr?: BillQrKind;
}

/** The LINE text sent before the pictures. */
export function billShareText(i: BillShareTextInput): string {
  const lines = [`รายการสินค้าในบิล${i.customerName ? `ของคุณ${i.customerName}` : ''} จาก${i.storeName}`];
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
  if (i.qr === 'promptpay') lines.push(`สแกน QR พร้อมเพย์ในรูปสุดท้ายได้เลย (ล็อกยอด ${baht(amount)} ไว้แล้ว)`);
  else if (i.qr === 'image') lines.push('สแกน QR ในรูปสุดท้าย แล้วใส่ยอดตามบิล');
  lines.push('โอนแล้วส่งสลิปในแชทนี้ได้เลย');
  return lines.join('\n');
}
