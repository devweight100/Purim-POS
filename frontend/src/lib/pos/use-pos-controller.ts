'use client';

import { useEffect, useEffectEvent, useRef } from 'react';
import { toast } from 'sonner';
import { useCartStore } from '@/lib/store/cart-store';
import { useShiftStore } from '@/lib/store/shift-store';
import { sellableProducts, useProductStore } from '@/lib/store/product-store';
import { usePickingCheck } from './picking-check-store';
import { useAuthStore } from '@/lib/store/auth-store';
import { useCustomerById } from '@/lib/customer-service';
import { notePosOpened } from '@/lib/pos-data-policy';
import type { Product, ProductUnit } from '@/lib/types';
import type { PosVariant } from './pos-variant';
import { isExactProductCode } from './pos-scan';
import { usePosDialogs } from './use-pos-dialogs';
import { useIsClient, useOpenShiftPrompt, usePosViewMode, useProductAutoRefresh } from './use-pos-session';
import { useTerminalHeartbeat, useTerminalLiveState } from './use-terminal-sync';
import { useProductFilter } from './use-product-filter';
import { useCartSelection } from './use-cart-selection';
import { usePosScanner } from './use-pos-scanner';
import { usePosKeyboard } from './use-pos-keyboard';
import { usePosScanBurst } from './use-pos-scan-burst';
import { currentSaleSuccessFinisher, currentScanBox, currentScanHandler, focusScanBox, isPaymentOpen, setFieldValue } from './scan-burst';
import { paymentOpenScanNotice } from './use-pos-scan-burst';
import { usePosFocusGuard } from './use-pos-focus-guard';
import { addToCart } from '@/lib/pos/pos-add';
import { priceChangeToast } from './cart-catalogue-refresh';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { MEMBER_PICKER_SCAN_EVENT, MEMBER_SEARCH_ID, memberForScan } from './member-scan';
import { loadCustomers } from '@/lib/customer-service';
import { finishStart, openStartDialog, startChooserEnabled, usePosAskAtStart, usePosStart } from './pos-add';
import { useDebtorCounts, usePosDebtorCounts } from './debtor-counts';
import { useDocumentSearchStore } from '@/lib/store/document-search-store';
import { pendingAsks } from '@/lib/ask-dialog';
import { START_DIALOG_CODE_EVENT, START_DIALOG_SCAN_EVENT } from './member-scan';

/** a scan in the start dialog while the catalogue is still loading waits up to 40 x 200 ms for it */
const START_SCAN_WAIT_MS = 200;
const START_SCAN_WAIT_TRIES = 40;
/** at most this many first keys of a scan left in the start dialog's search are joined back (startDialogScan) */
const START_SCAN_PREFIX_MAX = 6;

/**
 * After the payment dialog closed: back to standby (focus on the scan box) once the dialog's own focus return is
 * done (also after a focus return to the button / field that opened it), unless another dialog opened meanwhile.
 */
