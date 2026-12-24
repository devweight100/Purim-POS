'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api';
import { askConfirm } from '@/lib/ask-dialog';
import { cacheServerCategories } from '@/lib/category-storage';
import type { ApiCategory } from '@/lib/types';
import { ProductFormDialog } from '@/components/products/ProductFormDialog';
import { useProductForm } from '@/components/products/useProductForm';
import type { CategoryOption, ProductForm, SupplierOption } from '@/components/products/types';
import type { PoGridProduct } from './po-grid';

/** What the grid asked for: the row to fill and the text typed in its code / name cell or the search box. */
export interface PoNewProductRequest {
  rowKey: string;
  query: string;
}

/** A typed text that looks like a barcode (digits only, 6+) goes to the barcode field, anything else is the name. */
export function newProductPrefill(query: string, supplierId: string | null): Partial<ProductForm> {
  const q = query.replace(/\s+/g, ' ').trim();
  const isBarcode = /^\d{6,}$/.test(q);
  return {
    ...(isBarcode ? { mainBarcode: q } : q ? { name: q } : {}),
    // the PO's supplier is filled in, so the product is bound to it (its cost / barcode rows on the form)
    ...(supplierId ? { supplierEntries: [{ supplierId, barcode: '', lastCost: '', supplierProductName: '', supplierSku: '' }] } : {}),
  };
}

/** GET /products/:id as the grid row needs it. */
function toGridProduct(p: Record<string, unknown>): PoGridProduct {
  const entries = (p.supplierEntries as Array<{ supplierId?: string; supplierProductName?: string | null; supplierSku?: string | null }> | undefined) || [];
  return {
    id: String(p.id), name: String(p.name || ''), sku: String(p.sku || ''), unit: (p.unit as string) || null,
    stock: p.stock as number | undefined, costPrice: p.costPrice as number | undefined, imageUrl: (p.imageUrl as string) || null,
    manufacturerName: (p.manufacturerName as string) || null,
    barcodes: (p.barcodes as PoGridProduct['barcodes']) || [],
    packagingUnits: (p.packagingUnits as PoGridProduct['packagingUnits']) || [],
    suppliers: entries.map((s) => ({ supplierId: s.supplierId, supplierProductName: s.supplierProductName, supplierSku: s.supplierSku })),
  };
}

/**
 * "เพิ่มสินค้าใหม่" from the PO grid (owner 2026-12-24, docs/po-new-product.md): the same product window as the
 * products page (ProductFormDialog + useProductForm), opened with the typed name / barcode and the PO's supplier.
 * Once saved it asks whether to put the new product in the grid (the row the user was on); yes = the row is filled and
 * the cursor goes to its quantity.
 */
export function PoNewProductDialog({ request, supplierId, onClose, onAdd }: {
  request: PoNewProductRequest | null;
  supplierId: string | null;
  /** closed without adding (cancelled, or "ไม่เพิ่ม") */
  onClose: (req: PoNewProductRequest) => void;
  onAdd: (req: PoNewProductRequest, product: PoGridProduct) => void;
}) {
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const reqRef = useRef<PoNewProductRequest | null>(null);
  const handled = useRef(false);

  const reloadCategories = useCallback(async () => {
    const cats = await apiFetch<ApiCategory[] | null>('/categories');
    setCategories(cacheServerCategories(cats) as CategoryOption[]);
  }, []);
  const reloadSuppliers = useCallback(async () => {
    const supps: unknown = await apiFetch('/suppliers');
    setSuppliers(Array.isArray(supps) ? (supps as SupplierOption[]) : []);
  }, []);

  const afterSave = async (saved: { id: string; name: string }) => {
    const req = reqRef.current;
    if (!req) return;
    handled.current = true;
    const yes = await askConfirm({
      title: 'เพิ่มสินค้านี้ลงในตารางเลยไหม?',
      description: `"${saved.name}" ถูกสร้างแล้ว ต้องการเพิ่มลงในตารางใบสั่งซื้อนี้เลยหรือไม่`,
      confirmLabel: 'เพิ่มลงตาราง',
      cancelLabel: 'ไม่เพิ่ม',
      testId: 'po-new-product-confirm',
    });
    reqRef.current = null;
    if (!yes) return onClose(req);
    try {
      const p = await apiFetch<Record<string, unknown>>(`/products/${encodeURIComponent(saved.id)}`);
      onAdd(req, toGridProduct(p));
    } catch {
      toast.error('เพิ่มลงตารางไม่สำเร็จ ค้นหาสินค้าในแถวได้ตามปกติ');
      onClose(req);
    }
  };

  const state = useProductForm({}, undefined, { onSaved: (saved, mode) => { if (mode === 'add') void afterSave(saved); } });
  const { dialogMode, handleOpenAdd } = state;

  // open the add form when the grid asks
  useEffect(() => {
    if (!request || reqRef.current === request) return;
    reqRef.current = request;
    handled.current = false;
    void reloadCategories().catch(() => setCategories([]));
    void reloadSuppliers().catch(() => setSuppliers([]));
    handleOpenAdd(newProductPrefill(request.query, supplierId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  // closed with ยกเลิก / Esc (not saved): back to the row
  const wasOpen = useRef(false);
  useEffect(() => {
    if (dialogMode) { wasOpen.current = true; return; }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const req = reqRef.current;
    if (req && !handled.current) {
      reqRef.current = null;
      onClose(req);
    }
  }, [dialogMode, onClose]);

  return (
    <ProductFormDialog
      state={state}
      products={[]}
      categories={categories}
      suppliers={suppliers}
      reloadCategories={reloadCategories}
      reloadSuppliers={reloadSuppliers}
    />
  );
}
