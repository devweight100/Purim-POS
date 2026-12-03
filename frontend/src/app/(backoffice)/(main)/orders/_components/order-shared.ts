import { getDebtRecordByOrderId } from '@/lib/debt-service';

// Local shape of an order row as the server returns it on /orders (plus fields this page adds).
// (Candidate for lib/types.ts: the server order differs from the POS `Order` type there.)

export interface OrderRowItem {
  productId?: string;
  name?: string;
  productName?: string;
  sku?: string;
  product?: { name?: string; sku?: string } | null;
  quantity: number;
  unitName?: string;
  unitId?: string;
  unitPrice?: number;
  price?: number;
  lineTotal?: number;
  customPrice?: number | null;
  discountType?: 'none' | 'baht' | 'percent' | 'baht_line';
  discountValue?: number;
  /** recorded since 2026-12-02: a baht discountValue is per unit */
  discountPerUnit?: boolean;
  /** server lines: total baht off the line, net line amount, stored per-unit discount (docs/pos-line-discount-per-unit.md) */
  discountAmount?: number | string | null;
  total?: number | string | null;
  lineDiscountType?: string | null;
  lineDiscountValue?: number | string | null;
}

/** Net amount of a history line: server `total` (line discount taken off), else the local `lineTotal`, else qty x price. */
export function orderRowLineTotal(item: OrderRowItem): number {
  const raw = item.total ?? item.lineTotal;
  if (raw !== undefined && raw !== null && raw !== '' && Number.isFinite(Number(raw))) return Number(raw);
  return (Number(item.quantity) || 0) * (Number(item.unitPrice ?? item.price) || 0);
}

export interface OrderRowPayment {
  method: string;
  amount?: number;
  referenceNo?: string;
  /** QR / transfer: the shop account that received the money */
  bankAccountId?: string | null;
}

export interface OrderRow {
  id: string;
  orderNumber: string;
  createdAt: string;
  status?: string;
  customerId?: string | null;
  customerName?: string | null;
  customer?: string | { name?: string } | null;
  /** price level of the bill (null = before levels were stored) */
  priceLevel?: number | null;
  items?: OrderRowItem[];
  itemCount?: number;
  totalAmount?: number;
  total?: number;
  subtotal?: number;
  billDiscountAmount?: number;
  pointsDiscountAmount?: number;
  payments?: OrderRowPayment[];
  paymentMethod?: string;
  note?: string;
  remarks?: string;
  voidReason?: string;
  hasClaims?: boolean;
  claims?: unknown[];
  isSynced?: boolean;
}

/** Order action opened from a button / menu item (the event only stops the row click). */
export type OrderAction = (order: OrderRow, e?: React.MouseEvent) => void;

// Helper to detect if order is a Credit Sale
export const isOrderCredit = (order: OrderRow | null | undefined): boolean => {
  if (!order) return false;
  if (Array.isArray(order.payments) && order.payments.some((p) => p.method === "CREDIT_DEBT" || p.method === "DEBT" || p.method === "CREDIT_NOTE" || p.method === "CREDIT")) {
    return true;
  }
  const pm = (order.paymentMethod || "").toLowerCase();
  return pm.includes("เชื่อ") || pm.includes("credit") || pm.includes("debt");
};

// Helper to check if a credit order is fully paid
export const isCreditOrderFullyPaid = (order: OrderRow | null): boolean => {
  if (!order || !isOrderCredit(order)) return true;
  const debt = getDebtRecordByOrderId(order.id || order.orderNumber);
  if (!debt) return false;
  return debt.remainingDebt <= 0 && debt.paidAmount > 0;
};
