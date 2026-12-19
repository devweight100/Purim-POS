/** PO over-receive rule (docs/po-over-receive.md). Runs under backend jest and frontend vitest (global describe / it / expect). */
import { isOverReceiveChoice, orderedQtyAfterReceive, overReceivedLines, overReceivedQty } from '../src/po-receive';

describe('PO over-receive', () => {
  it('extra quantity above the open order', () => {
    expect(overReceivedQty(10, 0, 10)).toBe(0);
    expect(overReceivedQty(10, 0, 12)).toBe(2);
    expect(overReceivedQty(10, 6, 5)).toBe(1);
    expect(overReceivedQty(10, 6, 4)).toBe(0);
    expect(overReceivedQty(1.5, 0.75, 0.8)).toBe(0.05);
    expect(overReceivedQty(0.3, 0.1, 0.2)).toBe(0); // no float drift
    expect(overReceivedQty('10', '0', '11')).toBe(1);
  });
  it('lists only the lines over the order', () => {
    const lines = [
      { id: 'a', q: 10, r: 0, t: 12 },
      { id: 'b', q: 5, r: 0, t: 3 },
      { id: 'c', q: 4, r: 2, t: 3 },
    ];
    const over = overReceivedLines(lines, (l) => ({ ordered: l.q, alreadyReceived: l.r, receiving: l.t }));
    expect(over.map((o) => [o.line.id, o.ordered, o.receivedTotal, o.extra])).toEqual([
      ['a', 10, 12, 2],
      ['c', 4, 5, 1],
    ]);
  });
  it('PO quantity after the receipt for each choice', () => {
    expect(orderedQtyAfterReceive(10, 12, 'ADJUST_PO')).toBe(12);
    expect(orderedQtyAfterReceive(10, 12, 'KEEP_PO')).toBe(10);
    expect(orderedQtyAfterReceive(10, 8, 'ADJUST_PO')).toBe(10);
    expect(orderedQtyAfterReceive(10, 12, null)).toBe(10);
  });
  it('choices', () => {
    expect(isOverReceiveChoice('ADJUST_PO')).toBe(true);
    expect(isOverReceiveChoice('KEEP_PO')).toBe(true);
    expect(isOverReceiveChoice('x')).toBe(false);
    expect(isOverReceiveChoice(undefined)).toBe(false);
  });
});
