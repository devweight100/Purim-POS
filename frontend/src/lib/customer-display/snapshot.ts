import type { CartItem } from '@/lib/types';
import { orderLineDiscountNote } from '@/lib/receipt-mapper';
import type { DisplayLine } from './protocol';

/** Cart lines for the customer screen, newest first. Totals come from the cart getters; nothing is recomputed here. */
export function buildDisplayLines(
  items: CartItem[],
  getLineTotal: (i: CartItem) => number,
  thumbOf: (productId: string) => string | null,
): DisplayLine[] {
  return items
    .map((it, index): DisplayLine => ({
      key: `${it.productId}:${it.unitId}:${index}`,
      name: it.name,
      qty: it.quantity,
      unitName: it.unitName,
      unitPrice: it.customPrice ?? it.originalPrice,
      lineTotal: getLineTotal(it),
      // discountAmount only gates "a discount is set" in the helper; the text comes from the type/value
      discountNote: orderLineDiscountNote({ discountAmount: it.discountValue, discountType: it.discountType, discountValue: it.discountValue, discountPerUnit: it.discountPerUnit }) || null,
      thumbUrl: thumbOf(it.productId),
    }))
    .reverse();
}
