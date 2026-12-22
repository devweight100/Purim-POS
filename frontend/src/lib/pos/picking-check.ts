import { convertThaiToEnBarcode } from '@/lib/thai-barcode-converter';
import { getProductPackagingUnits } from '@/lib/cart-pricing';
import { resolveScannedUnit } from '@/lib/pos/pos-scan';
import type { Product, ProductUnit } from '@/lib/types';

/**
 * เช็คของตามใบจัดของ (owner 2026-12-11, docs/quotations-and-picking-check.md): the pure rules of the check window.
 * A line is "ครบ" when the scanned base units reach its quantity x pack size, or when it is ticked by hand.
 */
export interface CheckLine {
  /** productId|unitId: stays the same while the bill is checked */
  key: string;
  productId: string;
  unitId: string | null;
  name: string;
  sku: string;
  unitName: string;
  /** base units per unit of the line */
  factor: number;
  /** quantity of the line, in its unit */
  quantity: number;
  /** base units scanned so far */
  counted: number;
  /** ticked by hand (goods without a barcode): the count is then the line's quantity */
  ticked: boolean;
  /** the count before the tick, given back when the tick is taken off (owner 2026-12-22) */
  countedBeforeTick?: number;
}

export const lineKey = (productId: string, unitId: string | null | undefined) => `${productId}|${unitId ?? ''}`;

export function needed(line: CheckLine): number {
  return Math.round(line.quantity * (line.factor || 1) * 1000) / 1000;
}

export function isDone(line: CheckLine): boolean {
  return line.ticked || line.counted >= needed(line);
}

export function isOver(line: CheckLine): boolean {
  return line.counted > needed(line);
}

/** How much more than the bill was scanned, in the line's unit (0 when not over). */
export function overBy(line: CheckLine): number {
  return Math.max(0, Math.round(((line.counted - needed(line)) / (line.factor || 1)) * 1000) / 1000);
}

/** Every line ครบ (owner 2026-12-15: then the window shows "ครบแล้ว" in the middle of the screen). */
export function allDone(lines: CheckLine[]): boolean {
  return lines.length > 0 && lines.every(isDone);
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Tick / untick by hand (owner 2026-12-22: "เวลาติ๊กถูกหน้ารายการเอง ก็ให้ขึ้นจำนวนว่าครบด้วย"): a tick fills the count up
 * to the line's quantity (a count already at or over it stays); taking the tick off gives back the count from before
 * the tick. A line that is ครบ by scans / a typed count is left as it is (its box stays checked; the count is fixed in
 * its count box or with − instead, so a click never throws scans away).
 */
export function tickLine(line: CheckLine): CheckLine {
  if (isDone(line)) {
    if (!line.ticked) return line;
    return { ...line, ticked: false, counted: line.countedBeforeTick ?? 0, countedBeforeTick: undefined };
  }
  return { ...line, ticked: true, countedBeforeTick: line.counted, counted: Math.max(line.counted, needed(line)) };
}

/**
 * The count typed by hand, in the line's unit (owner 2026-12-22: "ต้องสามารถคีย์จำนวนเองได้ เพราะบางทียิงเกิน บางทียิงไม่ได้
 * เพราะสินค้าชิ้นใหญ่"). Never below 0; it replaces the scans and the tick.
 */
export function setLineCount(line: CheckLine, qty: number): CheckLine {
  const q = Number.isFinite(qty) ? Math.max(0, qty) : 0;
  return { ...line, ticked: false, countedBeforeTick: undefined, counted: round3(q * (line.factor || 1)) };
}

/** The count of a line in its own unit (what the row shows and the count box edits). */
export function countInUnit(line: CheckLine): number {
  return round3(line.counted / (line.factor || 1));
}

/** Lines of a new bill, keeping the counts / ticks of lines that were already there (same product and unit). */
export function carryCounts(next: Omit<CheckLine, 'counted' | 'ticked'>[], prev: CheckLine[]): CheckLine[] {
  return next.map((l) => {
    const old = prev.find((p) => p.key === l.key);
    return { ...l, counted: old?.counted ?? 0, ticked: old?.ticked ?? false, countedBeforeTick: old?.countedBeforeTick };
  });
}

/** The product a scanned code is (SKU, unit / extra / pack barcode; Thai-keyboard text converted), with the unit it stands for. */
export function findScannedProduct(products: Product[], raw: string): { product: Product; unit: ProductUnit } | null {
  const code = convertThaiToEnBarcode(raw).toLowerCase().trim();
  if (!code) return null;
  const same = (v: string | null | undefined) => (v ?? '').toLowerCase().trim() === code;
  const product = products.find(
    (p) =>
      same(p.sku) ||
      p.units?.some((u) => same(u.barcode)) ||
      p.barcodes?.some((b) => same(b.barcode)) ||
      getProductPackagingUnits(p.id).some((u) => same(u.barcode)),
  );
  if (!product) return null;
  return { product, unit: resolveScannedUnit(product, code) };
}

export type ScanResult =
  | { kind: 'counted'; key: string; done: boolean; over: boolean }
  | { kind: 'not-in-bill' };

/**
 * One scan of `product` (one `unitFactor` base units). Counts on the first line of that product still short of its
 * quantity, else on its first line (which then shows "เกิน"). A product that is not on the bill: not-in-bill.
 */
export function applyScan(lines: CheckLine[], productId: string, unitFactor: number): { lines: CheckLine[]; result: ScanResult } {
  const ofProduct = lines.filter((l) => l.productId === productId);
  if (ofProduct.length === 0) return { lines, result: { kind: 'not-in-bill' } };
  const target = ofProduct.find((l) => !isDone(l)) ?? ofProduct[0];
  const add = unitFactor > 0 ? unitFactor : 1;
  const next = lines.map((l) => (l === target ? { ...l, counted: Math.round((l.counted + add) * 1000) / 1000 } : l));
  const updated = next.find((l) => l.key === target.key)!;
  return { lines: next, result: { kind: 'counted', key: target.key, done: isDone(updated), over: isOver(updated) } };
}

/** What productPhotos reads (a POS product, a back-office product row, ...). */
export interface PhotoSource {
  images?: Array<{ url?: string; dataUrl?: string; thumbUrl?: string }> | null;
  imageUrl?: string | null;
  image?: string | null;
}

/** Photos of a product for the "ดูรูป" option: catalogue photo URLs (full size), else the cover. */
export function productPhotos(p: Product | PhotoSource | undefined | null): string[] {
  if (!p) return [];
  const list = (p.images ?? []).map((i) => i.url || i.dataUrl || i.thumbUrl || '').filter(Boolean) as string[];
  if (list.length) return list;
  const cover = p.imageUrl || p.image;
  return cover ? [cover] : [];
}
