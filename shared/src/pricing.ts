import { round2, roundSatang } from './money';
import { subQty } from './qty';

/**
 * POS bill pricing: the cart preview (frontend/src/lib/store/cart-store.ts) and the checkout that
 * stores and charges the bill (backend/src/orders/orders.service.ts) both use these functions, so
 * the total the cashier sees is the total the server accepts.
 *
 * Prices are VAT-inclusive. Order of the bill:
 *   line = round(price x (qty - claimed qty) - line discount)
 *   line discount (docs/pos-line-discount-per-unit.md, owner 2026-12-02):
 *     baht      = baht off EACH charged unit: value x (qty - claimed qty), capped at the line value
 *     percent   = percent of the line (the same as percent of each unit)
 *     baht_line = LEGACY only (lines stored before 2026-12-02 whose value could not be turned into a
 *                 whole-satang per-unit amount): baht off the whole line, capped at the line value
 *   subtotal = round(sum of lines)
 *   discount = bill discount + points discount + claim credit (never above the subtotal), rounded
 *   total = round(subtotal - discount)
 *   VAT inside the total = round(total x rate / (100 + rate)) when the store charges VAT
 */
export type DiscountKind = 'none' | 'baht' | 'percent' | 'baht_line';

export interface CartLineInput {
  /** price per unit as charged (custom price or the original price) */
  unitPrice: number;
  quantity: number;
  /** units of this line that are a claim replacement (not charged) */
  claimQuantity?: number | null;
  discountType?: DiscountKind | string | null;
  discountValue?: number | null;
  /**
   * false = the line carries no VAT (a product flagged non-VAT on this device). Products have no
   * such flag in the database, so for the server every line is a VAT line (the default).
   */
  hasVat?: boolean;
}

/** Quantity that is charged: quantity minus the claim-replacement units, never negative. */
export function chargeableQty(line: Pick<CartLineInput, 'quantity' | 'claimQuantity'>): number {
  return Math.max(0, subQty(line.quantity, line.claimQuantity || 0));
}

/**
 * Line discount in baht. A baht discount is per charged unit (value x chargeable qty, to the satang), a legacy
 * `baht_line` discount is for the whole line; both are capped at the line value. Percent is not rounded.
 */
export function cartLineDiscount(line: CartLineInput): number {
  const qty = chargeableQty(line);
  const lineBefore = roundSatang(line.unitPrice * qty);
  const value = Math.max(0, Number(line.discountValue) || 0);
  if (line.discountType === 'baht') return Math.min(roundSatang(value * qty), lineBefore);
  if (line.discountType === 'baht_line') return Math.min(value, lineBefore);
  if (line.discountType === 'percent') return lineBefore * (value / 100);
  return 0;
}

/**
 * Largest discount value an entry point accepts for a line: percent 100, baht per unit = the unit price,
 * legacy whole-line baht = the line value. Returns null for no discount.
 */
export function maxLineDiscountValue(line: Pick<CartLineInput, 'unitPrice' | 'quantity' | 'claimQuantity'>, type: DiscountKind | string): number | null {
  if (type === 'percent') return 100;
  if (type === 'baht') return Math.max(0, Number(line.unitPrice) || 0);
  if (type === 'baht_line') return roundSatang(Math.max(0, Number(line.unitPrice) || 0) * chargeableQty(line));
  return null;
}

const fmt2 = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQty = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 3 });

/**
 * Thai display text of a line discount for the cart, receipts and the delivery note:
 * "ลด ฿5.00 × 3 = ฿15.00", "ลด 10% = ฿36.00", "ลดทั้งรายการ ฿10.00". Empty when the line has no discount.
 */
