'use client';

import { OrdersBoard } from '@/components/online-orders/OrdersBoard';

/** บิลสั่งของ keyed in the back office (owner 2026-12-11, docs/quotations-and-picking-check.md). */
export default function CustomerOrdersPage() {
  return <OrdersBoard source="BACKOFFICE" />;
}
