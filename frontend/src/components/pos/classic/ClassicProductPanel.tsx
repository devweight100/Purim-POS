'use client';

import { PosCategoryBar } from '@/components/pos/PosCategoryBar';
import { SearchMatchHint } from '@/components/common/SearchMatchHint';
import Link from 'next/link';
import { Search, ScanLine, Camera, Clock, LogOut, ArrowLeft, CreditCard, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { formatCurrency } from '@/lib/utils';
import { useDocumentSearchStore } from '@/lib/store/document-search-store';
import { useAuthStore } from '@/lib/store/auth-store';
import { backOfficeHomeFor } from '@/lib/permissions';
import { formatQty } from '@/lib/qty';
import { useProductCardUnit } from '@/lib/pos/use-product-card-unit';
import type { PosController } from '@/lib/pos/use-pos-controller';
import { PosViewModeSwitch } from '../PosViewModeSwitch';
import type { Product, ProductUnit } from '@/lib/types';
import { PosLogoutButton } from '../PosLogoutButton';
import { PosCustomerDisplayButton } from '../PosCustomerDisplayButton';
import { PosCountBadge } from '../PosCountBadge';
import { PosScannerInput } from '../PosDialogs';
import { useCartStore } from '@/lib/store/cart-store';
import { shownUnitPrice } from '@/lib/pos/price-level';
import { useDebtorCounts } from '@/lib/pos/debtor-counts';

/** Arrow keys between the product cards (the grid's column count is read from the layout). */
function moveInGrid(card: HTMLElement, key: string) {
  const cards = Array.from(card.parentElement?.querySelectorAll<HTMLElement>('[data-testid="pos-product-card"]') ?? []);
  const i = cards.indexOf(card);
  const cols = Math.max(1, cards.filter((c) => c.offsetTop === cards[0].offsetTop).length);
  const next = key === 'ArrowRight' ? i + 1 : key === 'ArrowLeft' ? i - 1 : key === 'ArrowDown' ? i + cols : i - cols;
  if (key === 'ArrowUp' && i - cols < 0) {
    // above the first row: back to the search box
    document.querySelector<HTMLInputElement>('input[aria-label^="ค้นหาสินค้า"]')?.focus();
    return;
  }
  const target = cards[Math.max(0, Math.min(cards.length - 1, next))];
  if (!target) return;
  cards.forEach((c) => (c.tabIndex = c === target ? 0 : -1));
  target.focus();
  target.scrollIntoView({ block: 'nearest' });
}

function ClassicProductCard({
  product,
  searchQuery,
  onAddToCart,
  tabIndex,
}: {
  product: Product;
  searchQuery: string;
  onAddToCart: (product: Product, unit: ProductUnit) => void;
  tabIndex: number;
}) {
  const { units, activeUnit, isLowStock, pickUnit, resetUnit, unitStep } = useProductCardUnit(product, searchQuery);
  // prices at the bill's level (member / walk-in level), as the cart will charge them
  const level = useCartStore((s) => s.priceLevel);
  const priceOf = (u: ProductUnit) => shownUnitPrice(product, u, level);

  return (
    <div
      data-testid="pos-product-card"
      role="button"
      tabIndex={tabIndex}
      aria-label={`${product.name}${units.length > 1 ? ` ${activeUnit.unitName}` : ''} ${formatCurrency(priceOf(activeUnit))} (Enter = เพิ่มลงตะกร้า${units.length > 1 ? ', ←/→ = เลือกหน่วย' : ''})`}
      onClick={() => onAddToCart(product, activeUnit)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          onAddToCart(product, activeUnit);
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          // ← / → go through this card's units first (owner 2026-11-25: every pack reachable by arrows), then on
          // to the neighbouring card; leaving the card by arrows drops a unit picked only by browsing
          const next = e.key === 'ArrowRight' ? unitStep(1) : e.key === 'ArrowLeft' ? unitStep(-1) : null;
          if (next) {
            pickUnit(next);
            return;
          }
          resetUnit();
          moveInGrid(e.currentTarget, e.key);
        }
      }}
      className="relative flex cursor-pointer select-none flex-col rounded-xl border border-slate-200 bg-white p-2 transition-colors hover:border-sky-400 active:bg-sky-50 group outline-none focus-visible:ring-4 focus-visible:ring-sky-400 focus-visible:border-sky-500"
    >
      {product.isBundle && (
        <Badge className="absolute top-3 left-3 bg-purple-50 text-purple-700 border-purple-200 text-xs font-bold z-10">
          ชุด {product.bundleItems?.length || 0}
        </Badge>
      )}

      {/* stock left is always shown (it used to appear only when low, so a normal stock looked "unknown") */}
      <Badge
        data-testid="pos-card-stock"
        variant={isLowStock ? 'destructive' : 'outline'}
        className={`absolute top-3 right-3 z-10 text-xs font-bold ${
          isLowStock ? 'bg-red-50 text-red-600 border-red-200' : 'bg-white/90 text-slate-600 border-slate-200'
        }`}
      >
        {Number(product.stock) <= 0 ? `หมด (${formatQty(product.stock || 0)})` : `${isLowStock ? 'เหลือ' : 'คงเหลือ'} ${formatQty(product.stock)}`}
      </Badge>

      {/* picture 4:3; no picture = a light block with the first letter */}
      <div className="mb-2 flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-lg bg-slate-100">
        {product.imageUrl ? (
          <img src={product.imageUrl} alt={product.name} className="w-full h-full object-cover" />
        ) : (
          <span aria-hidden="true" className="text-3xl font-bold text-slate-300">{product.name.trim().charAt(0)}</span>
        )}
      </div>
      <div className="line-clamp-2 text-[15px] font-semibold leading-tight text-slate-900">{product.name}</div>
      <div className="truncate text-xs text-slate-400">{product.sku}</div>
      <SearchMatchHint product={product} query={searchQuery} className="mt-0.5" />

      {/* Packaging Units Selector Buttons */}
      {units.length > 1 ? (
        <div className="mt-auto pt-1.5 flex flex-wrap gap-btn">
          {units.map((u) => {
            const isOutOfStock = product.stock < u.factor;
            const isActive = activeUnit.unitName === u.unitName;
            return (
              <button
                key={u.id || u.unitName}
                type="button"
                disabled={isOutOfStock}
                aria-pressed={isActive}
                data-testid="pos-card-unit"
                onClick={(e) => {
                  e.stopPropagation();
                  if (!isOutOfStock) {
                    pickUnit(u);
                    onAddToCart(product, u);
                  }
                }}
                className={`min-h-9 px-2 py-1 rounded-lg text-sm font-bold transition-colors border flex items-center gap-1 cursor-pointer ${
                  isOutOfStock
                    ? 'opacity-40 bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed line-through'
                    : isActive
                    ? 'bg-sky-600 text-white border-sky-600 shadow-xs font-black ring-2 ring-sky-300'
                    : 'bg-slate-50 hover:bg-sky-100 hover:text-sky-900 text-slate-700 border-slate-300'
                }`}
                title={isOutOfStock ? `สต๊อกไม่พอ (ต้องใช้ ${u.factor} หน่วย)` : `เลือก ${u.unitName}`}
              >
                <span>{u.unitName}</span>
                <span className="font-mono text-xs opacity-90">{formatCurrency(priceOf(u))}</span>
                {isOutOfStock && <span className="text-[11px] text-red-500 font-bold ml-0.5">(หมด)</span>}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="mt-auto flex items-baseline justify-between gap-1 pt-1">
          <div className="text-lg font-bold text-sky-700">{formatCurrency(priceOf(activeUnit))}</div>
          <div className="truncate text-sm text-slate-500">/{activeUnit.unitName}</div>
        </div>
      )}
    </div>
  );
}

/** Left side of the classic touch screen: toolbar, categories and the product grid. */
export function ClassicProductPanel({ pos }: { pos: PosController }) {
  const { cart, dialogs: d, filter, categories } = pos;
  const { activeCategory } = filter;
  const backOfficeHome = backOfficeHomeFor(useAuthStore((st) => st.user));
  const debtorCount = useDebtorCounts((s) => s.counts?.customerCount || 0);

  return (
    <div className="flex min-w-0 flex-1 flex-col border-b border-slate-200 lg:border-b-0 lg:border-r">
      {/* Editing Order Banner */}
      {cart.editingOrderId && (
        <div className="bg-indigo-600 text-white px-4 py-2.5 flex items-center justify-between shadow-md shrink-0">
          <span className="font-extrabold text-xs sm:text-sm flex items-center gap-2">
            ✏️ กำลังอยู่ในโหมดแก้ไขรายการบิล #{cart.editingOrderId} (เมื่อกดชำระเงินจะบันทึกทับบิลเดิมให้อัตโนมัติ)
          </span>
          <button
            type="button"
            onClick={() => cart.clearCart()}
            className="bg-white/20 hover:bg-white/30 text-white text-xs font-bold px-3 py-1 rounded-lg transition-colors border border-white/30"
          >
            ยกเลิกการแก้ไข
          </button>
        </div>
      )}

      {/* Hidden input dedicated for Barcode Scanner (Invisible to user, captures scanner input & converts Thai to English) */}
      <PosScannerInput pos={pos} />

      {/* Toolbar */}
      <div data-testid="pos-top-bar" className="flex shrink-0 flex-wrap items-center gap-btn border-b border-slate-200 bg-white px-edge py-2 md:flex-nowrap">
        {/* Back to the back office (the first page this user may open; none = no button) */}
        {backOfficeHome && (
          <Link
            href={backOfficeHome}
            className="h-11 min-w-11 px-2.5 rounded-xl border border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100 font-bold text-sm flex items-center justify-center gap-1.5 shrink-0 transition-colors"
            title="กลับไปเมนูหลัก (หลังร้าน)"
            aria-label="เมนูหลัก"
          >
            <ArrowLeft className="w-5 h-5 text-slate-500" />
            <span className="hidden 2xl:inline">เมนูหลัก</span>
          </Link>
        )}

        {/* Search Input */}
        <div className="relative flex-1 min-w-[130px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <Input
            placeholder="ค้นหาสินค้า"
            value={filter.searchQuery}
            onChange={(e) => filter.setSearchQuery(e.target.value)}
            aria-label="ค้นหาสินค้า (Enter = เพิ่มรายการแรก, ↓ = เลือกจากตาราง)"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (e.nativeEvent.isComposing || e.repeat) return;
                pos.handleSearchEnter();
              } else if (e.key === 'ArrowDown') {
                const first = document.querySelector<HTMLElement>('[data-pos-grid] [data-testid="pos-product-card"]');
                if (first) {
                  e.preventDefault();
                  e.stopPropagation();
                  first.focus();
                }
              }
            }}
            className={`h-11 bg-white pl-9 text-base font-medium ${filter.searchQuery ? 'pr-11' : ''}`}
          />
          {filter.searchQuery && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                filter.setSearchQuery('');
                (e.currentTarget.previousElementSibling as HTMLInputElement | null)?.focus();
              }}
              className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              aria-label="ล้างคำค้นหา"
              title="ล้างคำค้นหา"
              data-testid="pos-search-clear"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Scan Barcode Modal Button */}
        <Button
          size="icon"
          variant="outline"
          className="h-11 w-11 shrink-0 border-slate-300 bg-white shadow-2xs"
          aria-label="เปิดกล้องสแกนบาร์โค้ด"
          onClick={() => d.setShowBarcodeScan(true)}
          title="เปิดกล้องสแกนบาร์โค้ด"
        >
          <Camera className="w-5 h-5 text-slate-600" />
        </Button>

        {/* Document Search (F3) */}
        <Button
          size="sm"
          variant="outline"
          className="h-11 min-w-11 px-2.5 border-slate-300 bg-white text-slate-700 hover:bg-slate-100 font-bold text-sm shrink-0 hidden sm:flex items-center justify-center gap-1.5"
          onClick={() => useDocumentSearchStore.getState().openSearch()}
          aria-label="ค้นหาเอกสาร"
          title="ค้นหาเอกสารทั้งหมด / สแกนบาร์โค้ดใบเสร็จ (F3 เมื่อตะกร้าว่าง; มีสินค้าในตะกร้า F3 = ส่วนลดรายการ)"
        >
          <ScanLine className="w-5 h-5 text-slate-500" />
          <span className="hidden 2xl:inline">ค้นหาเอกสาร</span>
        </Button>

        {/* Screen view: touch / list switch */}
        <PosViewModeSwitch value={pos.viewMode} onChange={pos.changeViewMode} className="h-11 shrink-0" labelClassName="hidden 2xl:inline" />

        {/* Order History (Ctrl+H) */}
        <Button
          variant="outline"
          size="sm"
          className="h-11 min-w-11 px-2.5 border-slate-300 text-slate-700 hover:text-primary font-bold text-sm shrink-0 flex items-center justify-center gap-1.5"
          onClick={() => d.setShowOrderHistoryModal((prev) => !prev)}
          aria-label="ประวัติ"
          title="ประวัติการขาย (Ctrl+H)"
        >
          <Clock className="w-5 h-5 text-slate-500" />
          <span className="hidden xl:inline">ประวัติ</span>
        </Button>

        {/* Debtors / Receive Debt Payment */}
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="pos-debtors-btn"
          aria-label="ลูกหนี้"
          className="relative h-11 min-w-11 px-2.5 border-teal-300 bg-teal-50/80 text-teal-900 hover:bg-teal-100 font-bold text-sm flex items-center justify-center gap-1.5 shrink-0"
          onClick={() => d.openDebtPay(null)}
          title={debtorCount > 0 ? `รับชำระเงินจากลูกหนี้ / ออกใบวางบิล (มีลูกหนี้ค้างชำระ ${debtorCount} ราย)` : 'รับชำระเงินจากลูกหนี้ / ออกใบวางบิล'}
        >
          <PosCountBadge count={debtorCount} testId="pos-debtors-badge" />
          <CreditCard className="w-5 h-5 text-teal-700" />
          <span className="hidden xl:inline">ลูกหนี้</span>
        </Button>

        {/* Shift Open / Close */}
        {!pos.isShiftOpen ? (
          <Button size="sm" className="h-11 px-3 shrink-0 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm" onClick={() => d.setShowOpenShift(true)}>
            เปิดกะ
          </Button>
        ) : (
          <Button size="sm" variant="outline" aria-label="ปิดกะ" className="h-11 min-w-11 px-2.5 shrink-0 border-slate-300 text-slate-700 hover:text-rose-600 hover:bg-rose-50 font-bold text-sm flex items-center justify-center gap-1.5" onClick={() => d.setShowCloseShift(true)} title="ปิดกะ">
            <LogOut className="w-5 h-5" />
            <span className="hidden xl:inline">ปิดกะ</span>
          </Button>
        )}

        {/* Logout last, away from the sale buttons */}
        <PosCustomerDisplayButton compact />
        <PosLogoutButton compact />
      </div>

      {/* Categories: one row + "หมวดหมู่ทั้งหมด" picker (owner 2026-12-19, docs/pos-touch-categories-cart.md) */}
      <PosCategoryBar categories={categories} active={activeCategory} onChange={filter.setActiveCategory} />

      {/* Product Grid */}
      <div className="flex-1 overflow-visible bg-slate-50 p-edge lg:overflow-y-auto">
        {/* cards ~150-200 px wide: as many columns as fit (owner 2027-01-02, docs/pos-touch-clean.md) */}
        <div data-pos-grid className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2.5 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]">
          {filter.visibleProducts.map((p, i) => (
            <ClassicProductCard key={p.id} product={p} searchQuery={filter.searchQuery} onAddToCart={pos.addProductFromCard} tabIndex={i === 0 ? 0 : -1} />
          ))}
        </div>

        {/* Pagination Load More */}
        <p className="pt-4 text-center text-sm text-slate-500" data-testid="pos-grid-count">แสดง {filter.visibleProducts.length} จากทั้งหมด {filter.filteredProducts.length} รายการ</p>
        {filter.hiddenCount > 0 && (
          <div className="py-4 text-center">
            <Button
              variant="outline"
              className="bg-white border-slate-300 text-slate-700 hover:bg-slate-100 font-bold px-6 shadow-sm"
              onClick={filter.loadMore}
            >
              โหลดสินค้าเพิ่มเติม (+{Math.min(pos.variant.pageSize, filter.hiddenCount)})
            </Button>
          </div>
        )}

        {filter.filteredProducts.length === 0 && (
          <div className="flex min-h-80 flex-col items-center justify-center text-slate-500 space-y-2">
            <Search className="w-12 h-12 opacity-20" />
            <p className="font-semibold text-slate-700">ไม่พบสินค้าที่ตรงกับการค้นหา</p>
          </div>
        )}
      </div>
    </div>
  );
}
