'use client';

import { create } from 'zustand';
import { toast } from 'sonner';
import { useCartStore } from '@/lib/store/cart-store';
import { useProductStore } from '@/lib/store/product-store';
import type { CartItem, Product, ProductUnit } from '@/lib/types';
import { applyScan, carryCounts, findScannedProduct, isDone, lineKey, productPhotos, type CheckLine } from './picking-check';

/**
 * เช็คของตามใบจัดของ (owner 2026-12-11, docs/quotations-and-picking-check.md): one window for the POS bill (F6) and
 * for LINE / back-office orders (button in the order window). Scans count against the bill's lines; a product that
 * is not on the bill opens the "ไม่ตรงกับใบจัดของ" alert: replace a line with it (at its own price) or look at the
 * photo of a line. Lines without a barcode are ticked by hand.
 */
export type BaseLine = Omit<CheckLine, 'counted' | 'ticked'>;

export interface CheckSession {
  /** "บิลหน้าขาย" / "ออเดอร์ OL-…" */
  title: string;
  lines: CheckLine[];
  /** replaces the line with the scanned product; returns the bill's new lines (null = not replaced) */
  substitute: (line: CheckLine, product: Product, unit: ProductUnit) => Promise<BaseLine[] | null>;
}

interface Mismatch {
  product: Product;
  unit: ProductUnit;
}

interface PickingCheckState {
  session: CheckSession | null;
  /** last line a scan counted on (highlighted) */
  lastKey: string | null;
  mismatch: Mismatch | null;
  /** photos window: the line's name + its photos */
  photo: { name: string; urls: string[] } | null;
  busy: boolean;
  open: (s: Omit<CheckSession, 'lines'> & { lines: BaseLine[] }) => void;
  close: () => void;
  scan: (raw: string) => void;
  toggleTick: (key: string) => void;
  dismissMismatch: () => void;
  substituteWith: (key: string) => Promise<void>;
  showPhoto: (key: string) => void;
  closePhoto: () => void;
}

export const usePickingCheck = create<PickingCheckState>()((set, get) => ({
  session: null,
  lastKey: null,
  mismatch: null,
  photo: null,
  busy: false,
  open: (s) => set({ session: { ...s, lines: carryCounts(s.lines, []) }, lastKey: null, mismatch: null, photo: null, busy: false }),
  close: () => set({ session: null, lastKey: null, mismatch: null, photo: null, busy: false }),
  scan: (raw) => {
    const s = get().session;
    if (!s || get().busy) return;
    const hit = findScannedProduct(useProductStore.getState().products, raw);
    if (!hit) {
      toast.error(`ไม่พบสินค้ารหัส ${raw.trim()}`);
      return;
    }
    const { lines, result } = applyScan(s.lines, hit.product.id, hit.unit.factor || 1);
    if (result.kind === 'not-in-bill') {
      set({ mismatch: { product: hit.product, unit: hit.unit }, photo: null });
      return;
    }
    set({ session: { ...s, lines }, lastKey: result.key });
    if (result.over) toast.warning(`${hit.product.name} เกินจำนวนในบิล`);
  },
  toggleTick: (key) => {
    const s = get().session;
    if (!s) return;
    set({ session: { ...s, lines: s.lines.map((l) => (l.key === key ? { ...l, ticked: !l.ticked } : l)) }, lastKey: key });
  },
  dismissMismatch: () => set({ mismatch: null }),
  substituteWith: async (key) => {
    const { session: s, mismatch: m } = get();
    const line = s?.lines.find((l) => l.key === key);
    if (!s || !m || !line) return;
    set({ busy: true });
    try {
      const next = await s.substitute(line, m.product, m.unit);
      if (!next) return;
      const cur = get().session;
      if (!cur) return;
      // the new line starts with this scan counted
      const lines = carryCounts(next, cur.lines);
      const counted = applyScan(lines, m.product.id, m.unit.factor || 1);
      set({ session: { ...cur, lines: counted.lines }, mismatch: null, lastKey: counted.result.kind === 'counted' ? counted.result.key : null });
      toast.success(`เปลี่ยน ${line.name} เป็น ${m.product.name} แล้ว`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'เปลี่ยนสินค้าไม่สำเร็จ');
    } finally {
      set({ busy: false });
    }
  },
  showPhoto: (key) => {
    const line = get().session?.lines.find((l) => l.key === key);
    if (!line) return;
    const product = useProductStore.getState().products.find((p) => p.id === line.productId);
    set({ photo: { name: line.name, urls: productPhotos(product) } });
  },
  closePhoto: () => set({ photo: null }),
}));

/** Every line of the check is ครบ. */
export const allChecked = (s: CheckSession | null) => !!s && s.lines.length > 0 && s.lines.every(isDone);

/** System service lines (ค่าส่ง SYS-DELIVERY-FEE, …) are not goods to pick. */
const isGoods = (sku: string | undefined) => !(sku ?? '').toUpperCase().startsWith('SYS-');

export function cartCheckLines(items: CartItem[]): BaseLine[] {
  return items
    .filter((i) => isGoods(i.sku))
    .map((i) => ({
      key: lineKey(i.productId, i.unitId),
      productId: i.productId,
      unitId: i.unitId,
      name: i.name,
      sku: i.sku,
      unitName: i.unitName,
      factor: i.conversionFactor || 1,
      quantity: i.quantity,
    }));
}

/** F6 / "เช็คของ" on the POS: check the cart. Substitutes replace the cart line at the bill's price level. */
export function openCartPickingCheck(): boolean {
  const lines = cartCheckLines(useCartStore.getState().items);
  if (lines.length === 0) {
    toast.warning('ยังไม่มีสินค้าในบิลให้เช็ค');
    return false;
  }
  usePickingCheck.getState().open({
    title: 'เช็คของ — บิลหน้าขาย',
    lines,
    substitute: async (line, product, unit) => {
      const ok = useCartStore.getState().substituteLine(line.productId, line.unitId ?? '', product, unit);
      if (!ok) {
        toast.error(`${product.name} ยังไม่ได้ตั้งราคา`);
        return null;
      }
      return cartCheckLines(useCartStore.getState().items);
    },
  });
  return true;
}
