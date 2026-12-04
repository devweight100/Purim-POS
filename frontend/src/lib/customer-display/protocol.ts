/** Wire protocol between the cashier POS and the customer display (Android second screen). Versioned; bump on breaking change. */
export const DISPLAY_PROTOCOL_VERSION = 1;

export type DisplayMode = 'idle' | 'cart' | 'payment' | 'thanks';

export interface DisplayLine {
  key: string;
  name: string;
  qty: number;
  unitName: string;
  unitPrice: number;
  lineTotal: number;
  discountNote: string | null;
  thumbUrl: string | null;
}

export type DisplayMember = null | { maskedName: string; points: number } | { pending: true } | { notFound: true } | { rejected: true };

export type DisplayPayment =
  | null
  | { method: 'CASH'; total: number; received: number; change: number }
  | { method: 'QR'; amount: number; qrPayload: string | null; qrImageUrl: string | null; accountName: string }
  | { method: 'SPLIT'; total: number; cash: number; qrAmount: number; qrPayload: string | null; qrImageUrl: string | null; accountName: string };

export interface DisplayAd {
  id: string;
  kind: 'IMAGE' | 'VIDEO';
  url: string;
  durationSec: number;
}

export interface DisplayAds {
  items: DisplayAd[];
  idleSec: number;
  duringSale: boolean;
}

export interface DisplaySnapshot {
  v: 1;
  mode: DisplayMode;
  storeName: string;
  lines: DisplayLine[];
  discount: number;
  total: number;
  itemCount: number;
  member: DisplayMember;
  payment: DisplayPayment;
  ads: DisplayAds;
}

/** Customer screen -> cashier POS. */
export type DisplayEvent = { v: 1; type: 'hello' } | { v: 1; type: 'memberRequest'; query: string };

const MEMBER_QUERY = /^\d{1,15}$/;

/** Validates an untrusted event from the display; null when malformed, wrong version, or the query is not 1-15 digits. */
export function parseDisplayEvent(raw: unknown): DisplayEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  if (e.v !== DISPLAY_PROTOCOL_VERSION) return null;
  if (e.type === 'hello') return { v: 1, type: 'hello' };
  if (e.type === 'memberRequest' && typeof e.query === 'string' && MEMBER_QUERY.test(e.query)) {
    return { v: 1, type: 'memberRequest', query: e.query };
  }
  return null;
}
