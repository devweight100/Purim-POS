'use client';

import { useEffect, useEffectEvent, type RefObject } from 'react';
import { toast } from 'sonner';
import { useCartStore } from '@/lib/store/cart-store';
import { useDocumentSearchStore } from '@/lib/store/document-search-store';
import { canUseCartCharShortcut, cartQtyShortcutDelta, msSincePreviousPrintableKey } from '@/lib/use-scanner';
import { addQty, subQty } from '@/lib/qty';
import type { CartItem } from '@/lib/types';
import type { PosDialogs } from './use-pos-dialogs';
import type { CartSelection } from './use-cart-selection';
import { printCartPickingSlip } from './picking';
import { openCartDeliveryNote } from './delivery-note-actions';
import { refreshPosData } from './pos-refresh';
import { usePosStart } from './pos-add';
import { useDeliveryFeeDialog } from './delivery-fee';
import { openCartPickingCheck } from './picking-check-store';
import { openVariantPicker } from './variant-picker-store';

const EMPTY_CART_WARNING = 'ยังไม่มีสินค้าในตะกร้า';

/** Hold the current bill, or (empty cart) toggle the held-bills sheet. Used by F10 and Ctrl+P. */
export function holdBillOrToggleHeld(setShowHeldBills: (update: (prev: boolean) => boolean) => void) {
  const cart = useCartStore.getState();
  if (cart.items.length > 0) {
    const online = !!cart.onlineOrderId; // an online order: holdBill saves it back and says so itself
    cart.holdBill();
    if (!online) toast.success(`📌 พักบิลเรียบร้อยแล้ว (มีบิลพักค้างไว้ ${useCartStore.getState().heldBills.length} ใบ)`);
  } else {
    setShowHeldBills((prev) => !prev);
  }
}

interface PosKeyboardOptions {
  dialogs: PosDialogs;
  selection: CartSelection;
  scannerInputRef: RefObject<HTMLInputElement | null>;
}

function keyIs(e: KeyboardEvent, code: string, key: string) {
  return e.code === code || (e.key ? e.key.toLowerCase() : '') === key;
}

/**
 * Page shortcuts of the POS screens:
 * F2 quantity, Shift+F2 colour / pattern picks of the line (docs/product-variant-options.md), F3 item discount (empty cart: left to the global document search), F4 price,
 * arrows select a row, Delete removes it, +/- change its quantity, F9 cash drawer,
 * F6 picking check (เช็คของ) of the bill, F7 ค่าส่ง (delivery fee line), F8 picking slip (ใบจัดของ) of the cart, Shift+F8 delivery note (บิลส่งของ) of the cart, F10 / Ctrl+P / Ctrl+Shift+P hold bill or held bills, F12 payment, Ctrl+H history,
 * Ctrl+M member, Ctrl+E clear cart, F5 รีเฟรชข้อมูล (catalogue, customers, settings; cart / held bills / outbox kept;
 * also while a dialog is open, so F5 never reloads the POS page).
 *
 * The listener is registered once; useEffectEvent gives it the current dialogs and selection on every
 * key press, so it can never act on a stale cart row or a stale "dialog open" flag.
 */
