/**
 * Online shop (LINE LIFF) rules shared by the server (order prices, delivery fee) and the screens
 * (shop page, back-office online orders). Pure functions, no dependencies. docs/online-shop.md.
 */
import { round2, roundSatang } from './money';
import { cartLineDiscount, cartLineTotal, type CartLineInput } from './pricing';
import { pickLevelPrice, productUnitPrices, type PriceLevel } from './price-level';

export { PRICE_LEVELS, DEFAULT_LEVEL_NAMES, normalizeLevel, levelNames } from './price-level';
export type { PriceLevel } from './price-level';

type Money = number | string | null | undefined | { toString(): string };

export interface ShopProductPrices {
  basePrice: Money;
  priceLevel1?: Money;
  priceLevel2?: Money;
  priceLevel3?: Money;
  priceLevel4?: Money;
  priceLevel5?: Money;
  /** base unit name (ชิ้น) */
  unit?: string | null;
}

export interface ShopPackPrices {
  id: string;
  name: string;
  /** how many of the previous unit make one of this unit (packaging units in sort order) */
  qtyPerPrev: number;
  priceLevel1?: Money;
  priceLevel2?: Money;
  priceLevel3?: Money;
  priceLevel4?: Money;
  priceLevel5?: Money;
}

export interface ShopUnitOption {
  /** packaging unit id; null = base unit */
  id: string | null;
  name: string;
  /** base units in one of this unit */
  factor: number;
  price: number;
  /**
   * true when `price` is the price of the requested level; false when the level has no price for this unit and
   * another level's price is used (shared pickLevelPrice). Always true at level 1. Display only (the shop says
   * "ราคาปลีก · สินค้านี้ยังไม่มี<ชื่อระดับ>" to a member, docs/bugfix-member-price.md).
   */
  atLevel: boolean;
}

/**
 * Units a customer can order and their price at `level`: the shared price-level rule (shared/src/price-level.ts,
 * the same one the POS and the checkout use). Units without any price are left out. Packs of size 1 are skipped.
 */
export function shopUnits(product: ShopProductPrices, packs: ShopPackPrices[], level: PriceLevel): ShopUnitOption[] {
  const out: ShopUnitOption[] = [];
  for (const u of productUnitPrices(product, packs)) {
    if (u.packIndex >= 0 && u.factor === 1) continue; // same size as the base unit
    const pick = pickLevelPrice(u.candidates, level);
    if (!pick) continue;
    out.push({ id: u.id, name: u.packIndex < 0 ? product.unit || 'ชิ้น' : u.name || 'หน่วย', factor: u.factor, price: pick.price, atLevel: level === 1 || pick.level === level });
  }
  return out;
}

export type Fulfillment = 'PICKUP' | 'DELIVERY';

/** Delivery fee typed by staff / stored on a customer: null = not set; throws message on bad input. */
export function parseDeliveryFee(raw: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (typeof raw === 'boolean' || !Number.isFinite(n) || n < 0 || n > 10000) return { ok: false, error: 'ค่าส่งต้องเป็นตัวเลข 0 - 10,000 บาท' };
  if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return { ok: false, error: 'ค่าส่งมีทศนิยมได้ไม่เกิน 2 ตำแหน่ง' };
  return { ok: true, value: round2(n) };
}

/**
 * Fee of a new order: pickup = 0; delivery = the linked member's fee (customers.profile.deliveryFee),
 * null when unknown (guest / member without a fee) -> "ร้านจะแจ้งค่าส่ง", staff sets it when accepting.
 */
export function deliveryFeeFor(fulfillment: Fulfillment, memberFee: unknown): number | null {
  if (fulfillment === 'PICKUP') return 0;
  const f = parseDeliveryFee(memberFee);
  return f.ok ? f.value : null;
}

export interface OnlineLine {
  quantity: number;
  unitPrice: number;
  /**
   * Line discount of a staff-priced line (quotations, back-office orders, order edits; owner 2026-12-14), the POS
   * rule (docs/pos-line-discount-per-unit.md): 'baht' = baht off EACH unit, 'percent' = percent of the line.
   * null / absent = no discount (every order placed from the LINE shop).
   */
  discountType?: string | null;
  discountValue?: number | string | null;
}

export type OrderLineDiscountType = 'baht' | 'percent';

