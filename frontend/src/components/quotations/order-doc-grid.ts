// Pure model of the ใบเสนอราคา / บิลสั่งของ entry grid (docs/quotations-and-picking-check.md): the PO grid's way of
// typing (docs/po-grid-entry.md) with selling prices at the customer's level and a line discount. Units and prices
// come from shared shopUnits (the server prices the same way); the discount rule is shared/src/online-shop.ts.
import {
  checkOrderLineDiscount,
  onlineLineDiscount,
  onlineLineTotal,
  orderLineDiscountText,
  parseOrderLineDiscountText,
  shopUnits,
  type OnlineLine,
  type ShopPackPrices,
  type ShopUnitOption,
} from '@shared/online-shop';
import type { LevelPricedPack, PriceLevel } from '@shared/price-level';

/** A product as the grid needs it: a GET /products/page row (level prices, packs, barcodes, stock). */
export interface DocProduct {
  id: string;
  name: string;
  sku: string;
  unit?: string | null;
  stock?: number | string | null;
  costPrice?: number | string | null;
  basePrice?: number | string | null;
  priceLevel1?: number | string | null;
  priceLevel2?: number | string | null;
  priceLevel3?: number | string | null;
  priceLevel4?: number | string | null;
  priceLevel5?: number | string | null;
  isActive?: boolean;
  isService?: boolean;
  barcodes?: Array<string | { barcode?: string | null }>;
  packagingUnits?: Array<LevelPricedPack & { id?: string | null; name?: string | null; qtyPerPrev?: number | string | null; barcode?: string | null }>;
}

export interface DocUnit { id: string | null; name: string; factor: number; price: number | null }

export interface DocRow {
  key: string;
  /** stored line id */
  id?: string;
  /** full product data (search / exact code / loaded for a stored line); null on a stored line until loaded */
  product: DocProduct | null;
  productId: string | null;
  /** SKU and name of the chosen product (a stored line keeps them while its product is not loaded) */
  sku: string;
  productName: string;
  /** text of the code cell */
  code: string;
  /** text of the name cell while no product is chosen */
  name: string;
  qty: string;
  unitId: string | null;
  unitName: string;
  factor: number;
  price: string;
  /** the price was typed (a level change does not overwrite it) */
  priceEdited: boolean;
  /** "5" = 5 baht off each unit, "5%" = 5 percent, "" = none */
  discount: string;
  /** false = the product was closed / deleted after the line was written */
  active: boolean;
}

export const DOC_COLS = ['code', 'name', 'qty', 'unit', 'price', 'discount'] as const;
export type DocCol = (typeof DOC_COLS)[number];

let seq = 0;
export const newDocRowKey = () => `d${Date.now().toString(36)}${(seq++).toString(36)}`;

export function blankDocRow(): DocRow {
  return {
    key: newDocRowKey(), product: null, productId: null, sku: '', productName: '', code: '', name: '', qty: '',
    unitId: null, unitName: '', factor: 1, price: '', priceEdited: false, discount: '', active: true,
  };
}

export const hasProduct = (r: DocRow) => !!r.productId;
export const isBlankDocRow = (r: DocRow) => !r.productId && !r.code.trim() && !r.name.trim();

/** Always exactly one empty row at the bottom for the next item. */
export function withBlankDocRow(rows: DocRow[]): DocRow[] {
  let end = rows.length;
  while (end > 0 && isBlankDocRow(rows[end - 1])) end--;
  return [...rows.slice(0, end), end < rows.length ? rows[end] : blankDocRow()];
}

const money = (n: number) => String(Math.round(n * 100) / 100);

export const docNum = (s: string | number | null | undefined) => {
  const t = String(s ?? '').replace(/[,\s฿]/g, '');
  if (t === '') return NaN;
  return Number(t);
};

/** Units the shop sells of a product at a level, with their price (the server's staffLines prices the same way). */
export function docUnits(p: DocProduct, level: PriceLevel): DocUnit[] {
  return shopUnits({ ...p, basePrice: p.basePrice ?? null }, (p.packagingUnits || []) as ShopPackPrices[], level).map((u: ShopUnitOption) => ({ id: u.id, name: u.name, factor: u.factor, price: u.price }));
}

