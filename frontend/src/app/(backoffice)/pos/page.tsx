'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ShoppingCart } from 'lucide-react';
import { formatCurrency } from '@/lib/utils';
import { formatQty } from '@/lib/qty';
import { CLASSIC_POS } from '@/lib/pos/pos-variant';
import { usePosController } from '@/lib/pos/use-pos-controller';
import { PosDialogs } from '@/components/pos/PosDialogs';
import { PosUnknownScanAlert } from '@/components/pos/PosUnknownScanAlert';
import { OnlineOrderWatcher } from '@/components/online-orders/OnlineOrderWatcher';
import { PosOnlineOrderAlert } from '@/components/online-orders/PosOnlineOrderAlert';
import { PosStockShortWatcher } from '@/components/pos/PosStockShortWatcher';
import { PosLineChatAlert } from '@/components/pos/PosLineChatAlert';
import { PosListLayout } from '@/components/pos/PosListLayout';
import { ClassicProductPanel } from '@/components/pos/classic/ClassicProductPanel';
import { ClassicCartPanel } from '@/components/pos/classic/ClassicCartPanel';
import { focusScanBox } from '@/lib/pos/scan-burst';
import { useCustomerDisplay } from '@/lib/customer-display/publisher';

export default function POSPage() {
  const pos = usePosController(CLASSIC_POS);
  useCustomerDisplay();
  const { cart, dialogs: d } = pos;
  // phone / small tablet (< lg): the cart opens over the products from the floating cart button
  // (owner 2026-12-19: the cart was at the very bottom of a long page; docs/pos-touch-categories-cart.md)
  const [cartOpen, setCartOpen] = useState(false);
  useEffect(() => {
    if (!cartOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) setCartOpen(false); };
    // a window that grows to lg shows the cart beside the products again
    const mq = window.matchMedia('(min-width: 1024px)');
    const onWide = () => { if (mq.matches) setCartOpen(false); };
    window.addEventListener('keydown', onKey);
    mq.addEventListener('change', onWide);
    return () => { window.removeEventListener('keydown', onKey); mq.removeEventListener('change', onWide); };
  }, [cartOpen]);
  // after a sale (or "ล้างตะกร้า") the emptied cart closes: back to the products for the next customer
  const itemCount = cart.items.length;
  const hadItems = useRef(itemCount > 0);
  useEffect(() => {
    if (hadItems.current && itemCount === 0) setCartOpen(false);
    hadItems.current = itemCount > 0;
  }, [itemCount]);

  if (!pos.mounted) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center bg-slate-100 p-6 text-slate-800">
        <div className="w-14 h-14 rounded-2xl bg-indigo-600 text-white flex items-center justify-center font-semibold text-2xl shadow-lg mb-3 animate-pulse">
          P
        </div>
        <h2 className="text-lg font-semibold text-slate-900">กำลังเปิดระบบขายหน้าร้าน (POS)...</h2>
        <p className="text-xs text-slate-500 mt-1">กำลังเตรียมข้อมูลสินค้าและระบบขาย</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col bg-slate-50 pb-20 lg:pb-0 text-slate-900 lg:h-screen lg:overflow-hidden" onClick={pos.handleEmptySpaceClick}>
      {/* new online orders: a bar that stays until they are accepted (docs/pos-online-order-alert.md); no toast here */}
      <OnlineOrderWatcher newOrderToast={false} />
      <PosOnlineOrderAlert />
      {/* customers' LINE OA chats waiting for an answer (docs/pos-line-chat-alert.md) */}
      <PosLineChatAlert />
      <PosStockShortWatcher />
      {/* no "ออเดอร์ออนไลน์" bar over an opened online order (owner 2026-12-29: it took screen space); the order number
          is in the bill note, the picking state in the held-bills list (docs/pos-online-order-banner-removed.md) */}
      <PosUnknownScanAlert onDismissRefocus={() => focusScanBox()} />

      {/* --- MAIN CONTENT --- */}
      {pos.viewMode === 'list_view' ? (
        <PosListLayout
          viewMode={pos.viewMode}
          onViewModeChange={pos.changeViewMode}
          onOpenPayment={d.openPaymentIfItems}
          onOpenSplitPayment={d.openSplitPayment}
          onOpenBillDiscount={() => d.setShowBillDiscount((prev) => !prev)}
          onEditItem={(item) => d.setEditItem(item)}
          onSelectCustomer={() => d.setShowCustomerSelect((prev) => !prev)}
          onOpenHoldBills={() => d.setShowHeldBills((prev) => !prev)}
          onOpenHistory={() => d.setShowOrderHistoryModal((prev) => !prev)}
          onOpenBarcodeScan={() => d.setShowBarcodeScan((prev) => !prev)}
          onOpenDebtPay={(cust) => d.openDebtPay(cust === undefined ? pos.activeCustomer : cust)}
          onOpenNumpadQty={(item) => d.setQtyEditItem(item)}
          onOpenCashDrawer={() => d.setShowCashDrawerModal(true)}
          shiftOpen={pos.isShiftOpen}
          onOpenShift={() => d.setShowOpenShift(true)}
          onCloseShift={() => d.setShowCloseShift(true)}
          onOpenCustomerStock={() => d.setShowCustomerStockModal(true)}
          onOpenItemClaim={(item) => d.setClaimTargetItem(item)}
          selectedCartIndex={pos.selection.selectedIndex}
          onSelectCartIndex={pos.selection.setSelectedIndex}
        />
      ) : (
        <div className="flex flex-1 flex-col overflow-visible lg:flex-row lg:overflow-hidden">
          <ClassicProductPanel pos={pos} />
          {/* < lg: hidden until the cart button opens it as a full-screen panel; lg+: beside the products as before */}
          <div
            data-testid="pos-mobile-cart-sheet"
            className={`${cartOpen ? 'fixed inset-0 z-40 flex flex-col overflow-y-auto bg-white pb-6' : 'hidden'} lg:contents`}
            role={cartOpen ? 'region' : undefined}
            aria-label={cartOpen ? 'ตะกร้าสินค้า' : undefined}
          >
            {cartOpen && (
              <div className="sticky top-0 z-10 flex items-center gap-btn border-b border-slate-200 bg-white px-edge py-2 shadow-sm lg:hidden">
                <button
                  type="button"
                  data-testid="pos-mobile-cart-back"
                  onClick={() => setCartOpen(false)}
                  className="flex h-11 items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm font-bold text-slate-700"
                >
                  <ArrowLeft className="h-4 w-4" />
                  เลือกสินค้าต่อ
                </button>
                <span className="ml-auto text-sm font-bold text-slate-700 tabular-nums">{formatCurrency(cart.getTotal())}</span>
              </div>
            )}
            <ClassicCartPanel pos={pos} />
          </div>
        </div>
      )}

      {/* Floating cart button (< lg, touch view): opens the cart from anywhere on the page.
          Toasts move up above it (globals.css, .pos-cart-fab) so an "added" toast never hides it;
          hidden while a dialog is open. */}
      {pos.viewMode !== 'list_view' && !cartOpen && (
        <button
          type="button"
          data-testid="pos-mobile-cart-fab"
          onClick={() => setCartOpen(true)}
          aria-label={`ตะกร้าสินค้า ${formatQty(cart.getItemCount())} ชิ้น ${formatCurrency(cart.getTotal())}`}
          className="pos-cart-fab fixed bottom-4 right-4 z-30 flex [body:has([data-slot=dialog-overlay],[data-slot=sheet-overlay])_&]:hidden h-16 items-center gap-2.5 rounded-full bg-primary pl-5 pr-5 text-white shadow-[0_6px_24px_rgba(0,0,0,0.25)] hover:bg-primary/90 lg:hidden"
        >
          <span className="relative">
            <ShoppingCart className="h-7 w-7" />
            {cart.items.length > 0 && (
              <span data-testid="pos-mobile-cart-count" className="absolute -left-2.5 -top-3 min-w-6 rounded-full bg-rose-500 px-1.5 text-center text-xs font-bold leading-6 text-white ring-2 ring-white tabular-nums">
                {formatQty(cart.getItemCount())}
              </span>
            )}
          </span>
          <span className="flex flex-col items-start leading-tight">
            <span className="text-xs font-semibold opacity-90">ตะกร้า</span>
            <span className="text-base font-bold tabular-nums">{formatCurrency(cart.getTotal())}</span>
          </span>
        </button>
      )}

      <PosDialogs pos={pos} />
    </div>
  );
}
