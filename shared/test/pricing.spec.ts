/**
 * Runs under both test runners: backend jest (`cd backend && npx jest`) and frontend vitest
 * (`cd frontend && npm run test`), using their global describe / it / expect.
 */
import {
  billTotals, cartLineDiscount, cartLineTotal, cartTotals, checkoutLineDiscount, earnedPoints, lineAmounts, lineDiscountNote,
  lineDiscountUnitNote, maxLineDiscountValue, migrateLegacyLineDiscount, recordedLineDiscount, recordedLineDiscountNote, vatIncluded,
  type CartLineInput,
} from '../src/pricing';

/** What the server stores for a cart: the checkout payload replayed through the checkout arithmetic. */
function serverCharge(lines: CartLineInput[], requestedDiscount: number, vatRate: number) {
  const stored = lines.map((l) => lineAmounts(l.quantity, l.unitPrice, checkoutLineDiscount(l)));
  return { stored, ...billTotals(stored.map((s) => s.total), requestedDiscount, vatRate) };
}

describe('POS pricing shared by the cart preview and the checkout', () => {
  const lines: CartLineInput[] = [
    // 2.35 m of rope at 15.50 with 10% off the line
    { unitPrice: 15.5, quantity: 2.35, discountType: 'percent', discountValue: 10 },
    // 3 bags at 129, 20 baht off the whole line (legacy line kind, kept by bills held before 2026-12-02)
    { unitPrice: 129, quantity: 3, discountType: 'baht_line', discountValue: 20 },
    // 1.25 kg at 33.33, no discount
    { unitPrice: 33.33, quantity: 1.25 },
  ];

  it('item + bill discount + VAT + decimal quantity: preview equals what the server charges', () => {
    const preview = cartTotals({ lines, billDiscountType: 'percent', billDiscountValue: 5, vatRate: 7 });
    expect(preview.lineTotals).toEqual([32.78, 367, 41.66]);
    expect(preview.subtotal).toBe(441.44);
    expect(preview.billDiscountAmount).toBeCloseTo(22.072, 10);
    expect(preview.discountAmount).toBe(22.07);
    expect(preview.totalAmount).toBe(419.37);
    expect(preview.vatAmount).toBe(27.44); // 419.37 x 7 / 107

    const server = serverCharge(lines, preview.requestedDiscount, 7);
    expect(server.stored.map((s) => s.total)).toEqual(preview.lineTotals);
    expect(server.subtotal).toBe(preview.subtotal);
    expect(server.discountAmount).toBe(preview.discountAmount);
    expect(server.totalAmount).toBe(preview.totalAmount);
    expect(server.vatAmount).toBe(preview.vatAmount);
    // stored rows are self-consistent: qty x stored unit price - stored discount = line total
    for (const [i, s] of server.stored.entries()) {
      expect(Math.round((lines[i].quantity * s.storedUnitPrice - s.storedDiscount) * 100) / 100).toBe(s.total);
    }
  });

  it('points and claim credit stack after the bill discount and never exceed the subtotal', () => {
    const t = cartTotals({ lines, billDiscountType: 'baht', billDiscountValue: 400, pointsDiscount: 30, claimDiscount: 50, vatRate: 0 });
    expect(t.billDiscountAmount).toBe(400);
    expect(t.pointsDiscountAmount).toBeCloseTo(30, 10);
    expect(t.claimDiscountAmount).toBeCloseTo(11.44, 10);
    expect(t.totalAmount).toBe(0);
    expect(t.vatAmount).toBe(0);
  });

  it('claim replacement units are not charged and travel as line discount', () => {
    const line: CartLineInput = { unitPrice: 50, quantity: 3, claimQuantity: 1 };
    expect(cartLineTotal(line)).toBe(100);
    expect(checkoutLineDiscount(line)).toBe(50);
    expect(lineAmounts(3, 50, checkoutLineDiscount(line)).total).toBe(100);
  });

  it('VAT inside a VAT-inclusive amount; loyalty points per full block', () => {
    expect(vatIncluded(107, 7)).toBe(7);
    expect(vatIncluded(100, 0)).toBe(0);
    expect(earnedPoints(1499.99, 500, 10)).toBe(20);
    expect(earnedPoints(0, 500, 10)).toBe(0);
  });
});