export function usePosKeyboard({ dialogs, selection, scannerInputRef }: PosKeyboardOptions) {
  const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
    const activeEl = document.activeElement as HTMLElement | null;
    // Track key timing for every key so scanner bursts are recognised
    const sincePrevKey = msSincePreviousPrintableKey(e);

    // Is the focused element the background scanner input (tabindex=-1 or sr-only)?
    const isHiddenScanner = !!activeEl && (
      activeEl === scannerInputRef.current ||
      activeEl.classList?.contains('sr-only') ||
      activeEl.getAttribute('tabindex') === '-1' ||
      activeEl.getAttribute('aria-hidden') === 'true'
    );
    // Inside a real editable text field (search bar, note input, etc.)
    const isRealTextInput = !isHiddenScanner && !!activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA');
    // Actively searching/typing = focused on an input that holds text
    const isSearching = isRealTextInput &&
      (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement) &&
      activeEl.value.trim().length > 0;

    if (keyIs(e, 'F5', 'f5') && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      if (!e.repeat) void refreshPosData();
      return;
    }

    // The start-of-bill dialog that opened by itself on an empty bill (nothing waiting in it) lets the bill-level
    // shortcuts through: held bills, history, cash drawer, member window. It closes without a choice; it opens again
    // when the bill is still new and empty afterwards (docs/pos-scan-focus-and-start-member.md).
    const start = usePosStart.getState();
    const startOnly = start.open && start.pending.length === 0 && !dialogs.otherDialogOpen;
    const startPassKey =
      keyIs(e, 'F9', 'f9') || keyIs(e, 'F10', 'f10') || (e.ctrlKey && (keyIs(e, 'KeyP', 'p') || keyIs(e, 'KeyH', 'h') || keyIs(e, 'KeyM', 'm')));
    if (startOnly && startPassKey && !useDocumentSearchStore.getState().isOpen) {
      if (e.repeat) return;
      usePosStart.setState({ open: false, pending: [] });
    } else if (dialogs.keyboardBlocked || useDocumentSearchStore.getState().isOpen) {
      // A dialog is open: let it handle its own keys
      return;
    }

    const items = useCartStore.getState().items;
    const selectedItem = (): CartItem | undefined =>
      items[Math.min(items.length - 1, Math.max(0, selection.selectedIndex))];
    const charShortcutAllowed = () =>
      canUseCartCharShortcut(activeEl, isHiddenScanner ? (activeEl as HTMLInputElement) : scannerInputRef.current, sincePrevKey);

    if (e.shiftKey && keyIs(e, 'F2', 'f2')) {
      e.preventDefault();
      if (e.repeat) return;
      if (items.length === 0) {
        toast.warning(EMPTY_CART_WARNING);
        return;
      }
      openVariantPicker(selectedItem());
    } else if (keyIs(e, 'F2', 'f2')) {
      e.preventDefault();
      if (items.length === 0) {
        toast.warning(EMPTY_CART_WARNING);
        return;
      }
      dialogs.setQtyEditItem(selectedItem() ?? null);
    } else if (keyIs(e, 'F3', 'f3')) {
      // F3 has one owner: with items in the cart it is the item discount popup (preventDefault tells the
      // global document search to ignore it); with an empty cart it is left to the global document search.
      if (items.length === 0) return;
      e.preventDefault();
      dialogs.setEditItem(selectedItem() ?? null);
    } else if (keyIs(e, 'F4', 'f4')) {
      e.preventDefault();
      if (items.length === 0) {
        toast.warning(EMPTY_CART_WARNING);
        return;
      }
      dialogs.setPriceEditItem(selectedItem() ?? null);
    } else if ((keyIs(e, 'ArrowDown', 'arrowdown') || keyIs(e, 'ArrowUp', 'arrowup')) && !isSearching) {
      // only when NOT typing a search query
      if (items.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        selection.moveSelection(keyIs(e, 'ArrowDown', 'arrowdown') ? 1 : -1);
      }
    } else if (keyIs(e, 'Delete', 'delete') && !isRealTextInput) {
      const target = selectedItem();
      if (target) {
        e.preventDefault();
        useCartStore.getState().removeItem(target.productId, target.unitId);
        toast.info(`ลบ "${target.name}" ออกจากตะกร้าแล้ว`);
      }
    } else if (cartQtyShortcutDelta(e) !== 0 && charShortcutAllowed()) {
      // physical + / - keys only: the Thai-layout digit 3 types "-" and belongs to a barcode
      const target = selectedItem();
      if (target) {
        e.preventDefault();
        const qty = cartQtyShortcutDelta(e) > 0 ? addQty(target.quantity, 1) : subQty(target.quantity, 1);
        useCartStore.getState().updateQuantity(target.productId, qty, target.unitId);
      }
    } else if (keyIs(e, 'F7', 'f7') && !e.ctrlKey && !e.altKey) {
      // ค่าส่ง of the bill (member's fee by default; owner 2026-12-11)
      e.preventDefault();
      if (!e.repeat) useDeliveryFeeDialog.getState().setOpen(true);
    } else if (keyIs(e, 'F6', 'f6') && !e.ctrlKey && !e.altKey) {
      // เช็คของ: scan the goods against the bill (owner 2026-12-11)
      e.preventDefault();
      if (e.repeat) return;
      if (items.length === 0) {
        toast.warning(EMPTY_CART_WARNING);
        return;
      }
      openCartPickingCheck();
    } else if (e.shiftKey && keyIs(e, 'F8', 'f8')) {
      // Shift+F8: บิลส่งของ of the cart (prices, not paid yet), docs/pos-member-picker.md
      e.preventDefault();
      if (!e.repeat) void openCartDeliveryNote();
    } else if (keyIs(e, 'F8', 'f8')) {
      e.preventDefault();
      if (!e.repeat) void printCartPickingSlip();
    } else if (keyIs(e, 'F9', 'f9')) {
      e.preventDefault();
      if (!e.repeat) dialogs.setShowCashDrawerModal((prev) => !prev);
    } else if (keyIs(e, 'F10', 'f10') || (e.ctrlKey && keyIs(e, 'KeyP', 'p'))) {
      // F10, Ctrl+P and Ctrl+Shift+P
      e.preventDefault();
      if (!e.repeat) holdBillOrToggleHeld(dialogs.setShowHeldBills);
    } else if (keyIs(e, 'F12', 'f12')) {
      e.preventDefault();
      if (!e.repeat) dialogs.openPaymentIfItems();
    } else if (e.ctrlKey && keyIs(e, 'KeyH', 'h')) {
      e.preventDefault();
      if (!e.repeat) dialogs.setShowOrderHistoryModal((prev) => !prev);
    } else if (e.ctrlKey && keyIs(e, 'KeyM', 'm')) {
      e.preventDefault();
      if (!e.repeat) dialogs.setShowCustomerSelect((prev) => !prev);
    } else if (e.ctrlKey && keyIs(e, 'KeyE', 'e')) {
      e.preventDefault();
      if (!e.repeat) useCartStore.getState().clearCart();
    }
  });

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => onKeyDown(e);
    // Registered on document (bubble phase) so it always runs before window-level listeners such as the
    // global F3 document search, which checks e.defaultPrevented.
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);
}