function usePaymentClosedStandby(paymentOpen: boolean, openMemberPicker: () => void) {
  const wasOpen = useRef(false);
  /** the payment dialog is closing from the success screen of a sale (PaymentModal onSaleClosed) */
  const saleClosed = useRef(false);
  /** the member picker is opening after a sale (the payment dialog's focus return must not go to the scan box) */
  const pickerPending = useRef(false);
  /** a product scanned on the success screen started the next bill (no picker, standby) */
  const scanStartedNext = useRef(false);
  const openPicker = useEffectEvent(openMemberPicker);
  useEffect(() => {
    if (paymentOpen) {
      wasOpen.current = true;
      saleClosed.current = false;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const afterSale = saleClosed.current && !scanStartedNext.current;
    saleClosed.current = false;
    scanStartedNext.current = false;
    // setting "เปิดหน้าเลือกสมาชิกรอไว้หลังรับชำระเงิน" (docs/pos-member-picker.md): the member picker waits instead
    // of the scan box; the picker keeps the focus itself and a product scan closes it (scan not lost).
    // With "เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง" on as well, the start-of-bill dialog (it opens by itself on the new empty
    // bill) is the one picker: never both (docs/pos-scan-focus-and-start-member.md).
    if (afterSale && loadStoreSettings().posPickMemberAfterSale === true && !startChooserEnabled()) {
      pickerPending.current = true;
      const t = setTimeout(() => openPicker(), 0);
      const done = setTimeout(() => {
        pickerPending.current = false;
      }, 1500);
      return () => {
        clearTimeout(t);
        clearTimeout(done);
      };
    }
    const timers = [0, 120, 400, 1500, 3000].map((ms) =>
      setTimeout(() => {
        if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
        const a = document.activeElement as HTMLElement | null;
        // later checks only rescue a lost focus (nothing / the hidden receipt print frame)
        if (ms > 1000 && a && a !== document.body && a.tagName !== 'IFRAME') return;
        const inField = !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') && a.getAttribute('tabindex') !== '-1';
        if (ms > 200 && inField) return; // the cashier already clicked into a field
        focusScanBox();
      }, ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [paymentOpen]);
  return {
    /** PaymentModal: a completed sale's success screen is closing */
    noteSaleClosed: () => {
      saleClosed.current = true;
    },
    /** the member picker opens next: the payment dialog must not move the focus to the scan box first */
    pickerOpensNext: () =>
      pickerPending.current ||
      (saleClosed.current && !scanStartedNext.current && loadStoreSettings().posPickMemberAfterSale === true && !startChooserEnabled()),
    /** a scan on the success screen starts the next bill: standby instead of the picker */
    noteScanStartedNext: () => {
      scanStartedNext.current = true;
    },
  };
}

/**
 * Everything a POS sales screen does apart from drawing itself: dialogs, product list and search,
 * scanner, keyboard shortcuts, cart selection, shift check and the store-monitor ping.
 */
export function usePosController(variant: PosVariant) {
  const cart = useCartStore();
  const isShiftOpen = useShiftStore((s) => s.isShiftOpen());
  const user = useAuthStore((s) => s.user);
  const { products: allProducts, categories, fetchProducts } = useProductStore();
  // disabled products (ปิดการใช้งาน) are not sold: left out of the grid, the search and the scanner
  const products = sellableProducts(allProducts);

  const mounted = useIsClient();
  const dialogs = usePosDialogs();
  // re-evaluated whenever the server's customer list is refreshed
  const activeCustomer = useCustomerById(cart.customerId);
  const { viewMode, changeViewMode } = usePosViewMode(variant);
  const filter = useProductFilter(products, variant.pageSize);
  const selection = useCartSelection(cart.items, variant);

  // the selected member's level changed on the server (customers page): the open bill follows it
  const memberLevel = activeCustomer && activeCustomer.id === cart.customerId ? activeCustomer.priceLevel : null;
  useEffect(() => {
    if (memberLevel) useCartStore.getState().setMemberLevel(memberLevel);
  }, [memberLevel]);

  // the selected member was renamed on the server: the bill shows the new name
  const memberName = activeCustomer && activeCustomer.id === cart.customerId ? activeCustomer.name : null;
  useEffect(() => {
    if (memberName && activeCustomer) useCartStore.getState().syncCustomerName(activeCustomer.id, memberName);
  }, [memberName, activeCustomer]);

  // a catalogue price changed (back office, another terminal, F5): lines priced by the catalogue follow it with a
  // notice; never while the payment dialog is open (runs when it closes), docs/pos-keys-refresh.md
  const paymentOpen = dialogs.showPayment;
  useEffect(() => {
    if (paymentOpen) return;
    const changes = useCartStore.getState().applyCatalogPrices();
    if (changes.length) toast.info(priceChangeToast(changes), { duration: 6000 });
  }, [allProducts, paymentOpen]);

  useProductAutoRefresh(fetchProducts);
  usePosDebtorCounts(mounted);
  // POS session: the desktop app counts as a selling device from now on (pos-data-policy.ts)
  useEffect(() => notePosOpened(), []);
  useOpenShiftPrompt(mounted, dialogs.setShowOpenShift);
  useTerminalHeartbeat(user);
  useTerminalLiveState({
    items: cart.items,
    showPayment: dialogs.showPayment,
    showCashDrawer: dialogs.showCashDrawerModal,
    showClaim: dialogs.showCustomerStockModal,
    activeCustomer,
    user,
    idleDescription: variant.idleDescription,
  });

  /** routeScan below; the scan box needs it before it is declared (set after every render) */
  const routeRef = useRef<(code: string, tries?: number) => void>(() => undefined);
  const pickingCheckOpen = usePickingCheck((s) => !!s.session);
  const scanner = usePosScanner({
    variant,
    products,
    // เช็คของ open: the scan box's scans go to the check (routeScan), not to the cart
    blocked: dialogs.scanBlocked || pickingCheckOpen,
    onProductAdded: () => filter.setSearchQuery(''),
    // the scan box took a scan while a dialog is open: routed like a scan anywhere else, never dropped silently
    onBlockedScan: (code) => routeRef.current(code),
  });

  usePosKeyboard({ dialogs, selection, scannerInputRef: scanner.scannerInputRef });

  // standby: when the payment dialog closes (sale done or cancelled) the focus goes back to the scan box,
  // or (setting, after a completed sale) the member picker opens and waits
  const afterSale = usePaymentClosedStandby(dialogs.showPayment, dialogs.openCustomerSelectAuto);

  /** A scan while the start-of-bill dialog is open; true when used up here (a product goes on to the cart flow). */
  const startDialogScan = (raw: string, tries = 0): boolean => {
    // the dialog is the member picker (its search box): a scanner's first keys can come a moment before the rest (a
    // busy page right after the dialog opened, the catalogue still rendering) and stay in that search, as in
    // memberPickerScan; rejoin them when only the whole code is a product / member (an exact code: never a guess)
    const search = document.getElementById(MEMBER_SEARCH_ID) as HTMLInputElement | null;
    // (also on a retry while the catalogue loads: the first keys wait in the search meanwhile)
    const typed = search?.value || '';
    const known = (c: string) => isExactProductCode(products, c) || !!memberForScan(loadCustomers(), c);
    const joined = typed.length >= 1 && typed.length <= START_SCAN_PREFIX_MAX && !/\s/.test(typed) && !known(raw) && known(typed + raw);
    const code = joined ? typed + raw : raw;
    if (joined && search) setFieldValue(search, '');
    if (isExactProductCode(products, code)) {
      if (joined) { (currentScanHandler() ?? scanner.processDetectedScan)(code); return true; }
      return false; // addToCart: walk-in retail + the product
    }
    const member = memberForScan(loadCustomers(), code);
    // the dialog opens as soon as the shift is known, often before the catalogue: a product scanned then is not in
    // `products` yet. Wait for the load (checked again on the next renders) instead of calling it an unknown code.
    if (!member && (products.length === 0 || useProductStore.getState().isLoading) && tries < START_SCAN_WAIT_TRIES) {
      setTimeout(() => {
        if (usePosStart.getState().open) routeRef.current(code, tries + 1);
        else (currentScanHandler() ?? scanner.processDetectedScan)(code);
      }, START_SCAN_WAIT_MS);
      return true;
    }
    if (member) {
      useCartStore.getState().setCustomer(member.id, member.name, member.priceLevel);
      finishStart();
      toast.success(`เลือกสมาชิก ${member.name}`);
      [0, 120, 400].forEach((ms) => setTimeout(() => {
        if (!document.querySelector('[role="dialog"], [role="alertdialog"]')) focusScanBox();
      }, ms));
      return true;
    }
    // neither a product nor a member: shown in the dialog's search (the unknown-code alert would sit behind it)
    window.dispatchEvent(new CustomEvent(START_DIALOG_SCAN_EVENT, { detail: code }));
    return true;
  };

  /**
   * A scan while the member picker is open (docs/pos-member-picker.md). A code that is not a product code goes to
   * the picker (member code / phone -> that member). In the picker opened after a sale, a product code closes the
   * picker ("sell without a member") and goes on to the cart. The picker opened with Ctrl+M stays open
   * (docs/pos-keyboard-scan.md).
   * Returns true when the scan was used up here.
   */
  const memberPickerScan = (raw: string): boolean => {
    // a scanner's first key can come a moment before the rest and stay in the picker's search: rejoin it
    const search = document.getElementById(MEMBER_SEARCH_ID) as HTMLInputElement | null;
    const typed = search?.value || '';
    const joined = typed.length === 1 && !isExactProductCode(products, raw) && isExactProductCode(products, typed + raw);
    const code = joined ? typed + raw : raw;
    if (joined) {
      if (dialogs.customerSelectAuto) closeMemberPicker();
      else if (search) setFieldValue(search, '');
      (currentScanHandler() ?? scanner.processDetectedScan)(code);
      return true;
    }
    // not a product: the picker opened after a sale takes it (member code / phone -> that member, else the code is
    // shown in its search); the Ctrl+M picker only when it is a member's code (other codes go on as before)
    if (!isExactProductCode(products, code) && (dialogs.customerSelectAuto || memberForScan(loadCustomers(), code) || (typed.length === 1 && memberForScan(loadCustomers(), typed + code)))) {
      window.dispatchEvent(new CustomEvent(MEMBER_PICKER_SCAN_EVENT, { detail: code }));
      return true;
    }
    if (dialogs.customerSelectAuto) closeMemberPicker();
    return false;
  };

  /** close the member picker and go back to standby (auto-opened picker: "no member" = the start-of-bill choice too) */
  const closeMemberPicker = () => {
    const auto = dialogs.customerSelectAuto;
    dialogs.setShowCustomerSelect(false);
    const c = useCartStore.getState();
    // with "เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง" on as well: leaving the picker after a sale without a member already is
    // that choice (ลูกค้าทั่วไป ราคาปลีก, the start dialog's own Esc), the start dialog does not ask again
    if (!auto) return; // Ctrl+M: the dialog gives the focus back to where it was (unchanged)
    if (!c.levelChosen && c.items.length === 0 && startChooserEnabled()) c.setWalkInLevel(1);
    [0, 120, 400].forEach((ms) => setTimeout(() => {
      if (!document.querySelector('[role="dialog"], [role="alertdialog"]')) focusScanBox();
    }, ms));
  };


  /**
   * Where a scan goes (docs/pos-keyboard-scan.md, docs/pos-scan-focus-and-start-member.md):
   * - payment dialog: on the success screen of a sale the scan starts the next bill (the screen closes, walk-in when
   *   the start-of-bill choice is on, the product goes in); while paying a notice, nothing added;
   * - start-of-bill dialog: a member card selects the member; a product = ลูกค้าทั่วไป ราคาปลีก + the product; any
   *   other code is shown in its search with a notice;
   * - member picker: member codes / phones (docs/pos-member-picker.md);
   * - else the add-to-cart flow of the layout on screen.
   */
  const routeScan = (code: string, tries = 0) => {
    // เช็คของ (F6) open: every scan is checked against the bill, never added to it (owner 2026-12-11)
    const check = usePickingCheck.getState();
    if (check.session) {
      check.scan(code);
      return;
    }
    if (isPaymentOpen()) {
      const finishSale = currentSaleSuccessFinisher();
      if (!finishSale) {
        paymentOpenScanNotice();
        return;
      }
      afterSale.noteScanStartedNext();
      finishSale();
      if (startChooserEnabled()) useCartStore.getState().setWalkInLevel(1);
      (currentScanHandler() ?? scanner.processDetectedScan)(code);
      return;
    }
    if (usePosStart.getState().open && startDialogScan(code, tries)) return;
    if (dialogs.showCustomerSelect && memberPickerScan(code)) return;
    (currentScanHandler() ?? scanner.processDetectedScan)(code);
  };

  useEffect(() => {
    routeRef.current = routeScan;
  });

  // a scanner burst anywhere on the page (another field, a dialog, a numpad) -> routeScan
  usePosScanBurst({ enabled: mounted, onScan: (code) => routeScan(code) });

  // a whole product code typed into the start dialog's search + Enter (CustomerSelectModal): routed like a scan
  useEffect(() => {
    const on = (e: Event) => routeRef.current(String((e as CustomEvent).detail || ''));
    window.addEventListener(START_DIALOG_CODE_EVENT, on);
    return () => window.removeEventListener(START_DIALOG_CODE_EVENT, on);
  }, []);

  /** the start dialog opens by itself next (the bill is new and empty): nothing may take the focus to the scan box */
  const startOpensNext = () => {
    const c = useCartStore.getState();
    return startChooserEnabled() && c.items.length === 0 && !c.levelChosen && !c.customerId && !c.onlineOrderId && !c.editingOrderId;
  };

  // safety net: nothing open and the focus lost (body / print frame / window came back) -> scan box
  usePosFocusGuard(mounted);

  // "เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง": the start-of-bill dialog opens by itself when a new empty bill begins (POS opened,
  // after a sale, clear, hold; not for a recalled held bill / an edited bill / an online order). It opens on the change
  // to "new empty bill and nothing else open", so a dialog closed without a choice (F10 / Ctrl+H ...) comes back once
  // that other dialog is closed and the bill is still empty.
  const askAtStart = usePosAskAtStart();
  const docSearchOpen = useDocumentSearchStore((s) => s.isOpen);
  const newEmptyBill =
    mounted && askAtStart && isShiftOpen && cart.items.length === 0 && !cart.levelChosen && !cart.customerId &&
    !cart.onlineOrderId && !cart.editingOrderId && !dialogs.otherDialogOpen && !docSearchOpen;
  useEffect(() => {
    if (!newEmptyBill) return;
    // after the other dialog's close / focus return
    const t = setTimeout(() => {
      if (pendingAsks().length === 0) openStartDialog();
    }, 60);
    return () => clearTimeout(t);
  }, [newEmptyBill]);

  /** Click on empty page space puts the focus back on the hidden scanner input. */
  const handleEmptySpaceClick = (e: React.MouseEvent) => {
    if (dialogs.focusClickBlocked) return;
    const target = e.target as HTMLElement;
    const isInteractive = target.closest('button, input, select, textarea, a, [role="button"], dialog, label');
    if (!isInteractive && scanner.scannerInputRef.current) {
      scanner.scannerInputRef.current.focus();
    }
  };

  /** Enter in the search box: an exact SKU / barcode is a scan, otherwise add the first search result. */
  const handleSearchEnter = () => {
    const raw = filter.searchQuery.trim();
    if (!raw) return;
    if (isExactProductCode(products, raw)) {
      scanner.processBarcodeScan(raw);
      filter.setSearchQuery('');
    } else if (filter.filteredProducts.length > 0) {
      const matched = filter.filteredProducts[0];
      addToCart(matched, matched.units[0], { onAdded: () => toast.success(`เพิ่ม ${matched.name} ลงตะกร้าแล้ว`) });
      filter.setSearchQuery('');
    } else if (!/\s/.test(raw) && raw.length >= 4) {
      scanner.processBarcodeScan(raw);
      filter.setSearchQuery('');
    }
  };

  /** A product card (or one of its unit buttons) was clicked. */
  const addProductFromCard = (product: Product, unit: ProductUnit) => {
    addToCart(product, unit, { onAdded: () => toast.success(variant.cardAddedToast(product.name, unit.unitName)) });
  };

  return {
    variant,
    mounted,
    cart,
    isShiftOpen,
    user,
    products,
    categories,
    activeCustomer,
    viewMode,
    changeViewMode,
    dialogs,
    filter,
    selection,
    scanner,
    handleEmptySpaceClick,
    handleSearchEnter,
    /** PaymentModal: a completed sale's success screen is closing */
    noteSaleClosed: () => {
      afterSale.noteSaleClosed();
      void useDebtorCounts.getState().refresh();
    },
    /** PaymentModal finalFocus: false while the member picker is about to open after the sale */
    paymentFinalFocus: (): HTMLElement | boolean =>
      afterSale.pickerOpensNext() || usePosStart.getState().open || startOpensNext() ? false : currentScanBox() ?? true,
    /** the member picker closed (Esc / ✕ / a member picked) */
    closeMemberPicker,
    addProductFromCard,
    /** one scanned code -> wherever a scanner's scan goes now (phone camera, docs/camera-barcode-scan.md) */
    routeScan: (code: string) => routeRef.current(code),
  };
}

export type PosController = ReturnType<typeof usePosController>;