describe('line discount is per unit (owner 2026-12-02, docs/pos-line-discount-per-unit.md)', () => {
  it('baht = baht off each charged unit: 5 x 3 = 15 off', () => {
    const line: CartLineInput = { unitPrice: 120, quantity: 3, discountType: 'baht', discountValue: 5 };
    expect(cartLineDiscount(line)).toBe(15);
    expect(cartLineTotal(line)).toBe(345);
    expect(checkoutLineDiscount(line)).toBe(15);
    // what the server stores for the line: total discount, qty x price - discount = total
    expect(lineAmounts(3, 120, checkoutLineDiscount(line))).toEqual({ storedUnitPrice: 120, total: 345, storedDiscount: 15 });
    expect(lineDiscountNote(line)).toBe('ลด ฿5.00 × 3 = ฿15.00');
    expect(lineDiscountUnitNote(line)).toBe('฿5.00/หน่วย');
  });

  it('claimed (free) units get no per-unit discount; decimal quantity', () => {
    const claimed: CartLineInput = { unitPrice: 50, quantity: 3, claimQuantity: 1, discountType: 'baht', discountValue: 4 };
    expect(cartLineDiscount(claimed)).toBe(8); // 2 charged units x 4
    expect(cartLineTotal(claimed)).toBe(92);
    expect(checkoutLineDiscount(claimed)).toBe(58); // claimed unit 50 + 8
    expect(lineDiscountNote(claimed)).toBe('ลด ฿4.00 × 2 = ฿8.00');
    const rope: CartLineInput = { unitPrice: 15.5, quantity: 2.35, discountType: 'baht', discountValue: 1.25 };
    expect(cartLineDiscount(rope)).toBe(2.94); // 2.9375 to the satang
    expect(cartLineTotal(rope)).toBe(33.49); // 36.425 - 2.94
  });

  it('capped at the line value; never negative; entry limit = unit price', () => {
    expect(cartLineDiscount({ unitPrice: 10, quantity: 3, discountType: 'baht', discountValue: 15 })).toBe(30);
    expect(cartLineTotal({ unitPrice: 10, quantity: 3, discountType: 'baht', discountValue: 15 })).toBe(0);
    expect(cartLineDiscount({ unitPrice: 10, quantity: 3, discountType: 'baht', discountValue: -5 })).toBe(0);
    expect(cartLineDiscount({ unitPrice: 10, quantity: 2, claimQuantity: 2, discountType: 'baht', discountValue: 5 })).toBe(0);
    expect(maxLineDiscountValue({ unitPrice: 120, quantity: 3 }, 'baht')).toBe(120);
    expect(maxLineDiscountValue({ unitPrice: 120, quantity: 3 }, 'percent')).toBe(100);
    expect(maxLineDiscountValue({ unitPrice: 120, quantity: 3, claimQuantity: 1 }, 'baht_line')).toBe(240);
    expect(maxLineDiscountValue({ unitPrice: 120, quantity: 3 }, 'none')).toBeNull();
  });

  it('percent stays percent of the line (= percent of each unit)', () => {
    const line: CartLineInput = { unitPrice: 120, quantity: 3, discountType: 'percent', discountValue: 10 };
    expect(cartLineDiscount(line)).toBe(36);
    expect(cartLineTotal(line)).toBe(324);
    expect(lineDiscountNote(line)).toBe('ลด 10% = ฿36.00');
    expect(lineDiscountUnitNote(line)).toBe('10%');
  });

  it('legacy whole-line baht (bills held before the change): same total, never multiplied', () => {
    const legacy = { unitPrice: 120, quantity: 3, discountType: 'baht', discountValue: 10 } as const;
    const oldTotal = 350; // the old meaning: 360 - 10
    const m = migrateLegacyLineDiscount(legacy);
    expect(m).toEqual({ discountType: 'baht_line', discountValue: 10 }); // 10 / 3 is not a whole satang
    expect(cartLineTotal({ ...legacy, ...m })).toBe(oldTotal);
    expect(lineDiscountNote({ ...legacy, ...m })).toBe('ลดทั้งรายการ ฿10.00');
    expect(lineDiscountUnitNote({ ...legacy, ...m })).toBe('');

    // divides evenly -> per unit, same total
    const even = { unitPrice: 120, quantity: 3, discountType: 'baht', discountValue: 30 } as const;
    expect(migrateLegacyLineDiscount(even)).toEqual({ discountType: 'baht', discountValue: 10 });
    expect(cartLineTotal({ ...even, ...migrateLegacyLineDiscount(even) })).toBe(330);
    // claimed units: divided by the charged quantity only
    const claim = { unitPrice: 50, quantity: 3, claimQuantity: 1, discountType: 'baht', discountValue: 8 } as const;
    expect(migrateLegacyLineDiscount(claim)).toEqual({ discountType: 'baht', discountValue: 4 });
    expect(cartLineTotal({ ...claim, ...migrateLegacyLineDiscount(claim) })).toBe(92);
    // everything claimed: kept as a whole-line value (no charged unit to divide by)
    expect(migrateLegacyLineDiscount({ quantity: 2, claimQuantity: 2, discountType: 'baht', discountValue: 5 })).toEqual({ discountType: 'baht_line', discountValue: 5 });
    // decimal quantity 2.5 m, 5 off the line -> 2 per metre
    expect(migrateLegacyLineDiscount({ quantity: 2.5, discountType: 'baht', discountValue: 5 })).toEqual({ discountType: 'baht', discountValue: 2 });
    // other kinds are untouched; empty values are dropped
    expect(migrateLegacyLineDiscount({ quantity: 3, discountType: 'percent', discountValue: 10 })).toEqual({ discountType: 'percent', discountValue: 10 });
    expect(migrateLegacyLineDiscount({ quantity: 3, discountType: 'baht', discountValue: 0 })).toEqual({ discountType: 'none', discountValue: 0 });
    expect(migrateLegacyLineDiscount({ quantity: 3, discountType: 'weird', discountValue: 9 })).toEqual({ discountType: 'none', discountValue: 0 });
  });

  it('every legacy conversion keeps the old line total (brute force over prices, quantities, values)', () => {
    const oldLineTotal = (price: number, qty: number, claim: number, value: number) => {
      const q = Math.max(0, qty - claim);
      const before = Math.round((price * q + Number.EPSILON) * 100) / 100;
      return Math.max(0, Math.round((price * q - Math.min(value, before) + Number.EPSILON) * 100) / 100);
    };
    for (const price of [0.5, 9.99, 25, 120, 1999.75]) {
      for (const qty of [1, 2, 3, 7, 2.5, 12]) {
        for (const claim of [0, 1]) {
          for (const value of [0.01, 1, 5, 10, 33.33, 100, 999]) {
            const legacy = { unitPrice: price, quantity: qty, claimQuantity: claim, discountType: 'baht', discountValue: value };
            const m = migrateLegacyLineDiscount(legacy);
            expect(cartLineTotal({ ...legacy, ...m })).toBe(oldLineTotal(price, qty, claim, value));
          }
        }
      }
    }
  });
});

