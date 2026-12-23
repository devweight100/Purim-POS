import type { CartItem } from '@/lib/types';
import { orderLineDiscountNote } from '@/lib/receipt-mapper';
import {
  DISPLAY_IDLE_AFTER_MS,
  DISPLAY_MAX_LINES,
  DISPLAY_PROTOCOL_VERSION,
  isLineFriendUrl,
  type DisplayFeatured,
  type DisplayLineQr,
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
  /** the product scanned last (cart screen, shown large); falls back to the newest line */
  featuredProductId?: string | null;
  /** the photo the cashier has open on the till: shown in place of the product scanned last */
  shownPhoto?: DisplayFeatured;
  /** product id -> cover photo at full size (same-origin /api/ URL) */
  imageOf?: (productId: string) => string | null;
  /** LINE OA add-friend link (idle screen only) */
  lineFriendUrl?: string | null;
  /** LINE QR the cashier put on the customer screen (add friend / ผูก LINE); never over the payment or closed screen */
  lineQr?: DisplayLineQr;
  /**
   * The thank-you screen just ended and the cart is still the paid bill (or empty): the customer screen goes to idle at
   * once and never shows the paid items again. Cleared by the next sale's first scan.
   */
  afterSale?: boolean;
  /** when the cart became empty (ms), null while it has items */
  emptySinceMs: number | null;
  nowMs: number;
  idleAfterMs?: number;
}

export function displayModeOf(i: Pick<SnapshotInput, 'shiftOpen' | 'items' | 'paymentPhase' | 'payment' | 'afterSale' | 'emptySinceMs' | 'nowMs' | 'idleAfterMs'>): DisplaySnapshot['mode'] {
  // (the publisher ends the thank-you screen after DISPLAY_THANKS_MS or at the next customer's first scan)
  if (i.paymentPhase === 'done') return 'thanks';
  // card / credit / split before a transfer amount have no payment view: stay on the cart
  if (i.paymentPhase === 'paying' && i.payment) return 'payment';
  if (i.afterSale) return i.shiftOpen ? 'idle' : 'closed';
  if (i.items.length > 0) return 'cart';
  if (!i.shiftOpen) return 'closed';
  if (i.emptySinceMs !== null && i.nowMs - i.emptySinceMs >= (i.idleAfterMs ?? DISPLAY_IDLE_AFTER_MS)) return 'idle';
  return 'cart';
}

/** Pure: the full state the customer screen renders. */
export function buildSnapshot(i: SnapshotInput): DisplaySnapshot {
  const mode = displayModeOf(i);
  // after a sale the paid bill is not shown again (idle carries no lines and no totals)
  const items = i.afterSale ? [] : i.items;
  const totals = i.afterSale ? { total: 0, discount: 0, itemCount: 0 } : i.totals;
  return {
    v: DISPLAY_PROTOCOL_VERSION,
    session: i.session,
    seq: i.seq,
    mode,
    storeName: i.storeName,
    lines: buildDisplayLines(items, i.getLineTotal, i.thumbOf),
    lineCount: items.length,
    itemCount: totals.itemCount,
    discount: totals.discount,
    total: totals.total,
    member: i.afterSale ? null : i.member,
    // the thank-you screen keeps the cash payment (change); the cart never carries a QR
    payment: mode === 'payment' || mode === 'thanks' ? i.payment : null,
    pointsEarned: mode === 'thanks' && i.member && (i.pointsEarned ?? 0) > 0 ? (i.pointsEarned as number) : null,
    lineFriendUrl: mode === 'idle' && isLineFriendUrl(i.lineFriendUrl) ? i.lineFriendUrl : null,
    featured: mode === 'cart' ? (i.shownPhoto ?? featuredOf(items, i.featuredProductId ?? null, i.imageOf)) : null,
    lineQr: mode === 'payment' || mode === 'closed' ? null : (i.lineQr ?? null),
  };
}

/** The product scanned last (still in the cart), else the newest line; null on an empty cart. */
function featuredOf(items: CartItem[], productId: string | null, imageOf?: (productId: string) => string | null): DisplayFeatured {
  const it = (productId ? items.find((x) => x.productId === productId) : undefined) ?? items[items.length - 1];
  if (!it) return null;
  return { name: it.name, imageUrl: imageOf?.(it.productId) ?? null };
}