/** Units a row can choose: its product's units, or only its stored unit while the product is not loaded. */
export function rowDocUnits(r: DocRow, level: PriceLevel): DocUnit[] {
  const list = r.product ? docUnits(r.product, level) : [];
  if (r.productId && !list.some((u) => u.id === r.unitId)) list.push({ id: r.unitId, name: r.unitName, factor: r.factor, price: null });
  return list;
}

/** Why a product cannot go on a quotation / order (the server's rule), or null. */
export function docProductBlock(p: DocProduct, level: PriceLevel = 1): string | null {
  if (p.isActive === false) return 'ปิดขายแล้ว';
  if (p.isService) return 'สินค้าบริการ — ใส่ในบิลไม่ได้';
  if (!docUnits(p, level).length) return 'สินค้านี้ยังไม่ได้ตั้งราคา';
  return null;
}

/** Exact code: SKU (any case) or barcode = the base unit, a pack barcode = that pack; null = not this product. */
export function exactDocUnit(p: DocProduct, code: string, level: PriceLevel): DocUnit | null {
  const c = code.trim();
  if (!c) return null;
  const units = docUnits(p, level);
  const pack = (p.packagingUnits || []).find((u) => u.barcode && u.barcode === c);
  if (pack) return units.find((u) => u.id === (pack.id ?? null)) ?? null;
  const base = units.find((u) => u.id === null) ?? null;
  if ((p.sku || '').toLowerCase() === c.toLowerCase()) return base;
  const bcs = (p.barcodes || []).map((b) => (typeof b === 'string' ? b : b?.barcode || ''));
  return bcs.includes(c) ? base : null;
}

/** The row as the shared line rule reads it (a row without a product counts as nothing). */
export function docRowLine(r: DocRow): OnlineLine {
  const d = parseOrderLineDiscountText(r.discount);
  return {
    quantity: r.productId ? Math.max(0, docNum(r.qty) || 0) : 0,
    unitPrice: Math.max(0, docNum(r.price) || 0),
    discountType: d?.type ?? null,
    discountValue: d?.value ?? null,
  };
}

export const docRowTotal = (r: DocRow) => (r.productId ? onlineLineTotal(docRowLine(r)) : 0);
export const docRowDiscount = (r: DocRow) => (r.productId ? onlineLineDiscount(docRowLine(r)) : 0);

/** What is wrong with a row (Thai), or null. Whole quantities only (the server's rule for these documents). */
export function docRowError(r: DocRow): { col: DocCol; message: string } | null {
  if (!r.productId) return r.code.trim() || r.name.trim() ? { col: r.name.trim() && !r.code.trim() ? 'name' : 'code', message: 'ยังไม่ได้เลือกสินค้า (กด Enter เพื่อค้นหา)' } : null;
  const q = docNum(r.qty);
  if (!Number.isFinite(q) || q < 1 || !Number.isInteger(q)) return { col: 'qty', message: 'จำนวนต้องเป็นจำนวนเต็มตั้งแต่ 1 ขึ้นไป' };
  if (q > 9999) return { col: 'qty', message: 'จำนวนต่อรายการได้ไม่เกิน 9,999' };
  const p = docNum(r.price);
  if (!Number.isFinite(p) || p < 0 || p > 1_000_000 || Math.abs(p * 100 - Math.round(p * 100)) > 1e-6) return { col: 'price', message: 'ราคาต่อหน่วยไม่ถูกต้อง' };
  const d = parseOrderLineDiscountText(r.discount);
  if (!d) return { col: 'discount', message: 'ส่วนลดไม่ถูกต้อง (เช่น 5 = ลด 5 บาทต่อหน่วย, 5% = ลด 5%)' };
  const c = checkOrderLineDiscount(d.type, d.value, p);
  if (!c.ok) return { col: 'discount', message: c.error };
  return null;
}

