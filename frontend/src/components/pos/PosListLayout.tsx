'use client';

import { VariantLineNote, VariantPickButton } from './VariantLineParts';
import { PosShopLogo } from './PosShopLogo';
import { startCartBillShare } from '@/lib/pos/bill-image-actions';
import { filterPosProducts } from '@/lib/pos/use-product-filter';
import { SearchMatchHint } from '@/components/common/SearchMatchHint';
import { useOnlineCounts } from '@/lib/online-orders';
import { useState, useRef, useEffect, useEffectEvent, useMemo } from 'react';
import Link from 'next/link';
import { toPricingLine, useCartStore, validateLineDiscount } from '@/lib/store/cart-store';
import { lineDiscountNote } from '@shared/pricing';
import { sellableProducts, useProductStore } from '@/lib/store/product-store';
import { Product, CartItem, ProductUnit } from '@/lib/types';
import { getProductAvailableUnits, getDefaultSelectedUnit } from '@/lib/product-unit-helpers';
import { 
  Grid, Calculator, ChevronDown, Camera, Edit3, Trash2, 
  Clock, User, ShoppingBag, ScanLine, StickyNote, Coins, Image as ImageIcon, MessageCircle, Store,
  ShieldCheck, ShieldAlert, Package, ArrowLeft, LogIn, LogOut, ClipboardList, CreditCard, X, Truck
} from 'lucide-react';
import { printCartPickingSlip } from '@/lib/pos/picking';
import { formatCurrency, formatNumber } from '@/lib/utils';
import { NumpadPopup } from './NumpadPopup';
import { ItemNotePopup } from './ItemNotePopup';
import { SelectUnitModal } from './SelectUnitModal';
import { RedeemPointsModal } from './RedeemPointsModal';
import { Customer, useCustomerById, calculateEarnedPoints } from '@/lib/customer-service';
import { convertThaiToEnBarcode } from '@/lib/thai-barcode-converter';
import { reportUnknownBarcodeScan } from '@/lib/store/unknown-scan-store';
import { toast } from 'sonner';
import { PosLogoutButton } from '@/components/pos/PosLogoutButton';
import { PosCustomerDisplayButton } from '@/components/pos/PosCustomerDisplayButton';
import { PosViewModeSwitch } from '@/components/pos/PosViewModeSwitch';
import { PosCountBadge } from '@/components/pos/PosCountBadge';
import { useDebtorCounts } from '@/lib/pos/debtor-counts';
import { useAuthStore } from '@/lib/store/auth-store';
import { backOfficeHomeFor } from '@/lib/permissions';
import { formatQty, subQty } from '@/lib/qty';
import { useLastTouchedRow } from '@/lib/pos/use-last-touched-row';
import { cartLineKey } from '@/lib/store/cart-last-touched';
import { LastAddedLine } from '@/components/pos/LastAddedLine';
import { addToCart } from '@/lib/pos/pos-add';
import { LineLevelNote, PosLevelControl } from '@/components/pos/PosLevelControl';
import { shownUnitPrice } from '@/lib/pos/price-level';
import { refocusAfterScan, registerScanBox, registerScanHandler } from '@/lib/pos/scan-burst';
import { ProductPhotoButton } from '@/components/products/ProductPhotoButton';
import { openCartPickingCheck } from '@/lib/pos/picking-check-store';
import { useDeliveryFeeDialog } from '@/lib/pos/delivery-fee';

interface PosListLayoutProps {
  viewMode: 'touch_screen' | 'list_view';
  onViewModeChange: (mode: 'touch_screen' | 'list_view') => void;
  onOpenPayment: () => void;
  onOpenSplitPayment: () => void;
  onOpenBillDiscount: () => void;
  onEditItem: (item: CartItem) => void;
  onOpenNumpadQty?: (item: CartItem) => void;
  onSelectCustomer: () => void;
  onOpenHoldBills: () => void;
  onOpenHistory: () => void;
  onOpenBarcodeScan: () => void;
  onOpenDebtPay?: (customer?: Customer | null) => void;
  onOpenCashDrawer?: () => void;
  /** shift controls (open when none is open, close otherwise) */
  shiftOpen?: boolean;
  onOpenShift?: () => void;
  onCloseShift?: () => void;
  onOpenCustomerStock?: () => void;
  onOpenItemClaim?: (item: CartItem) => void;
  selectedCartIndex?: number;
  onSelectCartIndex?: (index: number) => void;
}

/** rows the search dropdown draws at a time (more on scroll / ↓) */
const LIST_PAGE = 30;