const orderDiscountInput = (l: OnlineLine): CartLineInput => ({
  unitPrice: Number(l.unitPrice) || 0,
  quantity: Number(l.quantity) || 0,
  discountType: l.discountType === 'baht' || l.discountType === 'percent' ? l.discountType : 'none',
  discountValue: Number(l.discountValue) || 0,
});

/** Baht taken off the line by its discount (0 without one), to the satang. */
export function onlineLineDiscount(l: OnlineLine): number {
  if (l.discountType !== 'baht' && l.discountType !== 'percent') return 0;
  return roundSatang(cartLineDiscount(orderDiscountInput(l)));
}

/** Line amount: qty x price, minus the line discount (the same rounding as the POS cart). */
export function onlineLineTotal(l: OnlineLine): number {
  if (l.discountType !== 'baht' && l.discountType !== 'percent') return round2(Number(l.quantity) * Number(l.unitPrice));
  return cartLineTotal(orderDiscountInput(l));
}

/**
 * Checked line discount of a staff-priced line: `{ type, value }` (null = no discount) or a Thai error. Baht per unit
 * up to the unit price, percent up to 100, at most 2 decimals; 0 = no discount. Used by the server for every line it
 * stores and by the editor before saving.
 */
export function checkOrderLineDiscount(rawType: unknown, rawValue: unknown, unitPrice: number):
  { ok: true; type: OrderLineDiscountType | null; value: number | null } | { ok: false; error: string } {
  if (rawType === null || rawType === undefined || rawType === '' || rawType === 'none') return { ok: true, type: null, value: null };
  if (rawType !== 'baht' && rawType !== 'percent') return { ok: false, error: 'ชนิดส่วนลดไม่ถูกต้อง' };
  const v = typeof rawValue === 'number' ? rawValue : Number(String(rawValue ?? '').trim());
  if (!Number.isFinite(v) || v < 0) return { ok: false, error: 'ส่วนลดต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป' };
  if (Math.abs(v * 100 - Math.round(v * 100)) > 1e-6) return { ok: false, error: 'ส่วนลดมีทศนิยมได้ไม่เกิน 2 ตำแหน่ง' };
  if (v === 0) return { ok: true, type: null, value: null };
  if (rawType === 'percent' && v > 100) return { ok: false, error: 'ส่วนลดเปอร์เซ็นต์ต้องไม่เกิน 100%' };
  if (rawType === 'baht' && v > (Number(unitPrice) || 0) + 1e-9) return { ok: false, error: 'ส่วนลดต่อหน่วยมากกว่าราคาต่อหน่วย' };
  return { ok: true, type: rawType, value: round2(v) };
}

/**
 * The editor's discount cell: "5" = 5 baht off each unit, "5%" = 5 percent, "" = none (the PO grid's way of typing).
 * null = not a discount.
 */
export function parseOrderLineDiscountText(text: string): { type: OrderLineDiscountType | null; value: number | null } | null {
  const t = String(text ?? '').replace(/[,\s฿]/g, '').replace(/บาท$/, '');
  if (t === '') return { type: null, value: null };
  const m = /^(\d+(?:\.\d{0,2})?|\.\d{1,2})(%)?$/.exec(t);
  if (!m) return null;
  const v = Number(m[1]);
  if (!Number.isFinite(v)) return null;
  if (v === 0) return { type: null, value: null };
  return { type: m[2] ? 'percent' : 'baht', value: round2(v) };
}

/** Text of a stored line discount for the editor's cell / documents: "5", "5%", "" (none). */
export function orderLineDiscountText(type: unknown, value: unknown): string {
  const v = Number(value) || 0;
  if (!(v > 0) || (type !== 'baht' && type !== 'percent')) return '';
  return `${round2(v)}${type === 'percent' ? '%' : ''}`;
}

/** Order totals; the grand total leaves out a fee the shop has not told yet (feePending). */
export function onlineOrderTotals(lines: OnlineLine[], deliveryFee: number | null) {
  const subtotal = round2(lines.reduce((s, l) => s + onlineLineTotal(l), 0));
  const fee = deliveryFee === null || deliveryFee === undefined ? null : round2(Number(deliveryFee));
  return { subtotal, deliveryFee: fee, feePending: fee === null, total: round2(subtotal + (fee ?? 0)) };
}

