import type { Product, ProductUnit } from '@/lib/types';
import { lineKey } from './picking-check';
import type { BaseLine } from './picking-check-store';

/** Lines of an online / back-office order for the picking check (docs/quotations-and-picking-check.md). */
export function orderCheckLines(items: Array<{ productId: string; sku: string; name: string; unitId: string | null; unitName: string; factor: number; quantity: number }>): BaseLine[] {
  return items
    .filter((i) => !(i.sku ?? '').toUpperCase().startsWith('SYS-'))
    .map((i) => ({
      key: lineKey(i.productId, i.unitId),
      productId: i.productId,
      unitId: i.unitId,
      name: i.name,
      sku: i.sku,
      unitName: i.unitName,
      factor: i.factor || 1,
      quantity: i.quantity,
    }));
}

const isBaseUnit = (id: string) => /^u-.*-base$/.test(id);

/**
 * The order unit id of a scanned unit: null = base unit; a pack = its packaging unit id (a scanned pack barcode
 * resolves to a `pkg-…` unit, matched back by name and size). Unknown packs fall back to the base unit.
 */
export function orderUnitId(product: Product, unit: ProductUnit): string | null {
  if (isBaseUnit(unit.id) || (unit.factor || 1) === 1) return null;
  if (!unit.id.startsWith('pkg-')) return unit.id;
  return product.units.find((u) => !isBaseUnit(u.id) && u.factor === unit.factor && u.unitName === unit.unitName)?.id ?? null;
}
