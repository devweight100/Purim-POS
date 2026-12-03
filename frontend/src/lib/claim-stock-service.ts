import { apiFetch } from './api';
import type { ClaimStockAdjustKind } from '@shared/claim-stock';

/**
 * Defective (claim) stock API of the claim-stock page (สต๊อกของเสีย) - docs/claim-stock-supplier-and-adjust.md.
 * The server resolves suppliers and checks the "never below 0" rule; these are thin calls.
 */

export interface ClaimStockUnitOption {
  /** base units in one of this unit (1 = base unit) */
  factor: number;
  unitName: string;
}

/**
 * The units a quantity can be entered in: the base unit, then each packaging unit with its cumulative factor
 * (qtyPerPrev multiplied up, the same rule as the server's ClaimStockAdjustService.unitOf).
 */
export function claimStockUnitOptions(product: {
  unit?: string | null;
  packagingUnits?: Array<{ name: string; qtyPerPrev: number | string }> | null;
} | null | undefined): ClaimStockUnitOption[] {
  const out: ClaimStockUnitOption[] = [{ factor: 1, unitName: product?.unit || 'ชิ้น' }];
  let cumulative = 1;
  for (const u of product?.packagingUnits || []) {
    const per = Number(u.qtyPerPrev);
    if (!Number.isSafeInteger(per) || per <= 0) break;
    cumulative *= per;
    if (!Number.isSafeInteger(cumulative)) break;
    if (out.some((o) => o.factor === cumulative)) continue;
    out.push({ factor: cumulative, unitName: u.name });
  }
  return out;
}

export interface ClaimStockAdjustInput {
  productId: string;
  kind: ClaimStockAdjustKind;
  /** in the chosen unit */
  quantity: number;
  unitFactor: number;
  reason: string;
  supplierId?: string;
  deductFromStock?: boolean;
}

export interface ClaimStockAdjustRow {
  id: string;
  adjustNumber: string;
  createdAt: string;
  productId: string;
  productName: string;
  sku: string;
  kind: ClaimStockAdjustKind;
  /** signed, base units */
  quantity: number;
  previousQuantity: number;
  newQuantity: number;
  enteredQuantity: number;
  unitName: string;
  unitFactor: number;
  baseUnitName: string;
  supplierId: string;
  supplierName: string;
  reason: string;
  deductedFromStock: boolean;
  returnDocId?: string | null;
  userName: string;
}

export interface ClaimStockCurrent {
  productId: string;
  baseUnitName: string;
  supplierId: string;
  supplierName: string;
  bySupplier: { supplierId: string; quantity: number }[];
}

export function adjustClaimStock(input: ClaimStockAdjustInput) {
  return apiFetch<ClaimStockAdjustRow>('/claims/claim-stock/adjust', { method: 'POST', body: JSON.stringify(input) });
}

export function fetchClaimStockCurrent(productId: string) {
  return apiFetch<ClaimStockCurrent>(`/claims/claim-stock/current?${new URLSearchParams({ productId })}`);
}

export async function fetchClaimStockAdjustments(q: { page: number; limit: number; search?: string; productId?: string }) {
  const qs = new URLSearchParams({ page: String(q.page), limit: String(q.limit) });
  if (q.search?.trim()) qs.set('search', q.search.trim());
  if (q.productId) qs.set('productId', q.productId);
  const res = await apiFetch<{ data: ClaimStockAdjustRow[]; meta: { total: number; page: number; limit: number } } | null>(
    `/claims/claim-stock/adjustments?${qs}`,
  );
  if (!res || !Array.isArray(res.data)) throw new Error('ข้อมูลประวัติปรับสต๊อกของเสียจากเซิร์ฟเวอร์ไม่ถูกต้อง');
  return res;
}

export function changeClaimStockSupplier(input: { productId: string; sku?: string; fromSupplierId: string; supplierId: string }) {
  return apiFetch<{ moved: number; claims: number; adjustments: number; supplierId: string; supplierName: string }>(
    '/claims/claim-stock/supplier',
    { method: 'PATCH', body: JSON.stringify(input) },
  );
}

/** Thai label of an adjustment kind */
export const CLAIM_STOCK_KIND_LABEL: Record<ClaimStockAdjustKind, string> = {
  ADD: 'ปรับเพิ่ม',
  SUB: 'ปรับลด',
  SET: 'ตั้งยอดตามตรวจนับจริง',
};

/**
 * Keyboard order of a dialog: the element after `current` among `fields` (null = it was the last one).
 * Disabled / hidden fields are skipped by the caller passing only the live ones.
 */
export function nextField<T>(fields: readonly T[], current: T | null): T | null {
  const i = current === null ? -1 : fields.indexOf(current);
  if (i < 0) return fields[0] ?? null;
  return fields[i + 1] ?? null;
}
