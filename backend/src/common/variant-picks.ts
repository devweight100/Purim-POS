import { Prisma } from '@prisma/client';
import { normalizeVariantPicks } from '../../../shared/src/variant-picks';

/**
 * Value for a line's `variant_picks` JSON column (order_items, online_order_items): the picks cleaned against the
 * product's options and the line quantity (shared rule), or undefined = column left NULL (no pick = mixed).
 * docs/product-variant-options.md
 */
export function variantPicksOrNull(raw: unknown, options: readonly string[] | null | undefined, lineQty: unknown): Prisma.InputJsonValue | undefined {
  const picks = normalizeVariantPicks(raw, options ?? [], lineQty);
  return picks.length ? (picks as unknown as Prisma.InputJsonValue) : undefined;
}