/** Limits of one order placed from the shop page (checked by the server). */
export const ONLINE_LIMITS = {
  maxLines: 60,
  maxQtyPerLine: 9999,
  maxTotal: 500_000,
  /** orders still waiting for the shop (ใหม่) per LINE account */
  maxOpenOrders: 5,
  nameMax: 80,
  addressMax: 400,
  noteMax: 300,
  /** customer's note on one cart line (owner 2026-12-22, docs/online-shop-line-note.md) */
  lineNoteMax: 120,
} as const;

/**
 * A cart line's note from the customer ("ขอสีเข้ม", "ตัดยาว 2 ม.", …): one line of text, spaces collapsed, at most
 * ONLINE_LIMITS.lineNoteMax characters; '' when there is none.
 */
export function cleanLineNote(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return Array.from(raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, ONLINE_LIMITS.lineNoteMax).join('').trim();
}

/** Notes of cart lines merged into one order line (same product and unit): each different note once, joined with " / ". */
export function mergeLineNotes(notes: string[]): string {
  const out: string[] = [];
  for (const n of notes.map(cleanLineNote)) if (n && !out.includes(n)) out.push(n);
  return cleanLineNote(out.join(' / '));
}

export type OnlineOrderStatus = 'NEW' | 'ACCEPTED' | 'PREPARING' | 'READY' | 'DELIVERING' | 'DONE' | 'CANCELLED';

/** Accepted and not closed: can be opened as a POS bill and paid (by any cashier; the claim lock is for picking only). */
export const ONLINE_PAYABLE_STATUSES: readonly OnlineOrderStatus[] = ['ACCEPTED', 'PREPARING', 'READY', 'DELIVERING'];
/** Open orders (staff list "open", claimable). */
export const ONLINE_OPEN_STATUSES: readonly OnlineOrderStatus[] = ['NEW', ...ONLINE_PAYABLE_STATUSES];
/** Statuses from which "จัดของเสร็จ" (mark picked) is allowed. */
export const ONLINE_PICKABLE_STATUSES: readonly OnlineOrderStatus[] = ['ACCEPTED', 'PREPARING'];

export const ONLINE_STATUS_LABELS: Record<OnlineOrderStatus, string> = {
  NEW: 'ใหม่',
  ACCEPTED: 'รับแล้ว',
  PREPARING: 'กำลังเตรียมของ',
  READY: 'จัดเสร็จ รอรับเงิน/รอส่ง',
  DELIVERING: 'กำลังไปส่ง',
  DONE: 'เสร็จแล้ว',
  CANCELLED: 'ยกเลิก',
};

/** What the customer sees for each status (plain words). */
export const ONLINE_STATUS_CUSTOMER: Record<OnlineOrderStatus, string> = {
  NEW: 'ร้านได้รับออเดอร์แล้ว รอร้านยืนยัน',
  ACCEPTED: 'ร้านยืนยันแล้ว',
  PREPARING: 'ร้านกำลังจัดของ',
  READY: 'จัดของเสร็จแล้ว',
  DELIVERING: 'กำลังนำของไปส่ง',
  DONE: 'เรียบร้อยแล้ว',
  CANCELLED: 'ยกเลิกแล้ว',
};

/**
 * Status changes staff may make with the status buttons (accept / reject have their own actions). Since 2027-01-02
 * (owner: "เอาสถานะออก มีแค่รับออเดอร์ หลังจากนั้นรอรับชำระเลย"; docs/online-orders-accept-then-pay.md) the flow is
 * NEW -> ACCEPTED (รอรับชำระ) -> DONE, closed by the POS payment; staff may also close it by hand (ปิดออเดอร์, the
 * server asks before closing an unpaid one) or cancel it. Orders still in the old steps (PREPARING / READY /
 * DELIVERING) get the same two.
 */
export function nextStatuses(status: OnlineOrderStatus, _fulfillment: Fulfillment): OnlineOrderStatus[] {
  switch (status) {
    case 'ACCEPTED':
    case 'PREPARING':
    case 'READY':
    case 'DELIVERING':
      return ['DONE', 'CANCELLED'];
    default:
      return [];
  }
}

/** Thai mobile / phone typed by a customer -> digits only (9-10 digits starting with 0), else null. */
export function normalizeThaiPhone(raw: unknown): string | null {
  let d = String(raw ?? '').replace(/[\s\-().]/g, '');
  if (d.startsWith('+66')) d = '0' + d.slice(3);
  else if (d.startsWith('66') && d.length === 11) d = '0' + d.slice(2);
  return /^0\d{8,9}$/.test(d) ? d : null;
}
