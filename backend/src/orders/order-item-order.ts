import type { Prisma } from '@prisma/client';

/**
 * Bill lines in the order the cashier made them (order_items.line_no, set at checkout). Bills written before
 * the column existed have NULL everywhere and keep the order PostgreSQL returned until now.
 * Every read that shows the lines of a bill uses it (docs/order-item-line-order.md).
 */
export const ORDER_ITEMS_IN_BILL_ORDER: Prisma.OrderItemOrderByWithRelationInput[] = [{ lineNo: { sort: 'asc', nulls: 'last' } }];
