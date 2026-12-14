import { apiFetch } from '@/lib/api';

/** ใบเสนอราคา (owner 2026-12-11, docs/quotations-and-picking-check.md): API shapes of /quotations. */
export type QuotationStatus = 'OPEN' | 'CONVERTED' | 'CANCELLED';

export const QUOTATION_STATUS_LABELS: Record<QuotationStatus, string> = {
  OPEN: 'รออนุมัติ',
  CONVERTED: 'เปลี่ยนเป็นบิลสั่งของแล้ว',
  CANCELLED: 'ยกเลิก',
};

export interface QuotationRow {
  id: string;
  quotationNo: string;
  status: QuotationStatus;
  contactName: string;
  contactPhone: string;
  customer: { id: string; name: string } | null;
  itemCount: number;
  totalAmount: number;
  validUntil: string | null;
  createdAt: string;
  order: { id: string; orderNo: string; status: string } | null;
}

export interface QuotationItem {
  id?: string;
  productId: string | null;
  sku: string;
  name: string;
  unitId: string | null;
  unitName: string;
  factor: number;
  quantity: number;
  unitPrice: number;
  /** line discount: 'baht' off each unit / 'percent' of the line; null = none */
  discountType?: 'baht' | 'percent' | null;
  discountValue?: number | null;
  /** baht taken off by the discount */
  discount?: number;
  total: number;
  active?: boolean;
}

export interface QuotationDetail {
  id: string;
  quotationNo: string;
  status: QuotationStatus;
  priceLevel: number;
  fulfillment: 'PICKUP' | 'DELIVERY';
  contactName: string;
  contactPhone: string;
  address: string | null;
  note: string | null;
  validUntil: string | null;
  subtotal: number;
  deliveryFee: number;
  totalAmount: number;
  createdAt: string;
  convertedAt: string | null;
  cancelledAt: string | null;
  createdBy: { id: string; name: string } | null;
  customer: { id: string; name: string; phone: string | null; address: string | null; priceLevel: number; taxId: string | null } | null;
  order: { id: string; orderNo: string; status: string } | null;
  items: QuotationItem[];
}

/** body of POST /quotations, PATCH /quotations/:id and POST /online-shop/backoffice-orders */
export interface OrderDocBody {
  customerId: string | null;
  contactName: string;
  contactPhone: string;
  address: string;
  fulfillment: 'PICKUP' | 'DELIVERY';
  deliveryFee: number;
  note: string;
  validUntil?: string | null;
  items: Array<{ productId: string; unitId: string | null; quantity: number; unitPrice: number; discountType?: 'baht' | 'percent' | null; discountValue?: number | null }>;
}

export const quotationsApi = {
  list: (qs: URLSearchParams) => apiFetch<{ data: QuotationRow[]; meta: { total: number } }>(`/quotations?${qs}`),
  get: (id: string) => apiFetch<QuotationDetail>(`/quotations/${id}`),
  create: (b: OrderDocBody) => apiFetch<QuotationDetail>('/quotations', { method: 'POST', body: JSON.stringify(b) }),
  update: (id: string, b: OrderDocBody) => apiFetch<QuotationDetail>(`/quotations/${id}`, { method: 'PATCH', body: JSON.stringify(b) }),
  cancel: (id: string) => apiFetch<QuotationDetail>(`/quotations/${id}/cancel`, { method: 'POST' }),
  convert: (id: string) => apiFetch<{ quotation: QuotationDetail; order: { id: string; orderNo: string } }>(`/quotations/${id}/convert`, { method: 'POST' }),
  createOrder: (b: OrderDocBody) => apiFetch<{ id: string; orderNo: string }>('/online-shop/backoffice-orders', { method: 'POST', body: JSON.stringify(b) }),
};