/** The cells Enter visits in a row: code, name (only while no product), qty, unit, price, discount. */
export function docRowCells(r: DocRow): DocCol[] {
  return DOC_COLS.filter((c) => !(c === 'name' && r.productId));
}

/** Next cell for Enter (dir 1) / Shift+Enter (dir -1); null = nowhere to go. */
export function stepDocCell(rows: DocRow[], at: { row: number; col: DocCol }, dir: 1 | -1): { row: number; col: DocCol } | null {
  const cells = docRowCells(rows[at.row]);
  let i = cells.indexOf(at.col);
  if (i < 0) i = dir === 1 ? -1 : cells.length;
  const j = i + dir;
  if (j >= 0 && j < cells.length) return { row: at.row, col: cells[j] };
  const r = at.row + dir;
  if (r < 0 || r >= rows.length) return null;
  const other = docRowCells(rows[r]);
  return { row: r, col: dir === 1 ? 'code' : other[other.length - 1] };
}

/** A row for a picked product + unit (price at the level; qty 1, or the row's qty when it already had a product). */
export function chooseDocProduct(r: DocRow, p: DocProduct, unit: DocUnit): DocRow {
  return {
    ...r,
    product: p,
    productId: p.id,
    sku: p.sku,
    productName: p.name,
    code: p.sku,
    name: '',
    qty: r.productId && r.qty ? r.qty : '1',
    unitId: unit.id,
    unitName: unit.name,
    factor: unit.factor,
    price: money(unit.price ?? 0),
    priceEdited: false,
    discount: '',
    active: true,
  };
}

/** Prices of the rows at a new level (a member was picked); typed prices stay. */
export function repriceDocRows(rows: DocRow[], level: PriceLevel): DocRow[] {
  return rows.map((r) => {
    if (!r.product || r.priceEdited) return r;
    const u = docUnits(r.product, level).find((x) => x.id === r.unitId);
    return u && u.price !== null ? { ...r, price: money(u.price) } : r;
  });
}

export interface DocLineIn {
  id?: string;
  productId: string | null;
  sku: string;
  name: string;
  unitId: string | null;
  unitName: string;
  factor: number;
  quantity: number;
  unitPrice: number;
  discountType?: string | null;
  discountValue?: number | null;
  active?: boolean;
}

/** Rows of a stored quotation / order (prices kept as stored: priceEdited). */
export function docRowsFromLines(lines: DocLineIn[]): DocRow[] {
  return lines.map((l) => ({
    key: newDocRowKey(),
    id: l.id,
    product: null,
    productId: l.productId || null,
    sku: l.sku,
    productName: l.name,
    code: l.sku,
    name: '',
    qty: String(l.quantity),
    unitId: l.unitId,
    unitName: l.unitName,
    factor: l.factor || 1,
    price: money(Number(l.unitPrice) || 0),
    priceEdited: true,
    discount: orderLineDiscountText(l.discountType, l.discountValue),
    active: l.active !== false,
  }));
}

export interface DocApiItem {
  productId: string;
  unitId: string | null;
  quantity: number;
  unitPrice: number;
  discountType: 'baht' | 'percent' | null;
  discountValue: number | null;
}

/** What is sent to the server (rows with a product). */
export function toDocApiItems(rows: DocRow[]): DocApiItem[] {
  return rows.filter((r) => r.productId).map((r) => {
    const l = docRowLine(r);
    return {
      productId: r.productId!,
      unitId: r.unitId,
      quantity: Number(l.quantity),
      unitPrice: Number(l.unitPrice),
      discountType: (l.discountType as 'baht' | 'percent' | null) ?? null,
      discountValue: l.discountValue === null || l.discountValue === undefined ? null : Number(l.discountValue),
    };
  });
}

/** Index of another row with the same product + unit (the server keeps one line per product + unit), or -1. */
export function duplicateOf(rows: DocRow[], i: number): number {
  const r = rows[i];
  if (!r?.productId) return -1;
  return rows.findIndex((x, k) => k !== i && x.productId === r.productId && x.unitId === r.unitId);
}
