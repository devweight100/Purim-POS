import type { CartItem } from '@/lib/types';
import { orderLineDiscountNote } from '@/lib/receipt-mapper';
import {
  DISPLAY_IDLE_AFTER_MS,
  DISPLAY_MAX_LINES,
  DISPLAY_PROTOCOL_VERSION,
  isLineFriendUrl,
  type DisplayLine,
  type DisplayMember,
  type DisplayPayment,
  type DisplaySnapshot,
} from '@shared/customer-display';

/** Cart lines for the customer screen, newest first, capped. Totals come from the cart getters; nothing is recomputed. */
export function buildDisplayLines(
  items: CartItem[],
  getLineTotal: (i: CartItem) => number,
  thumbOf: (productId: string) => string | null,
): DisplayLine[] {
  const out: DisplayLine[] = [];
  for (let index = items.length - 1; index >= 0 && out.length < DISPLAY_MAX_LINES; index--) {
    const it = items[index];
    out.push({
      key: `${it.productId}:${it.unitId}:${index}`,
      name: it.name,
      qty: it.quantity,
      unitName: it.unitName,
      unitPrice: it.customPrice ?? it.originalPrice,
      lineTotal: getLineTotal(it),
      // discountAmount only gates "a discount is set" in the helper; the text comes from the type / value
      discountNote: orderLineDiscountNote({ discountAmount: it.discountValue, discountType: it.discountType, discountValue: it.discountValue, discountPerUnit: it.discountPerUnit }) || null,
      thumbUrl: thumbOf(it.productId),
    });
  }
  return out;
}

export interface SnapshotInput {
  session: string;
  seq: number;
  shiftOpen: boolean;
  items: CartItem[];
  getLineTotal: (item: CartItem) => number;
  thumbOf: (productId: string) => string | null;
  /** from the cart getters (shared/src/pricing.ts); discount = bill + points + claim */
  totals: { total: number; discount: number; itemCount: number };
  member: DisplayMember;
  paymentPhase: 'none' | 'paying' | 'done';
  payment: DisplayPayment;
  storeName: string;
  /** points the saved sale earned (thank-you screen only) */
  pointsEarned?: number | null;
  /** LINE OA add-friend link (idle screen only) */
  lineFriendUrl?: string | null;
  /** when the cart became empty (ms), null while it has items */
  emptySinceMs: number | null;
  nowMs: number;
  idleAfterMs?: number;
}

export function displayModeOf(i: Pick<SnapshotInput, 'shiftOpen' | 'items' | 'paymentPhase' | 'payment' | 'emptySinceMs' | 'nowMs' | 'idleAfterMs'>): DisplaySnapshot['mode'] {
  // (the publisher ends the thank-you screen after 5 s or at the next customer's first scan)
  if (i.paymentPhase === 'done') return 'thanks';
  // card / credit / split before a transfer amount have no payment view: stay on the cart
  if (i.paymentPhase === 'paying' && i.payment) return 'payment';
  if (i.items.length > 0) return 'cart';
  if (!i.shiftOpen) return 'closed';
  if (i.emptySinceMs !== null && i.nowMs - i.emptySinceMs >= (i.idleAfterMs ?? DISPLAY_IDLE_AFTER_MS)) return 'idle';
  return 'cart';
}

/** Pure: the full state the customer screen renders. */
export function buildSnapshot(i: SnapshotInput): DisplaySnapshot {
  const mode = displayModeOf(i);
  return {
    v: DISPLAY_PROTOCOL_VERSION,
    session: i.session,
    seq: i.seq,
    mode,
    storeName: i.storeName,
    lines: buildDisplayLines(i.items, i.getLineTotal, i.thumbOf),
    lineCount: i.items.length,
    itemCount: i.totals.itemCount,
    discount: i.totals.discount,
    total: i.totals.total,
    member: i.member,
    // the thank-you screen keeps the cash payment (change); the cart never carries a QR
    payment: mode === 'payment' || mode === 'thanks' ? i.payment : null,
    pointsEarned: mode === 'thanks' && i.member && (i.pointsEarned ?? 0) > 0 ? (i.pointsEarned as number) : null,
    lineFriendUrl: mode === 'idle' && isLineFriendUrl(i.lineFriendUrl) ? i.lineFriendUrl : null,
  };
}