export function PosListLayout({
  viewMode,
  onViewModeChange,
  onOpenPayment,
  onOpenSplitPayment,
  onOpenBillDiscount,
  onEditItem,
  onOpenNumpadQty,
  onSelectCustomer,
  onOpenHoldBills,
  onOpenHistory,
  onOpenBarcodeScan,
  onOpenDebtPay,
  onOpenCashDrawer,
  shiftOpen,
  onOpenShift,
  onCloseShift,
  onOpenCustomerStock,
  onOpenItemClaim,
  selectedCartIndex,
  onSelectCartIndex
}: PosListLayoutProps) {
  // new orders (รอรับงาน) + accepted ones to collect: both are in the held-bills sheet (docs/online-orders-accept-then-pay.md)
  const onlinePayable = useOnlineCounts((s) => (s.counts?.payable || 0) + (s.counts?.new || 0));
  const debtorCount = useDebtorCounts((s) => s.counts?.customerCount || 0);
  const cart = useCartStore();
  const heldCount = cart.heldBills.length;
  const backOfficeHome = backOfficeHomeFor(useAuthStore((st) => st.user));
  // disabled products (ปิดการใช้งาน) are not sold
  const allProducts = useProductStore((s) => s.products);
  const products = sellableProducts(allProducts);
  // bill rows find their product (photos) by id; a product disabled after it was put in the bill still shows them
  const productsById = useMemo(() => new Map(allProducts.map((p) => [p.id, p])), [allProducts]);

  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [selectedUnitIndex, setSelectedUnitIndex] = useState(0);
  // the cashier moved the highlight with the arrow keys since the last change of the search text: Enter then adds
  // exactly the highlighted row + unit (not the exact-code match / first result)
  const [arrowPicked, setArrowPicked] = useState(false);
  /** new search text / item added / dropdown closed: highlight back on the first row, its default unit */
  const resetSearchSelection = () => {
    setSelectedIndex(0);
    setSelectedUnitIndex(0);
    setArrowPicked(false);
  };
  const [priceEditItem, setPriceEditItem] = useState<CartItem | null>(null);
  const [discountEditItem, setDiscountEditItem] = useState<CartItem | null>(null);
  const [noteEditItem, setNoteEditItem] = useState<CartItem | null>(null);
  const [unitModalProduct, setUnitModalProduct] = useState<Product | null>(null);
  const [showUnitModal, setShowUnitModal] = useState(false);
  const [showRedeemModal, setShowRedeemModal] = useState(false);
  // re-evaluated whenever the server's customer list is refreshed
  const currentCustomer = useCustomerById(cart.customerId);

  const earnedPointsFromCart = currentCustomer ? calculateEarnedPoints(currentCustomer, cart.getTotal()) : 0;

  const searchInputRef = useRef<HTMLInputElement>(null);
  const scannerInputRef = useRef<HTMLInputElement>(null);
  const [scannerInputValue, setScannerInputValue] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const cartBottomRef = useRef<HTMLDivElement>(null);

  const handleEmptySpaceClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    const isInteractive = target.closest('button, input, select, textarea, a, [role="button"], label, table');
    if (!isInteractive && scannerInputRef.current) {
      scannerInputRef.current.focus();
    }
  };

  // Auto focus hidden scanner input on mount; it is this layout's scan box (standby focus after a sale)
  useEffect(() => {
    if (scannerInputRef.current) {
      scannerInputRef.current.focus();
    }
    return registerScanBox(scannerInputRef.current);
  }, []);

  const findProductByExactCode = (code: string): Product | undefined => {
    if (!code) return undefined;
    return products.find(p => {
      const matchSku = p.sku?.toLowerCase().trim() === code;
      const matchUnitBarcode = p.units?.some(u => u.barcode?.toLowerCase().trim() === code);
      const matchProductBarcodes = p.barcodes?.some((b) => b.barcode?.toLowerCase().trim() === code);
      const availableUnits = getProductAvailableUnits(p);
      const matchAvailBarcode = availableUnits.some(u => u.barcode?.toLowerCase().trim() === code);
      return matchSku || matchUnitBarcode || matchProductBarcodes || matchAvailBarcode;
    });
  };

  // Process barcode scan for PosListLayout (converts Thai Kedmanee to English/Numeric)
  const processBarcodeScan = (scannedBarcode: string, opts: { refocus?: boolean } = {}) => {
    const raw = scannedBarcode.trim();
    if (!raw) return;

    // Raw code first (ASCII SKUs like "RICE-JAS-5KG" stay intact), Thai-keyboard conversion only as fallback
    const convertedCode = convertThaiToEnBarcode(raw).trim();
    let code = raw.toLowerCase();
    let matchedProduct: Product | undefined;
    for (const candidate of [raw.toLowerCase(), convertedCode.toLowerCase()]) {
      matchedProduct = findProductByExactCode(candidate);
      if (matchedProduct) { code = candidate; break; }
    }

    if (matchedProduct) {
      const availableUnits = getProductAvailableUnits(matchedProduct);
      const targetUnit = availableUnits.find(u => u.barcode?.toLowerCase().trim() === code) || getDefaultSelectedUnit(matchedProduct, availableUnits, convertedCode);
      handleSelectProduct(matchedProduct, targetUnit);
      setSearchQuery('');
      setIsSearchOpen(false);
      resetSearchSelection();
    } else {
      reportUnknownBarcodeScan(raw, convertedCode);
    }

    setScannerInputValue('');
    if (opts.refocus !== false) refocusAfterScan(() => scannerInputRef.current, 10);
  };

  // Scroll to (and flash) the line touched last; other cart changes show the end of the list as before
  const cartListRef = useRef<HTMLDivElement>(null);
  const lastTouched = useLastTouchedRow(cartListRef, cartBottomRef, cart.items);
  const lastKey = lastTouched ? cartLineKey(lastTouched) : null;

  // Search dropdown: EVERY match (filterPosProducts, the same rule as the grid view); the list draws LIST_PAGE rows
  // more whenever it is scrolled / arrowed to its end (it used to stop at 10 rows without a word, owner 2026-12-05)
  const allMatches = useMemo(() => (searchQuery.trim() ? filterPosProducts(products, searchQuery, null) : []), [products, searchQuery]);
  const [listShown, setListShown] = useState({ q: '', n: LIST_PAGE });
  const shownCount = listShown.q === searchQuery ? listShown.n : LIST_PAGE;
  const filteredProducts = allMatches.slice(0, shownCount);
  const moreCount = allMatches.length - filteredProducts.length;
  const showMore = () => setListShown({ q: searchQuery, n: shownCount + LIST_PAGE });

  const handleSelectProduct = (product: Product, specificUnit?: ProductUnit) => {
    const availableUnits = getProductAvailableUnits(product);
    const targetUnit = specificUnit || getDefaultSelectedUnit(product, availableUnits, searchQuery);

    if (product.stock < targetUnit.factor) {
      toast.error(`สต๊อกไม่เพียงพอสำหรับหน่วย ${targetUnit.unitName} (คงเหลือ ${product.stock} หน่วยฐาน)`);
      return;
    }

    addToCart(product, targetUnit, { onAdded: () => toast.success(`เพิ่ม ${product.name} (${targetUnit.unitName}) ลงตะกร้าแล้ว`) });
    setSearchQuery('');
    setIsSearchOpen(false);
    resetSearchSelection();
  };

  // scanner bursts caught by the POS page's global detector (another field / a dialog) use this layout's add flow;
  // the focus stays where the cashier is (docs/pos-keyboard-scan.md)
  const detectedScan = useEffectEvent((code: string) => {
    const active = document.activeElement;
    processBarcodeScan(code, { refocus: !active || active === document.body || !active.closest('[role="dialog"], [role="alertdialog"], input, textarea, select') });
  });
  useEffect(() => registerScanHandler((code) => detectedScan(code)), []);

  useEffect(() => {
    if (isSearchOpen && dropdownRef.current) {
      const activeElement = dropdownRef.current.children[selectedIndex] as HTMLElement;
      if (activeElement) {
        activeElement.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [selectedIndex, isSearchOpen]);

  // the highlighted row (kept inside the current results) and its units
  const rowIndex = Math.min(selectedIndex, Math.max(0, filteredProducts.length - 1));
  const rowUnits = filteredProducts[rowIndex] ? getProductAvailableUnits(filteredProducts[rowIndex]) : [];
  const unitIndex = Math.min(selectedUnitIndex, Math.max(0, rowUnits.length - 1));

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const open = isSearchOpen && filteredProducts.length > 0;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent?.stopImmediatePropagation?.();
        const n = filteredProducts.length;
        // ↓ on the last drawn row draws the next rows instead of jumping back to the top
        if (e.key === 'ArrowDown' && rowIndex === n - 1 && moreCount > 0) {
          showMore();
          setSelectedIndex(n);
        } else {
          setSelectedIndex((rowIndex + (e.key === 'ArrowDown' ? 1 : -1) + n) % n);
        }
        setSelectedUnitIndex(0);
        setArrowPicked(true);
      }
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      if (open) {
        e.preventDefault();
        const next = e.key === 'ArrowRight' ? Math.min(rowUnits.length - 1, unitIndex + 1) : Math.max(0, unitIndex - 1);
        setSelectedIndex(rowIndex);
        setSelectedUnitIndex(next);
        setArrowPicked(true);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.repeat) return;
      const raw = searchQuery.trim();
      if (!raw) return;

      // an arrow-key choice always wins: exactly the highlighted row and unit (owner 2026-11-25)
      const picked = arrowPicked && open ? filteredProducts[rowIndex] : undefined;
      if (picked) {
        handleSelectProduct(picked, rowUnits[unitIndex] || getDefaultSelectedUnit(picked, rowUnits, searchQuery));
        return;
      }

      const matchedBarcode = findProductByExactCode(raw.toLowerCase()) || findProductByExactCode(convertThaiToEnBarcode(raw).toLowerCase().trim());

      if (matchedBarcode) {
        processBarcodeScan(raw);
      } else if (filteredProducts.length > 0) {
        const p = filteredProducts[rowIndex];
        const availableUnits = getProductAvailableUnits(p);
        const targetUnit = availableUnits[unitIndex] || getDefaultSelectedUnit(p, availableUnits, searchQuery);
        handleSelectProduct(p, targetUnit);
      } else if (!/\s/.test(raw) && raw.length >= 4) {
        reportUnknownBarcodeScan(raw, convertThaiToEnBarcode(raw));
        setSearchQuery('');
        setIsSearchOpen(false);
        resetSearchSelection();
      } else {
        toast.error(`ไม่พบสินค้า: ${raw}`);
      }
    } else if (e.key === 'Escape') {
      setIsSearchOpen(false);
      resetSearchSelection();
    }
  };

  // Page-level POS shortcuts (F9, F10, F12, Ctrl+H, Ctrl+M, Ctrl+E, Ctrl+P, F2-F5, F8) are handled by
  // `usePosKeyboard` in `usePosController`, which guards against open dialogs and key repeat.

  return (
    <div className="flex flex-col h-full w-full bg-slate-100 text-slate-900 overflow-hidden font-sans" onClick={handleEmptySpaceClick}>
      
      {/* ─── EDITING ORDER BANNER ─── */}
      {cart.editingOrderId && (
        <div className="bg-indigo-600 text-white px-5 py-2.5 flex items-center justify-between shadow-md shrink-0">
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

      {/* ─── WALK-IN BILL AT ANOTHER PRICE LEVEL (chosen at the start of the bill or with Ctrl+M) ─── */}
      {!cart.customerId && cart.priceLevel > 1 && (
        <div className="flex items-center gap-3 border-b-2 border-sky-500 bg-sky-50/90 px-4 py-2 sm:px-5">
          <span className="flex items-center gap-1.5 text-sm font-medium text-slate-700"><User className="w-4 h-4 text-sky-600" /> ลูกค้าทั่วไป</span>
          <PosLevelControl />
        </div>
      )}

      {/* ─── CUSTOMER TOP BAR (Dynamic Customer Loyalty & Points) ─── */}
      {cart.customerId && (
        <div className="bg-sky-50/90 px-4 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 border-b-2 border-sky-500 shadow-2xs">
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <span className="text-slate-700 text-xs sm:text-sm font-bold flex items-center gap-1.5">
              <User className="w-4 h-4 text-sky-600" /> สมาชิก:
            </span>
            <span className="text-slate-900 font-extrabold text-sm sm:text-base bg-white px-3 py-0.5 rounded-lg border border-slate-200 shadow-2xs">
              {cart.customerName}
            </span>
            {currentCustomer?.type === 'COMPANY' && (
              <span className="text-xs bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold px-1.5 py-0.5 rounded">
                🏢 บริษัท
              </span>
            )}
            <PosLevelControl />
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700 bg-white/90 px-2.5 py-0.5 rounded-lg border border-slate-200">
              <span>แต้มสะสม:</span>
              <b className="text-amber-700 font-black">{(currentCustomer?.points ?? 0).toLocaleString()} แต้ม</b>
              {earnedPointsFromCart > 0 && (
                <span className="text-emerald-600 font-extrabold text-xs">
                  (บิลนี้ได้ +{earnedPointsFromCart} แต้ม)
                </span>
              )}
            </div>
            {cart.getPointsDiscountAmount() > 0 && (
              <div className="flex items-center gap-1 text-xs font-black bg-amber-100 text-amber-900 border border-amber-300 px-2.5 py-0.5 rounded-lg">
                <span>🎁 ใช้ {cart.pointsUsed.toLocaleString()} แต้ม ลด {formatCurrency(cart.getPointsDiscountAmount())}</span>
              </div>
            )}
            {currentCustomer?.currentDebt && currentCustomer.currentDebt > 0 ? (
              <button
                type="button"
                onClick={() => onOpenDebtPay?.(currentCustomer)}
                className="flex items-center gap-1.5 text-xs font-extrabold bg-rose-100 hover:bg-rose-200 text-rose-900 border border-rose-300 px-2.5 py-0.5 rounded-lg transition-colors cursor-pointer"
                title="คลิกเพื่อรับชำระหนี้/เงินเชื่อของสมาชิกรายนี้"
              >
                <span>ค้างชำระ: {formatCurrency(currentCustomer.currentDebt)}</span>
                <span className="bg-rose-600 text-white text-xs px-1.5 py-0.5 rounded shadow-2xs font-bold">รับชำระ</span>
              </button>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {(currentCustomer?.currentDebt ?? 0) > 0 && currentCustomer && (
              <button
                type="button"
                onClick={() => onOpenDebtPay?.(currentCustomer)}
                className="bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg shadow-2xs transition-colors flex items-center gap-1 cursor-pointer"
              >
                <span>💳 รับชำระหนี้</span>
              </button>
            )}
            <button 
              type="button"
              onClick={() => setShowRedeemModal(true)}
              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-3 py-1.5 rounded-lg shadow-2xs transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span>{cart.getPointsDiscountAmount() > 0 ? '✏️ ปรับแต้มส่วนลด' : '🎁 ใช้แต้มลดราคา'}</span>
            </button>
            <button 
              type="button"
              onClick={() => cart.setCustomer(null, null)} 
              title="ยกเลิกการเลือกสมาชิก"
              className="text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-full w-6 h-6 flex items-center justify-center transition-colors border border-slate-200 bg-white cursor-pointer"
            >
              &times;
            </button>
          </div>
        </div>
      )}

      {/* ─── 1. TOP CONTROL & DIGITAL LED DISPLAY BAR ─── */}
      <div className="bg-white p-3 sm:p-4 border-b border-slate-200 flex items-start gap-3 shrink-0 shadow-sm">
        {/* Program logo = back to main menu; under it the customer display (iPad) button (the bottom bar is full at 1093 px) */}
        <div className="shrink-0 flex flex-col items-center gap-2.5">
{backOfficeHome ? (
        <Link
          href={backOfficeHome}
          className="shrink-0 block w-13 h-13 rounded-xl overflow-hidden shadow-sm ring-1 ring-slate-200 hover:ring-2 hover:ring-indigo-400 transition-all"
          title="กลับไปเมนูหลัก"
          aria-label="กลับไปเมนูหลัก"
        >
          <PosShopLogo className="w-full h-full bg-white object-contain p-1" />
        </Link>
        ) : (
          <PosShopLogo className="shrink-0 block w-13 h-13 rounded-xl bg-white object-contain p-1 shadow-sm ring-1 ring-slate-200" />
        )}
          <PosCustomerDisplayButton iconOnly className="w-13 !h-13 justify-center !px-0" />
        </div>
      <div className="flex-1 min-w-0 grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-center">
        
        {/* Left Search & Note Input Area (4 cols) */}
        <div className="lg:col-span-4 flex flex-col gap-2.5">
          {/* Note Input */}
          <div className="flex items-center bg-white rounded-xl h-13 shadow-sm border border-slate-300 overflow-hidden">
            <div className="bg-[#9aa0ac] w-14 h-full flex items-center justify-center shrink-0">
               <Grid className="w-6 h-6 text-white" />
            </div>
            <input 
              type="text"
              placeholder="ระบุโน้ต"
              value={cart.note || ''}
              onChange={(e) => cart.setNote?.(e.target.value)}
              className="w-full text-base font-bold outline-none bg-transparent px-3.5 text-slate-900 placeholder:text-slate-400"
            />
          </div>

          {/* Hidden input dedicated for Barcode Scanner (Invisible to user, captures scanner input & converts Thai to English) */}
          <input
            ref={scannerInputRef}
            data-barcode-input=""
            type="text"
            value={scannerInputValue}
            onChange={(e) => setScannerInputValue(e.target.value)}
            // only a scanner types here: a stray key left when the focus moved away is not part of the next code
            onBlur={() => setScannerInputValue('')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                const raw = scannerInputValue.trim();
                setScannerInputValue('');
                if (raw) {
                  processBarcodeScan(raw);
                }
              }
            }}
            className="sr-only absolute -top-[9999px] -left-[9999px] opacity-0 pointer-events-none w-0 h-0"
            tabIndex={-1}
            aria-hidden="true"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />

          {/* Search/Barcode Dropdown Box */}
          <div className="relative">
            <div className="flex items-center bg-white rounded-xl h-13 shadow-sm border-2 border-sky-500 overflow-hidden focus-within:ring-2 focus-within:ring-sky-400">
              <div className="bg-sky-500 w-14 h-full flex items-center justify-center shrink-0">
                 <Calculator className="w-6 h-6 text-white" />
              </div>
              <input 
                ref={searchInputRef}
                type="text"
                placeholder="ชื่อ / ซีเรียล / บาร์โค้ด"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setIsSearchOpen(true); resetSearchSelection(); }}
                onKeyDown={handleSearchKeyDown}
                onFocus={() => setIsSearchOpen(true)}
                className="w-full text-base sm:text-lg font-bold outline-none bg-transparent px-3.5 text-slate-900 placeholder:text-slate-400"
              />
              {searchQuery && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setSearchQuery('');
                    setIsSearchOpen(false);
                    resetSearchSelection();
                    searchInputRef.current?.focus();
                  }}
                  className="mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                  aria-label="ล้างคำค้นหา"
                  title="ล้างคำค้นหา"
                  data-testid="pos-search-clear"
                >
                  <X className="h-5 w-5" />
                </button>
              )}
              <button 
                type="button"
                onClick={onOpenBarcodeScan}
                className="px-3 h-full bg-white hover:bg-slate-50 border-l border-slate-200 text-slate-500 hover:text-sky-600 transition-colors flex items-center"
                aria-label="เปิดกล้องสแกนบาร์โค้ด"
                title="เปิดกล้องสแกนบาร์โค้ด"
              >
                <Camera className="w-5 h-5" />
              </button>
            </div>

            {/* Dropdown Results */}
            {isSearchOpen && filteredProducts.length > 0 && (
              <div
                ref={dropdownRef}
                data-testid="pos-search-results"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  if (moreCount > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 120) showMore();
                }}
                className="absolute left-0 top-full mt-1.5 w-full bg-white text-slate-900 rounded-xl shadow-2xl border border-slate-200 z-50 overflow-hidden max-h-80 overflow-y-auto divide-y divide-slate-100"
              >
                {filteredProducts.map((p, idx) => {
                  const availableUnits = getProductAvailableUnits(p);
                  const isCurrentRow = idx === rowIndex;
                  const defaultUnit = getDefaultSelectedUnit(p, availableUnits, searchQuery);

                  return (
                    <div
                      key={p.id}
                      data-testid="pos-search-row"
                      data-current={isCurrentRow ? 'true' : undefined}
                      onClick={() => {
                        const targetUnit = isCurrentRow && availableUnits[unitIndex] ? availableUnits[unitIndex] : defaultUnit;
                        handleSelectProduct(p, targetUnit);
                      }}
                      className={`p-3.5 text-sm flex items-center justify-between cursor-pointer transition-all ${isCurrentRow ? 'bg-sky-100/90 text-sky-950 font-bold border-l-4 border-l-sky-600 shadow-xs' : 'hover:bg-slate-50'}`}
                    >
                      <div className="flex-1 min-w-0 pr-3">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {/* photo icon (owner 2026-12-17): opens the photos, never adds the item */}
                          <ProductPhotoButton product={p} name={p.name} />
                          <div className="font-extrabold text-base text-slate-900 truncate">{p.name}</div>
                        </div>
                        <SearchMatchHint product={p} query={searchQuery} />
                        <div className="text-xs text-slate-500 font-mono flex items-center gap-1.5">
                          <span>SKU: {p.sku}</span>
                          <span>·</span>
                          <span>สต็อก:</span>
                          {Number(p.stock ?? 0) < 0 ? (
                            <span className="font-extrabold text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200 shadow-2xs">
                              🔻 {p.stock} {p.unit || 'ชิ้น'}
                            </span>
                          ) : Number(p.stock ?? 0) === 0 ? (
                            <span className="font-bold text-rose-600">0 {p.unit || 'ชิ้น'}</span>
                          ) : (
                            <span className="font-semibold text-slate-700">{p.stock} {p.unit || 'ชิ้น'}</span>
                          )}
                        </div>
                      </div>

                      {/* Unit Selector Pills */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        {availableUnits.map((u, uIdx) => {
                          const isOutOfStock = p.stock < u.factor;
                          // the highlighted row's chosen unit is the strong pill (what Enter adds); other rows only
                          // hint their default unit, so the eye never mistakes them for the choice
                          const isChosen = isCurrentRow && uIdx === unitIndex;
                          const isDefaultHint = !isCurrentRow && defaultUnit.unitName === u.unitName;

                          return (
                            <button
                              key={u.id || u.unitName}
                              type="button"
                              disabled={isOutOfStock}
                              aria-pressed={isChosen}
                              data-testid="pos-search-unit"
                              data-chosen={isChosen ? 'true' : undefined}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectProduct(p, u);
                              }}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border flex items-center gap-1 cursor-pointer ${
                                isOutOfStock
                                  ? 'opacity-40 bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed line-through'
                                  : isChosen
                                  ? 'bg-sky-600 text-white border-sky-600 font-black shadow-md ring-2 ring-sky-400 scale-105'
                                  : isDefaultHint
                                  ? 'bg-sky-50 text-sky-800 border-sky-300'
                                  : 'bg-white hover:bg-sky-50 text-slate-700 border-slate-300'
                              }`}
                            >
                              <span>{u.unitName}</span>
                              <span className="font-mono opacity-90">{formatCurrency(shownUnitPrice(p, u, cart.priceLevel))}</span>
                              {isOutOfStock && <span className="text-[9px] text-red-500 font-bold ml-0.5">(หมด)</span>}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
                {/* last child (rows keep their child index for scrollIntoView) */}
                <div className="sticky bottom-0 flex items-center justify-between gap-2 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-600" data-testid="pos-search-count">
                  <span>
                    {moreCount > 0 ? `แสดง ${filteredProducts.length} จาก ${allMatches.length} รายการ · เลื่อนลงหรือกด ↓ เพื่อดูเพิ่ม` : `พบ ${allMatches.length} รายการ`}
                  </span>
                  {moreCount > 0 && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={showMore}
                      className="h-7 shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 font-bold text-sky-700 hover:bg-sky-50"
                    >
                      แสดงเพิ่ม
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Center High-Contrast Black Digital LED Display (5 cols) */}
        <div className="lg:col-span-5 bg-slate-950 rounded-2xl p-4 sm:p-5 text-white flex items-center justify-between border-2 border-slate-900 shadow-2xl h-[112px]">
          <div className="flex flex-col justify-center h-full space-y-0.5">
            <span className="text-xs sm:text-sm text-slate-300 font-bold">ราคารวม {formatCurrency(cart.getSubtotal())}</span>
            {cart.getBillDiscountAmount() > 0 && (
              <span className="text-xs text-rose-400 font-bold">ลดท้ายบิล -{formatCurrency(cart.getBillDiscountAmount())}</span>
            )}
            {cart.getPointsDiscountAmount() > 0 && (
              <span className="text-xs text-amber-400 font-extrabold">ลดแต้ม ({cart.pointsUsed.toLocaleString()} แต้ม) -{formatCurrency(cart.getPointsDiscountAmount())}</span>
            )}
            {cart.getClaimDiscountAmount() > 0 && (
              <span className="text-xs text-emerald-400 font-extrabold">ลดเคลมสินค้า -{formatCurrency(cart.getClaimDiscountAmount())}</span>
            )}
          </div>
          <div className="flex flex-col items-end justify-center h-full">
            <span className="text-xs text-slate-300 font-bold mb-0.5 uppercase tracking-wider">รวมสุทธิ</span>
            <span className="text-5xl lg:text-6xl font-black text-[#00ff00] font-sans drop-shadow-[0_0_12px_rgba(0,255,0,0.85)] leading-none">
              {formatCurrency(cart.getTotal())}
            </span>
          </div>
        </div>

        {/* Right Discount & Payment Action Buttons (3 cols) */}
        <div className="lg:col-span-3 flex flex-col gap-2.5">
          {/* Bill Discount Bar + delivery fee (owner 2026-12-11: both are bill-level amounts) */}
          <div className="flex gap-2.5">
          <div 
            onClick={onOpenBillDiscount}
            className="flex-1 min-w-0 flex items-center justify-between gap-2 bg-white text-slate-800 rounded-xl px-4 h-13 shadow-sm border border-slate-300 cursor-pointer hover:bg-slate-50 hover:border-slate-400 transition-all"
          >
            <div className="flex items-center gap-1.5 text-base font-extrabold text-slate-800">
              <span>ลด ฿</span>
              <ChevronDown className="w-5 h-5 text-slate-400" />
            </div>
            <span className="text-base sm:text-lg font-black text-red-600 font-mono">
              {cart.getBillDiscountAmount() > 0 ? formatNumber(cart.getBillDiscountAmount()) : '0.00'}
            </span>
          </div>
          <button
            type="button"
            data-testid="pos-delivery-fee-btn"
            onClick={() => useDeliveryFeeDialog.getState().setOpen(true)}
            className="shrink-0 flex items-center justify-center gap-1.5 bg-white hover:bg-slate-50 text-slate-800 font-extrabold text-sm sm:text-base h-13 px-3 rounded-xl shadow-sm border border-slate-300 hover:border-slate-400 transition-all whitespace-nowrap"
            title="ใส่ค่าส่งในบิล — สมาชิกใช้ค่าส่งของสมาชิกเป็นค่าเริ่มต้น (F7)"
          >
            <Truck className="hidden xl:block w-4 h-4" />
            <span>ค่าส่ง</span>
            <span className="hidden 2xl:inline text-xs opacity-80 font-normal">(F7)</span>
          </button>
          </div>

          {/* Payment Buttons */}
          <div className="flex gap-2.5">
            <button 
              onClick={onOpenPayment}
              disabled={cart.items.length === 0}
              className="flex-[2] bg-sky-500 hover:bg-sky-600 disabled:opacity-50 text-white font-black text-lg sm:text-xl h-13 rounded-xl shadow-md flex items-center justify-center gap-1.5 transition-all"
            >
              <span>ชำระเงิน</span>
              <span className="text-xs opacity-90 font-semibold">(F12)</span>
            </button>
            <button 
              onClick={onOpenSplitPayment}
              disabled={cart.items.length === 0}
              className="flex-1 bg-white hover:bg-slate-50 disabled:opacity-50 text-sky-600 font-bold text-xs sm:text-sm leading-tight h-13 px-1 rounded-xl shadow-sm border border-slate-300 transition-colors flex items-center justify-center text-center"
            >
              ชำระหลาย<br/>ช่องทาง
            </button>
          </div>
        </div>
      </div>
      </div>

      {/* last scan / add, readable without looking at the list */}
      {cart.items.length > 0 && lastKey && (
        <div className="shrink-0 border-b border-slate-200 bg-white px-3 py-1.5 sm:px-4">
          <LastAddedLine className="w-fit max-w-full text-sm" />
        </div>
      )}

      {/* ─── 2. MAIN TABLE CONTENT AREA ─── */}
      <div ref={cartListRef} className="flex-1 overflow-y-auto scroll-py-4 bg-white p-3 sm:p-4">
        {cart.items.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-slate-400 min-h-64 py-12">
            {/* empty bill: the shop logo (ตั้งค่า > ข้อมูลร้าน) and how to start */}
            <div className="border-2 border-dashed border-sky-300 rounded-2xl p-8 sm:p-12 flex flex-col items-center justify-center bg-sky-50/40 shadow-sm max-w-lg w-full">
              <PosShopLogo className="mb-4 h-40 w-40 object-contain" />
              <p className="text-sm text-slate-500 font-semibold text-center">
                ยิงบาร์โค้ดด้วยเครื่องสแกน หรือค้นหาชื่อสินค้าเพื่อเพิ่มลงรายการ
              </p>
            </div>
          </div>
        ) : (
          <div className="w-full space-y-3">
            {/* Pending Claims Discount Banner */}
            {cart.pendingClaims && cart.pendingClaims.length > 0 && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-xs shadow-xs space-y-1.5 animate-in fade-in">
                <div className="flex items-center justify-between text-amber-900 font-bold">
                  <span className="flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-amber-600" />
                    มีส่วนลดเคลมรอหักในบิลนี้ ({cart.pendingClaims.length} รายการ):
                  </span>
                  <span className="text-sm font-black text-amber-700">
                    -{formatCurrency(cart.getClaimDiscountAmount())}
                  </span>
                </div>
                <div className="text-[11px] text-amber-800">
                  * สิทธิ์เคลมจะยังไม่ถูกตัดจนกว่าจะชำระเงินเสร็จสิ้น หากยกเลิกบิลสิทธิ์เคลมจะคงเดิม 100%
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {cart.pendingClaims.map((pc) => (
                    <span key={pc.id} className="inline-flex items-center gap-1 bg-white px-2 py-0.5 rounded-md border border-amber-200 text-[10px] text-slate-700 font-medium">
                      <span>{pc.productName} ({formatQty(pc.quantity)} {pc.unitName})</span>
                      <button
                        type="button"
                        onClick={() => {
                          cart.removePendingClaim(pc.id);
                          toast.info(`ยกเลิกส่วนลดเคลม ${pc.productName} แล้ว`);
                        }}
                        className="text-slate-400 hover:text-red-600 font-bold ml-1 text-xs"
                        title="ยกเลิกส่วนลดรายการนี้"
                      >
                        &times;
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="w-full overflow-x-auto border border-slate-200 rounded-xl shadow-sm">
            <table className="w-full text-left">
                <thead className="text-sm font-bold text-slate-700 border-b-2 border-slate-200 bg-slate-50/90 sticky top-0 z-10">
                  <tr>
                    <th className="py-3.5 px-4 font-bold w-2/5">ชื่อรายการสินค้า <span className="font-semibold text-slate-500 text-xs">({cart.items.length} รายการ, {cart.getItemCount()} ชิ้น)</span></th>
                    <th className="py-3.5 px-4 font-bold text-right">ราคา/หน่วย</th>
                    <th className="py-3.5 px-4 font-bold text-center w-28">จำนวน</th>
                    <th className="py-3.5 px-4 font-bold text-center">ส่วนลด/หน่วย</th>
                    <th className="py-3.5 px-4 font-bold text-right">ราคารวม</th>
                    <th className="py-3.5 px-4 font-bold text-center w-28">จัดการ</th>
                  </tr>
                </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {cart.items.map((item, idx) => {
                  const lineTotal = cart.getItemLineTotal(item);
                  const effectivePrice = cart.getEffectivePrice(item);
                  const discountNote = lineDiscountNote(toPricingLine(item));
                  const isSelected = idx === selectedCartIndex;
                  const lineKey = cartLineKey(item);
                  const isLast = lineKey === lastKey;

                  return (
                    <tr 
                      key={lineKey} 
                      id={`classic-list-cart-item-${idx}`}
                      data-line-key={lineKey}
                      data-last-added={isLast ? 'true' : undefined}
                      onClick={() => onSelectCartIndex?.(idx)}
                      className={`transition-colors motion-reduce:transition-none cursor-pointer ${
                        isSelected 
                          ? `bg-sky-100/80 font-bold border-l-4 border-l-sky-600 shadow-2xs${isLast ? ' pos-last-added' : ''}` 
                          : isLast
                            ? 'pos-last-added'
                            : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="py-4 px-4 text-slate-900">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-2">
                            <span className="text-slate-500 font-bold text-base min-w-[24px]">
                              {isSelected ? <span className="text-sky-600 text-lg">👉</span> : `${idx + 1}.`}
                            </span>
                            <ProductPhotoButton product={productsById.get(item.productId)} name={item.name} />
                            <span className="text-base sm:text-lg font-bold text-slate-900 leading-snug">{item.name}</span>
                            {item.customPrice === null && !item.fixedPrice && <LineLevelNote lineLevel={item.priceLevel} />}
                          </div>
                          {item.claimQuantity !== undefined && item.claimQuantity > 0 && (
                            <span className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md font-bold mt-0.5 inline-flex items-center gap-1 w-fit ml-8">
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                              <span>เคลมฟรี {formatQty(item.claimQuantity)} {item.unitName} (คิดเงิน {formatQty(Math.max(0, subQty(item.quantity, item.claimQuantity)))} {item.unitName})</span>
                            </span>
                          )}
                          {item.priceNotice && (
                            <span data-testid="pos-line-price-notice" className="text-xs text-sky-800 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded-md font-medium mt-0.5 inline-block w-fit ml-8">
                              {item.priceNotice}
                            </span>
                          )}
                          {item.itemNote && (
                            <span className="text-xs text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md font-medium mt-0.5 inline-block w-fit ml-8">
                              📝 โน้ต: {item.itemNote}
                            </span>
                          )}
                          <div className="ml-8 flex flex-wrap items-center gap-2 empty:hidden">
                            <VariantLineNote item={item} className="mt-0" />
                            <VariantPickButton item={item} onBefore={() => onSelectCartIndex?.(idx)} />
                          </div>
                        </div>
                      </td>
                      <td className="py-4 px-4 text-right font-bold text-slate-800 text-base sm:text-lg">
                        <div className="flex items-center justify-end gap-1.5 cursor-pointer hover:text-sky-600" onClick={() => setPriceEditItem(item)} title="คลิกเพื่อแก้ไขราคาต่อหน่วย (F4)">
                          <span>{formatCurrency(effectivePrice)}</span>
                          <Edit3 className="w-4 h-4 text-slate-400 hover:text-sky-600" />
                        </div>
                      </td>
                      <td className="relative py-4 px-4 text-center">
                        {isLast && lastTouched && lastTouched.delta !== 0 && (
                          <span key={lastTouched.seq} className="pos-qty-bump" style={{ top: 4, right: 4 }} data-testid="pos-qty-bump" aria-hidden="true">
                            {lastTouched.delta > 0 ? '+' : '−'}{formatQty(Math.abs(lastTouched.delta))}
                          </span>
                        )}
                        <div 
                          data-qty-cell
                          onClick={() => onOpenNumpadQty?.(item)}
                          className="inline-flex items-center border border-slate-300 rounded-lg bg-white overflow-hidden shadow-sm h-10 w-24 cursor-pointer hover:border-sky-500 hover:bg-sky-50 transition-all"
                          title="คลิกเพื่อแก้ไขจำนวนด้วย Numpad (F2)"
                        >
                          <span className="w-full text-center font-extrabold text-slate-900 text-base">{formatQty(item.quantity)}</span>
                          <span className="px-2 text-xs font-semibold text-slate-600 border-l border-slate-300 h-full flex items-center bg-slate-50 whitespace-nowrap">{item.unitName}</span>
                        </div>
                      </td>
                      <td className="py-4 px-4 text-center">
                        <div className="inline-flex items-center border border-slate-300 rounded-lg bg-white overflow-hidden shadow-sm h-10 w-32 focus-within:border-sky-500 hover:border-sky-400 transition-all">
                          <span 
                            onClick={() => setDiscountEditItem(item)}
                            className="flex-1 text-sm font-extrabold text-slate-900 text-right pr-2 cursor-pointer hover:text-sky-600 truncate h-full flex items-center justify-end"
                            title="คลิกเพื่อระบุส่วนลดต่อหน่วยด้วย Numpad (F3)"
                            data-testid="pos-line-discount-value"
                          >
                            {item.discountValue > 0 ? formatNumber(item.discountValue) : '0'}
                          </span>
                          <select
                            value={item.discountType === 'percent' ? 'percent' : item.discountType === 'baht_line' ? 'baht_line' : 'baht'}
                            onChange={(e) => {
                              const newType = e.target.value as 'baht' | 'percent';
                              // a legacy whole-line amount is not a per-unit amount: start the new kind from 0
                              const value = item.discountType === 'baht_line' ? 0 : item.discountValue;
                              cart.setItemDiscount(item.productId, newType, value, item.unitId);
                            }}
                            className="px-1.5 bg-slate-100 hover:bg-slate-200 border-l border-slate-300 text-slate-800 h-full flex items-center font-extrabold text-xs outline-none cursor-pointer"
                            title="เลือกชนิดส่วนลด (บาทต่อหน่วย หรือ % ของรายการ)"
                            aria-label="ชนิดส่วนลดต่อหน่วย"
                          >
                            <option value="baht">฿/หน่วย</option>
                            <option value="percent">%</option>
                            {item.discountType === 'baht_line' && <option value="baht_line">฿ ทั้งรายการ</option>}
                          </select>
                        </div>
                        {discountNote && (
                          <div className="mt-1 text-xs font-bold text-rose-700 whitespace-nowrap" data-testid="pos-line-discount-note">{discountNote}</div>
                        )}
                      </td>
                      <td className="py-4 px-4 text-right font-black text-slate-900 text-lg sm:text-xl">
                        {formatCurrency(lineTotal)}
                      </td>
                      <td className="py-4 px-4 text-center">
                        <div className="flex items-center justify-center gap-1">
                          <button 
                            type="button"
                            onClick={() => onOpenItemClaim?.(item)} 
                            className={`p-2 rounded-lg transition-colors ${
                              item.claimQuantity && item.claimQuantity > 0
                                ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                                : 'text-slate-400 hover:text-indigo-600 hover:bg-indigo-50'
                            }`}
                            title="ระบุสินค้าเคลมฟรีในรายการนี้"
                          >
                            <ShieldCheck className="w-5 h-5" />
                          </button>
                          <button 
                            type="button"
                            onClick={() => setNoteEditItem(item)} 
                            className="p-2 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                            title="ระบุโน้ตประจำรายการ"
                          >
                            <StickyNote className="w-5 h-5" />
                          </button>
                          <button 
                            type="button"
                            onClick={() => cart.removeItem(item.productId, item.unitId)} 
                            className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                            title="ลบรายการ (Del)"
                          >
                            <Trash2 className="w-5 h-5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            
            {/* Keyboard Shortcuts Helper Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-slate-100 border-t border-slate-200 text-xs font-semibold text-slate-700">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="bg-sky-600 text-white px-2 py-0.5 rounded text-[10px] font-bold">
                  ⌨️ คีย์ลัดรายการ
                </span>
                <span>[↑ / ↓] เลือกแถว</span>
                <span>•</span>
                <span className="bg-white px-1.5 py-0.5 rounded border border-slate-300 font-bold">[F2] แก้ไขจำนวน</span>
                <span>•</span>
                <span className="bg-white px-1.5 py-0.5 rounded border border-slate-300 font-bold">[F3] ส่วนลด/หน่วย</span>
                <span>•</span>
                <span className="bg-white px-1.5 py-0.5 rounded border border-slate-300 font-bold">[F4] แก้ไขราคา</span>
                <span>•</span>
                <span className="bg-white px-1.5 py-0.5 rounded border border-slate-300 font-bold">[Shift+F2] สี/ลาย</span>
                <span>•</span>
                <span>[+ / -] ปรับจำนวน</span>
                <span>•</span>
                <span>[Del] ลบ</span>
              </div>
              {cart.items.length > 0 && (
                <div className="font-mono text-xs bg-white px-2.5 py-0.5 rounded border border-slate-300 font-bold">
                  รายการที่ {(selectedCartIndex ?? 0) + 1} จาก {cart.items.length}
                </div>
              )}
            </div>
            <div ref={cartBottomRef} />
          </div>
          </div>
        )}
      </div>

      {/* ─── 3. BOTTOM ACTION SHORTCUTS BAR ─── */}
      <div data-testid="pos-list-action-bar" className="bg-white border-t border-slate-200 px-4 py-2 flex flex-wrap items-center gap-2 text-xs sm:text-sm shrink-0 shadow-lg">
        <div className="flex flex-1 flex-wrap items-center gap-2 min-w-0">
          <button 
            type="button"
            onClick={onOpenHistory} 
            title="ประวัติการขาย (Ctrl+H)"
            className="flex items-center gap-1.5 bg-amber-500 hover:bg-amber-600 text-white font-extrabold px-2 xl:px-3 py-2.5 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0"
          >
            <Clock className="hidden 2xl:block w-4 h-4" />
            <span>ประวัติ</span>
            <span className="hidden 2xl:inline text-xs opacity-80 font-normal">(Ctrl+H)</span>
          </button>
          
          <button 
            type="button"
            onClick={onSelectCustomer} 
            title="เลือกลูกค้า / สมาชิก (Ctrl+M)"
            className="flex items-center gap-1.5 bg-sky-500 hover:bg-sky-600 text-white font-extrabold px-2 xl:px-3 py-2.5 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0"
          >
            <User className="hidden 2xl:block w-4 h-4" />
            <span>ลูกค้า</span>
            <span className="hidden 2xl:inline text-xs opacity-80 font-normal">(Ctrl+M)</span>
          </button>

          <button
            type="button"
            data-testid="pos-debtors-btn"
            onClick={() => onOpenDebtPay?.(null)}
            title={debtorCount > 0 ? `รับชำระเงินจากลูกหนี้ / ออกใบวางบิล (มีลูกหนี้ค้างชำระ ${debtorCount} ราย)` : 'รับชำระเงินจากลูกหนี้ / ออกใบวางบิล'}
            className="relative flex items-center gap-1.5 bg-teal-600 hover:bg-teal-700 text-white font-extrabold px-2 xl:px-3 py-2.5 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0"
          >
            <PosCountBadge count={debtorCount} testId="pos-debtors-badge" />
            <CreditCard className="hidden 2xl:block w-4 h-4" />
            <span>ลูกหนี้</span>
          </button>

          <button 
            type="button"
            onClick={onOpenCustomerStock} 
            className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold px-2 xl:px-3 py-2.5 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0"
            title="เปิดคลังสินค้าลูกค้า & สิทธิ์เคลม"
          >
            <Package className="hidden 2xl:block w-4 h-4" />
            <span>สิทธิ์เคลม</span>
          </button>
          
          <button 
            type="button"
            onClick={() => cart.clearCart()} 
            title="ล้างตะกร้า (Ctrl+E)"
            className="flex items-center gap-1.5 bg-rose-500 hover:bg-rose-600 text-white font-extrabold px-2 xl:px-3 py-2.5 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0"
          >
            <Trash2 className="hidden 2xl:block w-4 h-4" />
            <span>เคลียร์</span>
            <span className="hidden 2xl:inline text-xs opacity-80 font-normal">(Ctrl+E)</span>
          </button>

          {/* one button (owner 2026-12-10): items in the bill = hold it; empty bill = the held bills + online orders to collect */}
          <button
            type="button"
            data-testid="pos-held-btn"
            onClick={() => {
              if (cart.items.length > 0) {
                const online = !!cart.onlineOrderId; // saved back to the order, holdBill says so
                cart.holdBill();
                if (!online) toast.success('📌 พักบิลปัจจุบันเรียบร้อยแล้ว');
              } else {
                onOpenHoldBills();
              }
            }}
            title={cart.items.length > 0
              ? 'พักบิลนี้ไว้ก่อน (F10 / Ctrl+P)'
              : `เปิดบิลที่พักไว้${heldCount ? ` (${heldCount} บิล)` : ''} และออเดอร์ออนไลน์ที่รอรับงาน / รอรับเงิน (F10 / Ctrl+P)`}
            className="relative flex items-center gap-1.5 bg-purple-600 hover:bg-purple-700 text-white font-extrabold px-2 xl:px-3 py-2.5 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0"
          >
            <PosCountBadge count={heldCount} testId="pos-held-badge" />
            {cart.items.length > 0 ? <ShoppingBag className="hidden 2xl:block w-4 h-4" /> : <Clock className="hidden 2xl:block w-4 h-4" />}
            <span>{cart.items.length > 0 ? 'พักบิล' : `บิลพัก${onlinePayable ? ` · ออนไลน์ ${onlinePayable}` : ''}`}</span>
            <span className="hidden 2xl:inline text-xs opacity-80 font-normal">(F10)</span>
          </button>

          <button
            type="button"
            onClick={() => void printCartPickingSlip()}
            disabled={cart.items.length === 0}
            className="flex items-center justify-center min-w-[44px] gap-1.5 bg-white hover:bg-slate-100 text-slate-800 border-2 border-slate-300 font-extrabold px-2 xl:px-3 py-2 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0 disabled:opacity-50"
            title="พิมพ์ใบจัดของของตะกร้านี้ (ชื่อสินค้า หน่วย จำนวน ไม่มีราคา) (F8)"
            aria-label="ใบจัดของ"
          >
            {/* icon only below 1280 px (like เช็คของ): at 1093x614 the bar had ~2 px left and wrapped on other machines (CI) */}
            <ClipboardList className="w-4 h-4" />
            <span className="hidden xl:inline">ใบจัดของ</span>
            <span className="hidden 2xl:inline text-xs opacity-80 font-normal">(F8)</span>
          </button>

          {/* scan the goods against the bill (owner 2026-12-11, docs/quotations-and-picking-check.md) */}
          <button
            type="button"
            data-testid="pos-picking-check-btn"
            onClick={() => openCartPickingCheck()}
            disabled={cart.items.length === 0}
            className="flex items-center justify-center min-w-[44px] gap-1.5 bg-white hover:bg-slate-100 text-slate-800 border-2 border-slate-300 font-extrabold px-2 xl:px-3 py-2 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0 disabled:opacity-50"
            title="เช็คของ: ยิงสินค้าเทียบกับรายการในบิล (F6)"
            aria-label="เช็คของ (F6)"
          >
            {/* icon only below 1280 px: the bar has no room for one more label at 1093x614 */}
            <ScanLine className="w-4 h-4" />
            <span className="hidden xl:inline">เช็คของ</span>
            <span className="hidden 2xl:inline text-xs opacity-80 font-normal">(F6)</span>
          </button>

          {/* the bill as a picture for the customer (docs/pos-bill-image.md) */}
          <button
            type="button"
            data-testid="pos-bill-image-copy"
            onClick={() => void startCartBillShare('copy')}
            disabled={cart.items.length === 0}
            className="flex items-center justify-center min-w-[44px] gap-1.5 bg-white hover:bg-slate-100 text-slate-800 border-2 border-slate-300 font-extrabold px-2 xl:px-3 py-2 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0 disabled:opacity-50"
            title="คัดลอกรูปบิล (รายการสินค้า ราคา ยอดรวม) ไปวางในแชทลูกค้า"
            aria-label="รูปบิล"
          >
            <ImageIcon className="w-4 h-4" />
            <span className="hidden xl:inline">รูปบิล</span>
          </button>
          <button
            type="button"
            data-testid="pos-bill-image-line"
            onClick={() => void startCartBillShare('line')}
            disabled={cart.items.length === 0 || !cart.customerId}
            className="flex items-center gap-1.5 bg-[#06C755] hover:bg-[#05b14c] text-white font-extrabold px-2 xl:px-3 py-2.5 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0 disabled:opacity-50"
            title={cart.customerId ? `ส่งรูปบิลไปที่ LINE ของ ${cart.customerName || 'ลูกค้า'}` : 'ส่งรูปบิลทาง LINE: เลือกลูกค้าสมาชิกก่อน (Ctrl+M)'}
          >
            <MessageCircle className="hidden 2xl:block w-4 h-4" />
            <span>ส่ง LINE</span>
          </button>
          <button
            type="button"
            data-testid="pos-bill-image-shop"
            onClick={() => void startCartBillShare('shop')}
            disabled={cart.items.length === 0}
            className="flex items-center gap-1.5 bg-white hover:bg-emerald-50 text-emerald-800 border-2 border-[#06C755] font-extrabold px-2 xl:px-3 py-2 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0 disabled:opacity-50"
            title="ส่งรูปบิลเข้ากลุ่ม LINE ของร้าน แล้วส่งต่อให้ลูกค้า (ใช้ได้ทุกบิล ไม่ต้องเป็นสมาชิก)"
          >
            <Store className="hidden 2xl:block w-4 h-4" />
            <span>ไลน์ร้าน</span>
          </button>

          <button 
            type="button"
            onClick={onOpenCashDrawer} 
            className="flex items-center gap-1.5 bg-amber-600 hover:bg-amber-700 text-white font-extrabold px-2 xl:px-3 py-2.5 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0"
            title="เปิดลิ้นชัก / บันทึกเงินเข้า-ออก (F9)"
            aria-label="เปิดลิ้นชัก (F9)"
          >
            <Coins className="hidden 2xl:block w-4 h-4" />
            {/* shorter below 1280 px: with ไลน์ร้าน the bar must stay on one line at 1093x614 */}
            <span><span className="hidden xl:inline">เปิด</span>ลิ้นชัก</span>
            <span className="hidden 2xl:inline text-xs opacity-80 font-normal">(F9)</span>
          </button>

          {shiftOpen === false && onOpenShift && (
            <button
              type="button"
              onClick={onOpenShift}
              className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold px-2 xl:px-3 py-2.5 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0"
              title="เปิดกะการขาย"
            >
              <LogIn className="hidden 2xl:block w-4 h-4" />
              <span>เปิดกะ</span>
            </button>
          )}
          {shiftOpen && onCloseShift && (
            <button
              type="button"
              onClick={onCloseShift}
              className="flex items-center gap-1.5 bg-white hover:bg-rose-50 text-rose-700 border-2 border-rose-300 font-extrabold px-2 xl:px-3 py-2 min-h-[44px] rounded-lg shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap shrink-0"
              title="ปิดกะ / นับเงินและพิมพ์ใบสรุปปิดกะ"
            >
              <LogOut className="hidden 2xl:block w-4 h-4" />
              <span>ปิดกะ</span>
            </button>
          )}
          <PosLogoutButton compact className="min-h-[44px]" />
        </div>

        {/* touch / list switch (was a dropdown that pushed the bar onto two lines); icons only here, the bar is full */}
        <PosViewModeSwitch value={viewMode} onChange={onViewModeChange} className="ml-auto min-h-[44px]" labelClassName="sr-only" />
      </div>

      {/* Unit Price Numpad Popup (With Decimals) */}
      <NumpadPopup
        open={!!priceEditItem}
        onOpenChange={(open) => {
          if (!open) {
            setPriceEditItem(null);
            setTimeout(() => scannerInputRef.current?.focus(), 20);
          }
        }}
        title={`ระบุราคาต่อหน่วย: ${priceEditItem?.name || ''}`}
        subtitle="ราคาสินค้าที่ระบุ"
        initialValue={priceEditItem ? cart.getEffectivePrice(priceEditItem) : 0}
        allowDecimals={true}
        onConfirm={(val) => {
          if (priceEditItem && val >= 0) {
            cart.setCustomPrice(priceEditItem.productId, val, priceEditItem.unitId);
            toast.success(`อัปเดตราคาเป็น ฿${val.toFixed(2)} / ${priceEditItem.unitName}`);
          }
          setPriceEditItem(null);
          setTimeout(() => scannerInputRef.current?.focus(), 20);
        }}
      />

      {/* Item Discount Numpad Popup (With Decimals) */}
      <NumpadPopup
        open={!!discountEditItem}
        onOpenChange={(open) => {
          if (!open) {
            setDiscountEditItem(null);
            setTimeout(() => scannerInputRef.current?.focus(), 20);
          }
        }}
        title={`ส่วนลด/หน่วย: ${discountEditItem?.name || ''}`}
        subtitle={
          discountEditItem?.discountType === 'percent'
            ? 'ส่วนลดเป็น % ของรายการ (0 - 100)'
            : `บาทต่อ 1 ${discountEditItem?.unitName || 'หน่วย'} (ไม่เกิน ${formatCurrency(discountEditItem ? cart.getEffectivePrice(discountEditItem) : 0)})`
        }
        initialValue={discountEditItem && discountEditItem.discountType !== 'baht_line' ? discountEditItem.discountValue || 0 : 0}
        allowDecimals={true}
        onConfirm={(val) => {
          if (discountEditItem && val >= 0) {
            // a new amount is always per unit (a legacy whole-line discount is replaced)
            const currentType = discountEditItem.discountType === 'percent' ? 'percent' : 'baht';
            const discountError = validateLineDiscount(discountEditItem, currentType, val);
            if (discountError) {
              toast.error(discountError);
              return;
            }
            cart.setItemDiscount(discountEditItem.productId, currentType, val, discountEditItem.unitId);
            toast.success(`อัปเดตส่วนลดเป็น ${val} ${currentType === 'percent' ? '%' : 'บาท/หน่วย'}`);
          }
          setDiscountEditItem(null);
          setTimeout(() => scannerInputRef.current?.focus(), 20);
        }}
      />

      {/* Item Note Popup */}
      <ItemNotePopup
        open={!!noteEditItem}
        onOpenChange={(open) => {
          if (!open) {
            setNoteEditItem(null);
            setTimeout(() => scannerInputRef.current?.focus(), 20);
          }
        }}
        title={`ระบุโน้ต: ${noteEditItem?.name || ''}`}
        initialNote={noteEditItem?.itemNote || ''}
        onConfirm={(note) => {
          if (noteEditItem) {
            cart.setItemNote(noteEditItem.productId, note, noteEditItem.unitId);
            if (note) {
              toast.success(`บันทึกโน้ต "${note}" เรียบร้อยแล้ว`);
            } else {
              toast.info('ล้างโน้ตรายการเรียบร้อยแล้ว');
            }
          }
          setNoteEditItem(null);
          setTimeout(() => scannerInputRef.current?.focus(), 20);
        }}
      />

      <SelectUnitModal
        open={showUnitModal}
        onOpenChange={setShowUnitModal}
        product={unitModalProduct}
        onSelectUnit={(unit) => {
          if (unitModalProduct) {
            const p = unitModalProduct;
            addToCart(p, unit, { onAdded: () => toast.success(`เพิ่ม ${p.name} (${unit.unitName}) ลงตะกร้าแล้ว`) });
            setTimeout(() => scannerInputRef.current?.focus(), 20);
          }
        }}
      />

      <RedeemPointsModal
        open={showRedeemModal}
        onOpenChange={setShowRedeemModal}
        customer={currentCustomer}
      />
    </div>
  );
}
