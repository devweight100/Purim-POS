import type { CartItem, Product } from '@/lib/types';
import { isServiceLine } from '@/lib/picking-slip';

/**
 * Selling more than the stock (owner 2026-12-27, docs/pos-stock-short.md). The server decides at payment: more than
 * the stock needs a manager's PIN. The POS warns at once, from the stock it already has, when the cart's lines (all
 * units of a product, and the parts of a set) need more base units than that stock.
 */
export interface StockShort {
  productId: string;
  name: string;
  unit: string;
  /** stock in base units the POS knows */
  have: number;
  /** base units the cart needs */
  need: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function cartStockShorts(items: readonly CartItem[], productOf: (id: string) => Product | undefined): StockShort[] {
  const need = new Map<string, { p: Product; qty: number }>();
  const add = (p: Product, qty: number) => {
    const n = need.get(p.id);
    if (n) n.qty += qty;
    else need.set(p.id, { p, qty });
  };
  for (const line of items) {
    const p = productOf(line.productId);
    // ยังไม่ได้นับ (docs/stock-uncounted.md): sells without the stock check, as the server does
    if (!p || p.stockUncounted || isServiceLine(p as Parameters<typeof isServiceLine>[0])) continue;
    const base = (Number(line.quantity) || 0) * (Number(line.conversionFactor) || 1);
    if (!(base > 0)) continue;
    if (p.isBundle && p.bundleItems && p.bundleItems.length > 0) {
      for (const bi of p.bundleItems) {
        const child = productOf(bi.childProductId) ?? bi.childProduct;
        if (child && !(child as Product).stockUncounted && !isServiceLine(child as Parameters<typeof isServiceLine>[0])) add(child, base * (Number(bi.quantity) || 0));
      }
    } else add(p, base);
  }
  const out: StockShort[] = [];
  for (const { p, qty } of need.values()) {
    const have = round2(Number(p.stock) || 0);
    const total = round2(qty);
    if (total > have + 1e-9) out.push({ productId: p.id, name: p.name, unit: p.unit || 'ชิ้น', have, need: total });
  }
  return out;
}

/** Thai warning for one product; `needsPin` = the cashier needs a manager's PIN at payment (not ADMIN / MANAGER). */
export function stockShortText(s: StockShort, needsPin: boolean): string {
  const left = s.have > 0 ? `เหลือในสต็อก ${s.have} ${s.unit}` : `ไม่มีสต็อก (${s.have} ${s.unit})`;
  return `"${s.name}" ${left} แต่ในบิล ${s.need} ${s.unit}` + (needsPin ? ' · ตอนชำระเงินต้องให้ผู้จัดการใส่ PIN' : '');
}

/**
 * Which shorts to announce now: new ones, or ones whose need grew since the last notice (another scan, a larger
 * quantity). `last` is updated: products no longer short are forgotten, so going over again warns again.
 */
export function shortsToAnnounce(shorts: readonly StockShort[], last: Map<string, number>): StockShort[] {
  const now = new Map(shorts.map((s) => [s.productId, s.need]));
  const out = shorts.filter((s) => !(last.has(s.productId) && (last.get(s.productId) as number) >= s.need));
  last.clear();
  for (const [k, v] of now) last.set(k, v);
  return out;
}
