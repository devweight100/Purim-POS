import type { CartItem } from '@/lib/types';
import { DISPLAY_PROTOCOL_VERSION, type DisplayAds, type DisplayMember, type DisplayPayment, type DisplaySnapshot } from './protocol';
import { buildDisplayLines } from './snapshot';

export interface SnapshotInput {
  items: CartItem[];
  getLineTotal: (item: CartItem) => number;
  thumbOf: (productId: string) => string | null;
  /** totals come from the cart getters (shared/src/pricing.ts); discount = bill + points + claim */
  totals: { total: number; discount: number; itemCount: number };
  member: DisplayMember;
  paymentPhase: 'none' | 'paying' | 'done';
  payment: DisplayPayment;
  ads: DisplayAds;
  storeName: string;
  /** when the cart became empty (ms), null while it has items or when unknown */
  emptySinceMs: number | null;
  nowMs: number;
}

function modeOf(i: SnapshotInput): DisplaySnapshot['mode'] {
  if (i.paymentPhase === 'done') return 'thanks';
  // card / credit / split before a transfer amount have no payment view: stay on the cart
  if (i.paymentPhase === 'paying' && i.payment) return 'payment';
  if (i.items.length > 0) return 'cart';
  if (i.emptySinceMs !== null && i.nowMs - i.emptySinceMs >= i.ads.idleSec * 1000) return 'idle';
  return 'cart';
}

/** Pure: the full state the customer screen renders. Nothing is recomputed here. */
export function buildSnapshot(i: SnapshotInput): DisplaySnapshot {
  return {
    v: DISPLAY_PROTOCOL_VERSION,
    mode: modeOf(i),
    storeName: i.storeName,
    lines: buildDisplayLines(i.items, i.getLineTotal, i.thumbOf),
    discount: i.totals.discount,
    total: i.totals.total,
    itemCount: i.totals.itemCount,
    member: i.member,
    payment: i.payment,
    ads: i.ads,
  };
}