export function lineDiscountNote(line: CartLineInput): string {
  const amount = cartLineDiscount(line);
  const value = Number(line.discountValue) || 0;
  if (!(value > 0) || !(amount > 0)) return '';
  if (line.discountType === 'baht') return `ลด ฿${fmt2(value)} × ${fmtQty(chargeableQty(line))} = ฿${fmt2(amount)}`;
  if (line.discountType === 'percent') return `ลด ${fmtQty(value)}% = ฿${fmt2(roundSatang(amount))}`;
  if (line.discountType === 'baht_line') return `ลดทั้งรายการ ฿${fmt2(amount)}`;
  return '';
}

/** Short per-unit note for printed lines ("฿5.00/หน่วย", "10%"); empty for no / legacy whole-line discounts. */
export function lineDiscountUnitNote(line: CartLineInput): string {
  const value = Number(line.discountValue) || 0;
  if (!(value > 0) || !(cartLineDiscount(line) > 0)) return '';
  if (line.discountType === 'baht') return `฿${fmt2(value)}/หน่วย`;
  if (line.discountType === 'percent') return `${fmtQty(value)}%`;
  return '';
}

/**
 * A cart line stored before 2026-12-02 (no `discountPerUnit` marker) whose baht discount meant "off the whole
 * line": turned into the per-unit meaning when value / chargeable qty is a whole satang amount that gives back
 * exactly the same discount, otherwise kept as an explicit legacy `baht_line` discount. The line's total never
 * changes. Lines without a baht discount are returned as they are.
 */
export function migrateLegacyLineDiscount(line: Pick<CartLineInput, 'quantity' | 'claimQuantity' | 'discountType' | 'discountValue'>): { discountType: DiscountKind; discountValue: number } {
  const type = line.discountType === 'baht' || line.discountType === 'percent' || line.discountType === 'baht_line' ? line.discountType : 'none';
  const value = Math.max(0, Number(line.discountValue) || 0);
  if (type !== 'baht') return { discountType: type, discountValue: type === 'none' ? 0 : value };
  if (!(value > 0)) return { discountType: 'none', discountValue: 0 };
  const qty = chargeableQty(line);
  if (qty > 0) {
    const perUnit = roundSatang(value / qty);
    if (perUnit > 0 && Math.abs(roundSatang(perUnit * qty) - value) < 1e-9) return { discountType: 'baht', discountValue: perUnit };
  }
  return { discountType: 'baht_line', discountValue: value };
}

/** Line amount to the satang, the same rounding the server stores: round(qty x price - discount). */
export function cartLineTotal(line: CartLineInput): number {
  return Math.max(0, roundSatang(line.unitPrice * chargeableQty(line) - cartLineDiscount(line)));
}

/**
 * What the checkout payload carries for a line: unit price and the discount that makes
 * quantity x unitPrice - discountAmount equal the line total (claimed units count as discount).
 */
export function checkoutLineDiscount(line: CartLineInput): number {
  return Math.max(0, line.quantity * line.unitPrice - cartLineTotal(line));
}

/** Bill-level (ท้ายบิล) discount on the subtotal: baht capped at the subtotal, percent of it. */
export function billDiscountAmount(subtotal: number, type: DiscountKind | string | null | undefined, value: number | null | undefined): number {
  const v = Number(value) || 0;
  if (type === 'baht' || type === 'baht_line') return Math.min(v, subtotal);
  if (type === 'percent') return subtotal * (v / 100);
  return 0;
}

/** VAT contained in a VAT-inclusive amount; 0 when the rate is 0 (store does not charge VAT). */
export function vatIncluded(amount: number, vatRate: number): number {
  return vatRate > 0 ? round2((amount * vatRate) / (100 + vatRate)) : 0;
}

/** Store VAT rate as stored in settings (7 when missing / invalid). */
export function normVatRate(rate: unknown): number {
  const n = Number(rate);
  return rate !== null && rate !== undefined && rate !== '' && Number.isFinite(n) && n >= 0 ? n : 7;
}

/** Line amounts as stored by the checkout (see lineAmounts). */
export interface StoredLineAmounts {
  storedUnitPrice: number;
  total: number;
  storedDiscount: number;
}

