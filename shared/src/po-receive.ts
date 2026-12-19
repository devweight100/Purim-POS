/**
 * Receiving goods against a purchase order: lines where more arrives than is still open on the PO
 * (docs/po-over-receive.md). Used by the receive screen (warning dialog) and the server (which decides).
 */
import { addQty, subQty, toHund } from './qty';

/** What the cashier chose for a delivery with more goods than the PO. */
export type OverReceiveChoice = 'ADJUST_PO' | 'KEEP_PO';
export const OVER_RECEIVE_CHOICES: readonly OverReceiveChoice[] = ['ADJUST_PO', 'KEEP_PO'];

export function isOverReceiveChoice(v: unknown): v is OverReceiveChoice {
  return v === 'ADJUST_PO' || v === 'KEEP_PO';
}

/** Quantity above what the PO line still expects (0 when the line is within the order). In the line's unit. */
export function overReceivedQty(ordered: unknown, alreadyReceived: unknown, receiving: unknown): number {
  const total = addQty(Number(alreadyReceived) || 0, Number(receiving) || 0);
  return toHund(total) > toHund(Number(ordered) || 0) ? subQty(total, Number(ordered) || 0) : 0;
}

export interface OverReceiveLine<T> {
  line: T;
  ordered: number;
  receivedTotal: number;
  extra: number;
}

/** Lines of one delivery that go over the PO. */
export function overReceivedLines<T>(
  lines: readonly T[],
  pick: (line: T) => { ordered: unknown; alreadyReceived: unknown; receiving: unknown },
): OverReceiveLine<T>[] {
  const out: OverReceiveLine<T>[] = [];
  for (const line of lines) {
    const q = pick(line);
    const extra = overReceivedQty(q.ordered, q.alreadyReceived, q.receiving);
    if (extra > 0) out.push({ line, ordered: Number(q.ordered) || 0, receivedTotal: addQty(Number(q.alreadyReceived) || 0, Number(q.receiving) || 0), extra });
  }
  return out;
}

/**
 * PO line quantity after the receipt. ADJUST_PO: the order becomes what arrived (never below the order).
 * KEEP_PO: the order stays as it was; the extra goods are recorded as received over the PO.
 */
export function orderedQtyAfterReceive(ordered: unknown, receivedTotal: unknown, choice: OverReceiveChoice | null | undefined): number {
  const o = Number(ordered) || 0;
  const r = Number(receivedTotal) || 0;
  return choice === 'ADJUST_PO' && toHund(r) > toHund(o) ? r : o;
}
