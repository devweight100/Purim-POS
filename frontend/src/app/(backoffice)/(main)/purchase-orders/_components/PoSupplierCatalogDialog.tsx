import { useEffect, useMemo, useState } from 'react';
import { formatCurrency, formatDocDate } from '@/lib/utils';
import { SearchMatchHint } from '@/components/common/SearchMatchHint';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader,
  DialogTitle, DialogFooter
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Search, Package, PackageOpen, Image as ImageIcon } from 'lucide-react';
import { formatQty } from '@/lib/qty';
import { StatusChip } from '@/components/ui/status-chip';
import {
  fetchSupplierProducts, filterSupplierProducts,
  type SupplierProductFilter, type SupplierProductRow, type SupplierProductsReport,
} from '@/lib/supplier-products';
import {
  defaultUnitCost, getProductUnits,
  type PoProductLike, type PoSupplier, type PreviewTarget,
} from './po-shared';

interface Props {
  isSupplierCatalogOpen: boolean;
  setIsSupplierCatalogOpen: (open: boolean) => void;
  selectedSupplier: PoSupplier | null;
  catalogSearch: string;
  setCatalogSearch: (v: string) => void;
  filteredCatalogProducts: PoProductLike[];
  /** every product loaded for the PO (finds the ones only bought from this supplier, not bound to it) */
  allProducts: PoProductLike[];
  /** lines already in the grid (product, unit name, quantity) */
  cartItems: { productId: string; unitName?: string | null; quantity: number }[];
  openImagePreview: (product: PreviewTarget, e?: React.MouseEvent) => void;
  addCartItemWithUnit: (product: PoProductLike, unitName: string, multiplier: number, deltaQty?: number) => void;
}

/**
 * Every product of the selected supplier (owner 2027-01-02: "ตอนทำ PO ให้ดูสินค้าทั้งหมดของผู้จำหน่ายนั้นได้ เพื่อดูว่าต้องสั่ง
 * อะไรบ้าง แม้ยังไม่ถึงเกณฑ์เตือนจำนวนต่ำ"; docs/supplier-products-report.md): bound on the product or bought from it on a
 * PO, with stock, the low-stock level (จุดสั่งซื้อ), sales of the last 30 days, what is on order and the last purchase
 * (GET /reports/supplier-products); low ones first, a ทั้งหมด / ถึงจุดสั่งซื้อ filter. Without that answer (loading /
 * error) the bound products of the loaded list, as before.
 */
