import { formatCurrency } from '@/lib/utils';
import { orderLineDiscountNote } from '@/lib/receipt-mapper';
import type { ApiOrderItem } from '@/lib/types';

/**
 * Line discount of a sold line in the bill history (orders page detail, POS Ctrl+H items): "ส่วนลด -฿15.00 (฿5.00/หน่วย)".
 * The per-unit part shows when the bill stored it (docs/pos-line-discount-per-unit.md); older bills show the total only.
 */
export function LineDiscountText({ item }: { item: ApiOrderItem }) {
  const amount = Number(item.discountAmount) || 0;
  if (!(amount > 0)) return null;
  const note = orderLineDiscountNote(item);
  return (
    <div data-testid="history-line-discount" className="text-xs font-medium text-rose-700">
      ส่วนลด -{formatCurrency(amount)}
      {note ? ` (${note})` : ''}
    </div>
  );
}