/**
 * Line amounts stored by the checkout. The line total is computed from the price the cashier saw
 * (possibly with more than 2 decimals after a % discount) so it matches the payment, while the
 * stored unit price is rounded UP to the cent and the difference goes into the stored line
 * discount, so that quantity * unitPrice - discountAmount === total holds exactly for every row.
 */
export function lineAmounts(quantity: number, unitPrice: number, lineDiscount: number): StoredLineAmounts {
  const cents = Math.round(unitPrice * 100 * 10000) / 10000; // drop float noise below 1/10000 cent
  const storedUnitPrice = Math.ceil(cents - 1e-6) / 100;
  const total = roundSatang(quantity * unitPrice - lineDiscount);
  const storedDiscount = Math.max(0, roundSatang(quantity * storedUnitPrice - total));
  return { storedUnitPrice, total, storedDiscount };
}

/**
 * Bill totals from the stored line totals and the requested discount, exactly as the checkout
 * stores them. `vatRate` = 0 when the store does not charge VAT.
 */
export function billTotals(lineTotals: number[], discountAmount: number, vatRate: number) {
  const subtotal = roundSatang(lineTotals.reduce((s, t) => s + t, 0));
  const discount = roundSatang(Number(discountAmount) || 0);
  const totalAmount = round2(subtotal - discount);
  return { subtotal, discountAmount: discount, totalAmount, vatAmount: vatIncluded(totalAmount, vatRate) };
}

export interface CartTotalsInput {
  lines: CartLineInput[];
  billDiscountType?: DiscountKind | string | null;
  billDiscountValue?: number | null;
  /** baht value of the redeemed points (capped at what is left after the bill discount) */
  pointsDiscount?: number | null;
  /** claim credit (STORE_DISCOUNT claims), capped at what is left after bill + points */
  claimDiscount?: number | null;
  /** 0 when the store does not charge VAT */
  vatRate?: number;
}

/** Everything the POS shows for a cart, computed the way the checkout will store it. */
export function cartTotals(input: CartTotalsInput) {
  const lineTotals = input.lines.map(cartLineTotal);
  const rawSubtotal = lineTotals.reduce((s, t) => s + t, 0);
  const subtotal = roundSatang(rawSubtotal);
  const bill = billDiscountAmount(subtotal, input.billDiscountType, input.billDiscountValue);
  const points = Math.min(Number(input.pointsDiscount) || 0, Math.max(0, subtotal - bill));
  const claim = Math.min(Number(input.claimDiscount) || 0, Math.max(0, subtotal - bill - points));
  // the payload's discountAmount (bill + points + claim, never above the subtotal)
  const requestedDiscount = Math.min(bill + points + claim, subtotal);
  const vatRate = Number(input.vatRate) || 0;
  const totals = billTotals(lineTotals, requestedDiscount, vatRate);
  let vatAmount = totals.vatAmount;
  if (vatRate > 0 && input.lines.some((l) => l.hasVat === false)) {
    // only the VAT lines' share of the total (after the bill-level discounts) carries VAT
    const vatable = lineTotals.reduce((s, t, i) => s + (input.lines[i].hasVat === false ? 0 : t), 0);
    vatAmount = subtotal > 0 ? vatIncluded((vatable * Math.max(0, totals.totalAmount)) / subtotal, vatRate) : 0;
  }
  return {
    lineTotals,
    subtotal: totals.subtotal,
    billDiscountAmount: bill,
    pointsDiscountAmount: points,
    claimDiscountAmount: claim,
    requestedDiscount,
    discountAmount: totals.discountAmount,
    totalAmount: Math.max(0, totals.totalAmount),
    vatAmount,
  };
}

/** Loyalty points earned on a bill: one block of `units` per full `rateBaht` spent. */
export function earnedPoints(totalAmount: number, rateBaht: number, units: number): number {
  if (!(totalAmount > 0) || !(rateBaht > 0)) return 0;
  return Math.floor(totalAmount / rateBaht) * units;
}