export function PoSupplierCatalogDialog({
  isSupplierCatalogOpen, setIsSupplierCatalogOpen, selectedSupplier, catalogSearch, setCatalogSearch,
  filteredCatalogProducts, allProducts, cartItems, openImagePreview, addCartItemWithUnit,
}: Props) {
  const [report, setReport] = useState<SupplierProductsReport | null>(null);
  const [filter, setFilter] = useState<SupplierProductFilter>('all');
  const supplierId = selectedSupplier?.id || '';
  useEffect(() => {
    if (!isSupplierCatalogOpen || !supplierId) return;
    let live = true;
    fetchSupplierProducts(supplierId).then((r) => live && setReport(r)).catch(() => live && setReport(null));
    return () => {
      live = false;
    };
  }, [isSupplierCatalogOpen, supplierId]);
  const info = report && report.supplier.id === supplierId ? report : null;
  const rows = useMemo((): { product: PoProductLike; info: SupplierProductRow | null }[] => {
    if (!info) return filteredCatalogProducts.map((product) => ({ product, info: null }));
    const byId = new Map(allProducts.map((p) => [p.id, p]));
    return filterSupplierProducts(info.items, filter, catalogSearch)
      .map((r) => ({ product: byId.get(r.id) as PoProductLike, info: r }))
      .filter((r) => !!r.product);
  }, [info, filter, catalogSearch, allProducts, filteredCatalogProducts]);

  return (
    <Dialog open={isSupplierCatalogOpen} onOpenChange={setIsSupplierCatalogOpen}>
      <DialogContent className="max-h-[92dvh] max-w-[95vw] lg:max-w-6xl xl:max-w-7xl overflow-hidden bg-white p-0 text-slate-900 flex flex-col border-slate-200">
        <DialogHeader className="border-b border-slate-200 px-6 py-4 flex flex-row items-center justify-between shrink-0">
          <DialogTitle className="flex items-center gap-2 text-xl font-bold text-slate-900">
            <Package className="h-6 w-6 text-sky-500" />
            รายการสินค้าจากผู้จำหน่าย: <span className="text-sky-600">{selectedSupplier?.name}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="p-4 border-b border-slate-200 bg-slate-50 shrink-0 flex flex-wrap items-center gap-3">
          {info && (
            <div className="flex gap-1" role="group" aria-label="แสดง">
              <Button size="sm" variant={filter === 'all' ? 'default' : 'outline'} aria-pressed={filter === 'all'} onClick={() => setFilter('all')} data-testid="po-catalog-all">
                ทั้งหมด ({info.counts.all})
              </Button>
              <Button size="sm" variant={filter === 'low' ? 'default' : 'outline'} aria-pressed={filter === 'low'} onClick={() => setFilter('low')} data-testid="po-catalog-low">
                ถึงจุดสั่งซื้อ ({info.counts.low})
              </Button>
            </div>
          )}
          <div className="relative w-full max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 w-4 h-4" />
            <Input
              placeholder="ค้นหาชื่อ หรือ SKU สินค้า..."
              className="pl-9 bg-white border-slate-300"
              value={catalogSearch}
              onChange={(e) => setCatalogSearch(e.target.value)}
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          <div className="hidden grid-cols-[40px_minmax(0,1.6fr)_110px_100px_140px_100px_minmax(0,1fr)] items-center gap-3 rounded-t-xl border border-slate-200 bg-slate-100 px-4 py-3 text-xs font-bold tracking-wide text-slate-600 lg:grid">
            <div className="text-center">ลำดับ</div>
            <div>สินค้า</div>
            <div className="text-right">คงเหลือ / จุดสั่งซื้อ</div>
            <div className="text-right">ขาย 30 วัน / ค้างรับ</div>
            <div>ซื้อล่าสุด</div>
            <div className="text-right">ต้นทุน/หน่วย</div>
            <div className="text-right">เพิ่มลงตาราง</div>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 lg:rounded-t-none lg:border-t-0 bg-white">
            {rows.length === 0 && info && info.counts.all > 0 ? (
              <p className="p-8 text-center text-slate-500">ไม่พบสินค้าตามตัวกรอง / คำค้นหา</p>
            ) : rows.length === 0 ? (
              <div className="flex min-h-64 flex-col items-center justify-center text-center text-slate-500 space-y-2 p-6">
                <PackageOpen className="h-12 w-12 text-slate-300" />
                <p className="font-bold text-base text-slate-800">ไม่พบสินค้าที่ผูกกับผู้จำหน่าย &quot;{selectedSupplier?.name}&quot;</p>
                <p className="text-xs text-slate-400 max-w-md">
                  คำแนะนำ: ท่านสามารถผูกผู้จำหน่ายกับสินค้าได้ใน <b>หน้ารายละเอียดสินค้า (การจัดการสินค้า)</b> โดยระบุผู้จำหน่ายในช่องบาร์โค้ดหรือต้นทุนสินค้า
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {rows.map(({ product, info: row }, idx: number) => {
                  const units = getProductUnits(product);
                  return (
                    <div
                      key={product.id}
                      data-testid="po-catalog-row"
                      data-low={row?.low ? '1' : '0'}
                      className={`grid grid-cols-1 gap-3 px-4 py-3.5 hover:bg-sky-50/40 transition-colors lg:grid-cols-[40px_minmax(0,1.6fr)_110px_100px_140px_100px_minmax(0,1fr)] lg:items-center ${row?.low ? 'bg-amber-50/60' : ''}`}
                    >
                      <div className="hidden lg:block text-center font-semibold text-slate-400 text-sm">
                        {idx + 1}
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={(e) => openImagePreview(product, e)}
                            className="w-10 h-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0 text-slate-400 hover:text-sky-600 hover:border-sky-300 transition-colors shadow-sm"
                            title="กดเพื่อดูรูปสินค้า"
                          >
                            <ImageIcon className="w-5 h-5" />
                          </button>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-base font-semibold text-slate-900">{product.name}</span>
                              {row?.low && <StatusChip tone="warning">ถึงจุดสั่งซื้อ</StatusChip>}
                              {row?.uncounted && <StatusChip tone="neutral" title="สต็อกยังไม่ได้นับจริง">ยังไม่ได้นับ</StatusChip>}
                              {row && !row.linked && <StatusChip tone="neutral" title="ยังไม่ได้ผูกผู้จำหน่ายนี้ในหน้าสินค้า (เคยสั่งซื้อจากใบสั่งซื้อ)">เคยสั่งซื้อ</StatusChip>}
                            </div>
                            <SearchMatchHint product={product} query={catalogSearch} />
                            <div className="truncate text-xs text-slate-500 tabular-nums">{product.sku}</div>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-sm font-semibold text-slate-700 lg:block lg:text-right">
                        <span className="text-xs font-medium text-slate-500 lg:hidden">คงเหลือ</span>
                        {Number(product.stock ?? 0) < 0 ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-rose-600 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                            {product.stock} {product.unit || 'ชิ้น'}
                          </span>
                        ) : (
                          <span>{row ? formatQty(row.stock) : product.stock ?? '-'} {product.unit || 'ชิ้น'}</span>
                        )}
                        {row && <div className="text-xs font-medium text-slate-500" data-testid="po-catalog-threshold">จุดสั่งซื้อ {formatQty(row.threshold)}</div>}
                      </div>

                      <div className="flex items-center justify-between text-sm text-slate-700 lg:block lg:text-right tabular-nums">
                        <span className="text-xs font-medium text-slate-500 lg:hidden">ขาย 30 วัน / ค้างรับ</span>
                        {row ? (
                          <span>
                            <span data-testid="po-catalog-sold">{formatQty(row.sold30)}</span>
                            <span className="block text-xs text-slate-500">{row.onOrder ? `ค้างรับ ${formatQty(row.onOrder)}` : ''}</span>
                          </span>
                        ) : '-'}
                      </div>

                      <div className="flex items-center justify-between text-xs text-slate-600 lg:block tabular-nums">
                        <span className="font-medium text-slate-500 lg:hidden">ซื้อล่าสุด</span>
                        {row?.lastBought ? (
                          <span>
                            {formatDocDate(row.lastBought.date)}
                            <span className="block">{formatQty(row.lastBought.quantity)} {row.lastBought.unitName}</span>
                          </span>
                        ) : '-'}
                      </div>

                      <div className="flex items-center justify-between text-sm font-bold text-slate-900 lg:block lg:text-right">
                        <span className="text-xs font-medium text-slate-500 lg:hidden">ต้นทุน</span>
                        {formatCurrency(defaultUnitCost(product))}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {units.map((u, ui) => {
                          const existing = cartItems.find(i => i.productId === product.id && (i.unitName === u.name || (!i.unitName && u.name === (product.unit || 'ชิ้น'))));
                          return (
                            <Button
                              key={ui}
                              size="sm"
                              className={`  ${
                                existing
                                  ? "border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                                  : "bg-sky-500 text-white hover:bg-sky-600 shadow-xs"
                              }`}
                              onClick={() => addCartItemWithUnit(product, u.name, u.mult, 1)}
                            >
                              +1 {u.name} {u.mult > 1 ? `(×${u.mult})` : ''} {existing ? `[สั่งแล้ว ${formatQty(existing.quantity)}]` : ''}
                            </Button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="border-t border-slate-200 px-6 py-4 bg-slate-50 shrink-0">
          <Button onClick={() => setIsSupplierCatalogOpen(false)} className="bg-slate-900 text-white hover:bg-slate-800">
            ปิดหน้าต่าง (Esc)
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
