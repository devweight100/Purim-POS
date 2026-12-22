'use client';

import { create } from 'zustand';
import { toast } from 'sonner';
import { useCartStore } from '@/lib/store/cart-store';
import { useProductStore } from '@/lib/store/product-store';
import type { CartItem, Product, ProductUnit } from '@/lib/types';
import type { CameraScanFeedback } from '@/lib/camera-scan';
import { formatQty } from '@/lib/qty';
import { allDone, applyScan, carryCounts, countInUnit, findScannedProduct, lineKey, overBy, productPhotos, setLineCount, tickLine, type CheckLine } from './picking-check';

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

/**
 * Big notice in the middle of the screen (owner 2026-12-15): "over" = more scanned than the bill (red), "done" = every
 * line ครบ (green, with fireworks). It never takes the focus, so the next scan goes on into the box.
 */
export type CheckAlert =
  | { id: number; kind: 'over'; name: string; extra: number; unitName: string }
  | { id: number; kind: 'done'; count: number };

interface PickingCheckState {
  session: CheckSession | null;
  alert: CheckAlert | null;
  dismissAlert: () => void;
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
  /** count typed by hand, in the line's unit */
  setCount: (key: string, qty: number) => void;
  /** -1 / +1 of the line's unit (scanned one too many, or one big piece that cannot be scanned) */
  stepCount: (key: string, delta: number) => void;
  dismissMismatch: () => void;
  substituteWith: (key: string) => Promise<void>;
  showPhoto: (key: string) => void;
  closePhoto: () => void;
}

let alertSeq = 0;
/** The notice after a change of the lines: over on the line just counted, else "done" when the check just became complete. */
function alertAfter(before: CheckLine[], after: CheckLine[], key: string | null): CheckAlert | null {
  const line = key ? after.find((l) => l.key === key) : undefined;
  const prev = key ? before.find((l) => l.key === key) : undefined;
  if (line && overBy(line) > 0 && line.counted > (prev?.counted ?? 0)) {
    return { id: ++alertSeq, kind: 'over', name: line.name, extra: overBy(line), unitName: line.unitName };
  }
  if (allDone(after) && !allDone(before)) return { id: ++alertSeq, kind: 'done', count: after.length };
  return null;
}

export const usePickingCheck = create<PickingCheckState>()((set, get) => ({
  session: null,
  alert: null,
  dismissAlert: () => set({ alert: null }),
  lastKey: null,
  mismatch: null,
  photo: null,
  busy: false,
  open: (s) => set({ session: { ...s, lines: carryCounts(s.lines, []) }, lastKey: null, mismatch: null, photo: null, busy: false, alert: null }),
  close: () => set({ session: null, lastKey: null, mismatch: null, photo: null, busy: false, alert: null }),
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
    // a new notice replaces the last one; a normal scan clears an old one
    set({ session: { ...s, lines }, lastKey: result.key, alert: alertAfter(s.lines, lines, result.key) });
  },
  toggleTick: (key) => {
    const s = get().session;
    if (!s) return;
    const lines = s.lines.map((l) => (l.key === key ? tickLine(l) : l));
    set({ session: { ...s, lines }, lastKey: key, alert: alertAfter(s.lines, lines, null) });
  },
  setCount: (key, qty) => {
    const s = get().session;
    if (!s) return;
    const lines = s.lines.map((l) => (l.key === key ? setLineCount(l, qty) : l));
    set({ session: { ...s, lines }, lastKey: key, alert: alertAfter(s.lines, lines, key) });
  },
  stepCount: (key, delta) => {
    const line = get().session?.lines.find((l) => l.key === key);
    if (line) get().setCount(key, countInUnit(line) + delta);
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
      set({ session: { ...cur, lines: counted.lines }, mismatch: null, lastKey: counted.result.kind === 'counted' ? counted.result.key : null, alert: alertAfter(cur.lines, counted.lines, null) });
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
export const allChecked = (s: CheckSession | null) => !!s && allDone(s.lines);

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

/**
 * A code read by the phone camera in เช็คของ (docs/camera-barcode-scan.md): the same scan as the box, told back under
 * the camera. "Not on the bill" (the replace / photo question) and "everything ครบ" close the camera so that window
 * and the notice can be seen.
 */
export function pickingCheckCameraScan(code: string): CameraScanFeedback {
  const store = usePickingCheck.getState();
  if (!store.session) return { tone: 'error', text: 'ปิดหน้าเช็คของไปแล้ว', close: true };
  const lastBefore = store.lastKey;
  const linesBefore = store.session.lines;
  store.scan(code);
  const after = usePickingCheck.getState();
  if (after.mismatch) return { tone: 'error', text: `${after.mismatch.product.name} ไม่อยู่ในใบจัดของ`, close: true };
  const lines = after.session?.lines ?? [];
  const line = lines.find((l) => l.key === after.lastKey);
  if (!line || (lines === linesBefore && after.lastKey === lastBefore)) return { tone: 'error', text: `ไม่พบสินค้ารหัส ${code}` };
  const progress = `${formatQty(line.counted / (line.factor || 1))}/${formatQty(line.quantity)} ${line.unitName}`;
  if (after.alert?.kind === 'over') return { tone: 'error', text: `${line.name} เกินใบจัดของ (${progress})` };
  if (after.alert?.kind === 'done') return { tone: 'ok', text: 'จัดของครบทุกรายการแล้ว', close: true };
  return { tone: 'ok', text: `${line.name} ${progress}` };
}
