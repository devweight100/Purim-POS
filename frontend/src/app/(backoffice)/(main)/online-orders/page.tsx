'use client';

import { OrdersBoard } from '@/components/online-orders/OrdersBoard';

/** ออเดอร์ออนไลน์ (LINE): the shared order board, LINE orders only (docs/online-orders-flow.md). */
export default function OnlineOrdersPage() {
  return <OrdersBoard source="LINE" />;
}
