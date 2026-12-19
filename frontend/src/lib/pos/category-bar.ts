/**
 * Touch POS category row (docs/pos-touch-categories-cart.md): how many category chips fit on one row, and the
 * picker's search. Pure functions (vitest).
 */

/**
 * Number of chips (in order) that fit on the row. `fixed` = widths always on the row ("ทั้งหมด", and the picker
 * button, which is only needed when not every chip fits). One gap between neighbours.
 */
export function posCategoryFit({ available, gap, fixed, items }: { available: number; gap: number; fixed: [number, number]; items: number[] }): number {
  const [allW, moreW] = fixed;
  const sum = (ws: number[]) => ws.reduce((s, w) => s + w, 0) + Math.max(0, ws.length - 1) * gap;
  // everything fits: no picker button needed
  if (sum([allW, ...items]) <= available) return items.length;
  let used = allW + gap + moreW; // "ทั้งหมด" + picker button
  let n = 0;
  for (const w of items) {
    if (used + gap + w > available) break;
    used += gap + w;
    n++;
  }
  return n;
}

/** Picker search: every typed word in the name, any case; Thai typed without spaces still matches. */
export function posCategoryMatches(name: string, query: string): boolean {
  const n = String(name || '').toLowerCase();
  return String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => n.includes(w));
}
