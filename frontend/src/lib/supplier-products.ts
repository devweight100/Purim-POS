import { apiFetch } from '@/lib/api';

/** One product of GET /reports/supplier-products (docs/supplier-products-report.md). */
export interface SupplierProductRow {
  id: string;
  name: string;
  sku: string;
  unit: string;
  /** bound to the supplier on the product; false = only bought from it on a PO */
  linked: boolean;
  supplierSku: string | null;
  supplierProductName: string | null;
  stock: number;
  threshold: number;
  low: boolean;
  /** ยังไม่ได้นับ (docs/stock-uncounted.md) */
  uncounted?: boolean;
  sold30: number;
  onOrder: number;
  lastBought: { date: string; poNumber: string; quantity: number; unitName: string; unitCost: number | null } | null;
}

export interface SupplierProductsReport {
  supplier: { id: string; name: string; isActive: boolean };
  threshold: number;
  soldDays: number;
  counts: { all: number; low: number };
  items: SupplierProductRow[];
}

export const fetchSupplierProducts = (supplierId: string) =>
  apiFetch<SupplierProductsReport>(`/reports/supplier-products?supplierId=${encodeURIComponent(supplierId)}`);

export type SupplierProductFilter = 'all' | 'low';

/** Filter (ทั้งหมด / ถึงจุดสั่งซื้อ) + search by name, SKU or the supplier's own code / name. */
export function filterSupplierProducts(items: SupplierProductRow[], filter: SupplierProductFilter, q: string) {
  const t = q.trim().toLowerCase();
  return items.filter(
    (r) =>
      (filter === 'all' || r.low) &&
      (!t || [r.name, r.sku, r.supplierSku, r.supplierProductName].some((v) => v && v.toLowerCase().includes(t))),
  );
}
