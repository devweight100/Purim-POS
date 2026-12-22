/**
 * Colour / pattern options of one product (one barcode, one stock) and the picks of a bill line
 * (docs/product-variant-options.md). Used by the back office (product form), the POS cart, the LINE shop
 * order sheet and the server (which checks and stores the picks on the line).
 *
 * - A product lists its options (e.g. "แดง", "น้ำเงิน", "ลายดอก"); stock stays on the one product.
 * - A line may say how many of each option (whole pieces, in the line's unit); the rest of the line is "คละ"
 *   (mixed). No pick at all = the whole line is mixed.
 */

/** at most 15 options per product (owner 2026-12-22: 5 boxes to start, "เพิ่มช่อง" up to 15) */
export const VARIANT_OPTIONS_MAX = 15;
/** boxes shown on the product form before "เพิ่มช่อง" */
export const VARIANT_OPTION_SLOTS_START = 5;
export const VARIANT_OPTION_MAX_LENGTH = 40;

export interface VariantPick {
  name: string;
  qty: number;
}

/** Options as stored: trimmed, inner spaces collapsed, no empty or repeated (case ignored) names, at most 40. */
export function normalizeVariantOptions(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\n,]/) : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of list) {
    if (typeof v !== 'string') continue;
    const name = v.replace(/\s+/g, ' ').trim().slice(0, VARIANT_OPTION_MAX_LENGTH);
    const key = name.toLocaleLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= VARIANT_OPTIONS_MAX) break;
  }
  return out;
}

/**
 * Picks that can be kept for a line of `lineQty`: only the product's options (in the product's order, a repeated
 * name added up), whole numbers above 0, and never more in total than the line (the excess is cut from the last
 * options). An empty result = the whole line is mixed.
 */
export function normalizeVariantPicks(raw: unknown, options: readonly string[], lineQty: unknown): VariantPick[] {
  if (!Array.isArray(raw) || !options.length) return [];
  const byKey = new Map<string, number>();
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue;
    const name = typeof (p as { name?: unknown }).name === 'string' ? (p as { name: string }).name.trim() : '';
    const qty = Math.floor(Number((p as { qty?: unknown }).qty));
    if (!name || !Number.isFinite(qty) || qty <= 0) continue;
    const key = name.toLocaleLowerCase();
    byKey.set(key, (byKey.get(key) ?? 0) + qty);
  }
  let left = Math.max(0, Math.floor(Number(lineQty) || 0));
  const out: VariantPick[] = [];
  for (const name of options) {
    const want = byKey.get(name.toLocaleLowerCase());
    if (!want || left <= 0) continue;
    const qty = Math.min(want, left);
    out.push({ name, qty });
    left -= qty;
  }
  return out;
}

/** Total picked pieces of a line. */
export function variantPickedQty(picks: readonly VariantPick[] | null | undefined): number {
  return (picks ?? []).reduce((s, p) => s + (Number(p.qty) || 0), 0);
}

/** Mixed pieces left on a line (never below 0). */
export function variantMixedQty(picks: readonly VariantPick[] | null | undefined, lineQty: unknown): number {
  return Math.max(0, (Number(lineQty) || 0) - variantPickedQty(picks));
}

function qtyText(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * The note shown under a line: "แดง 2 · น้ำเงิน 1 · คละ 3". A product with options and no pick = "คละสี/ลาย".
 * Empty for a product without options.
 */
export function variantPicksNote(
  picks: readonly VariantPick[] | null | undefined,
  lineQty: unknown,
  hasOptions = true,
): string {
  const list = (picks ?? []).filter((p) => p && p.name && Number(p.qty) > 0);
  if (!list.length) return hasOptions ? 'คละสี/ลาย' : '';
  const parts = list.map((p) => `${p.name} ${qtyText(Number(p.qty))}`);
  const mixed = variantMixedQty(list, lineQty);
  if (mixed > 0) parts.push(`คละ ${qtyText(mixed)}`);
  return parts.join(' · ');
}

/** Picks read back from a stored JSON column (the server already checked them); [] for anything else. */
export function storedVariantPicks(raw: unknown): VariantPick[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is VariantPick => !!p && typeof p === 'object' && typeof (p as VariantPick).name === 'string' && Number((p as VariantPick).qty) > 0)
    .map((p) => ({ name: p.name, qty: Number(p.qty) }));
}