describe('stored per-unit line discount (reprints, docs/pos-line-discount-per-unit.md)', () => {
  const sent = (l: CartLineInput) => ({ ...l, discountAmount: checkoutLineDiscount(l) });
  it('keeps a per-unit baht / percent discount that gives back the stored total', () => {
    expect(recordedLineDiscount(sent({ unitPrice: 120, quantity: 3, discountType: 'baht', discountValue: 5 }))).toEqual({ type: 'baht', value: 5 });
    expect(recordedLineDiscount(sent({ unitPrice: 122, quantity: 2, discountType: 'percent', discountValue: 10 }))).toEqual({ type: 'percent', value: 10 });
    expect(recordedLineDiscount(sent({ unitPrice: 9.99, quantity: 1.5, discountType: 'baht', discountValue: 0.33 }))).toEqual({ type: 'baht', value: 0.33 });
    // claimed units are part of the sent discount and get no per-unit discount
    expect(recordedLineDiscount(sent({ unitPrice: 100, quantity: 3, claimQuantity: 1, discountType: 'baht', discountValue: 5 }))).toEqual({ type: 'baht', value: 5 });
    // decimal strings (a Decimal column read back) are accepted
    expect(recordedLineDiscount({ unitPrice: 120, quantity: 3, discountAmount: 15, discountType: 'baht', discountValue: '5.00' })).toEqual({ type: 'baht', value: 5 });
  });
  it('drops what does not match the total, legacy kinds, missing values and out-of-range values', () => {
    expect(recordedLineDiscount({ unitPrice: 120, quantity: 3, discountAmount: 10, discountType: 'baht', discountValue: 5 })).toBeNull();
    expect(recordedLineDiscount({ unitPrice: 120, quantity: 3, discountAmount: 15 })).toBeNull();
    expect(recordedLineDiscount(sent({ unitPrice: 120, quantity: 3, discountType: 'baht_line', discountValue: 10 }))).toBeNull();
    expect(recordedLineDiscount({ unitPrice: 120, quantity: 3, discountAmount: 360, discountType: 'baht', discountValue: 130 })).toBeNull();
    expect(recordedLineDiscount({ unitPrice: 120, quantity: 1, discountAmount: 120, discountType: 'percent', discountValue: 101 })).toBeNull();
    expect(recordedLineDiscount({ unitPrice: 120, quantity: 3, discountAmount: 15.015, discountType: 'baht', discountValue: 5.005 })).toBeNull();
    expect(recordedLineDiscount({ unitPrice: 120, quantity: 3, discountAmount: 0, discountType: 'baht', discountValue: 0 })).toBeNull();
    expect(recordedLineDiscount({ unitPrice: 120, quantity: 3, discountAmount: 15, discountType: 'baht', discountValue: 'abc' })).toBeNull();
    expect(recordedLineDiscount({ unitPrice: 120, quantity: 3, discountAmount: 15, discountType: 'baht', discountValue: { v: 5 } })).toBeNull();
  });
  it('prints "฿5.00/หน่วย" / "10%", nothing for old bills', () => {
    expect(recordedLineDiscountNote({ type: 'baht', value: '5.00' })).toBe('฿5.00/หน่วย');
    expect(recordedLineDiscountNote({ type: 'percent', value: 12.5 })).toBe('12.5%');
    expect(recordedLineDiscountNote({ type: null, value: null })).toBe('');
    expect(recordedLineDiscountNote(null)).toBe('');
    expect(recordedLineDiscountNote({ type: 'baht_line', value: 10 })).toBe('');
  });
});
