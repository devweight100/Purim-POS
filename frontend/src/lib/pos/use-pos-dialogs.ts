'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useCartStore } from '@/lib/store/cart-store';
import type { CartItem, Product } from '@/lib/types';
import type { Customer } from '@/lib/customer-service';
import { usePosStart } from './pos-add';
import { useDeliveryNote } from './delivery-note-store';
import { useDeliveryFeeDialog } from './delivery-fee';
import { usePickingCheck } from './picking-check-store';
import { useVariantPicker } from './variant-picker-store';

const EMPTY_CART_PAY_WARNING = 'ไม่มีสินค้าในตะกร้า ไม่สามารถชำระเงินได้';

/** Open / closed state of every dialog of a POS sales screen, plus the payment openers. */
export function usePosDialogs() {
  const [showPayment, setShowPayment] = useState(false);
  const [paymentInitialMethod, setPaymentInitialMethod] = useState<'SPLIT' | null>(null);
  const [editItem, setEditItem] = useState<CartItem | null>(null);
  const [qtyEditItem, setQtyEditItem] = useState<CartItem | null>(null);
  const [priceEditItem, setPriceEditItem] = useState<CartItem | null>(null);
  const [showBillDiscount, setShowBillDiscount] = useState(false);
  const [showOpenShift, setShowOpenShift] = useState(false);
  const [showCloseShift, setShowCloseShift] = useState(false);
  const [showHeldBills, setShowHeldBills] = useState(false);
  const [showCustomerSelect, setShowCustomerSelectState] = useState(false);
  /** the member picker was opened by the POS after a sale (setting posPickMemberAfterSale), not by the cashier */
  const [customerSelectAuto, setCustomerSelectAuto] = useState(false);
  const setShowCustomerSelect = (next: boolean | ((prev: boolean) => boolean)) => {
    setShowCustomerSelectState((prev) => {
      const open = typeof next === 'function' ? next(prev) : next;
      if (!open) setCustomerSelectAuto(false);
      return open;
    });
  };
  /** after a completed sale: the member picker opens and waits (docs/pos-member-picker.md) */
  const openCustomerSelectAuto = () => {
    setCustomerSelectAuto(true);
    setShowCustomerSelectState(true);
  };
  const [showBarcodeScan, setShowBarcodeScan] = useState(false);
  const [showOrderHistoryModal, setShowOrderHistoryModal] = useState(false);
  const [unitModalProduct, setUnitModalProduct] = useState<Product | null>(null);
  const [showUnitModal, setShowUnitModal] = useState(false);
  const [showRedeemModal, setShowRedeemModal] = useState(false);
  const [showDebtCollectModal, setShowDebtCollectModal] = useState(false);
  const [debtTargetCustomer, setDebtTargetCustomer] = useState<Customer | null>(null);
  const [showCustomerStockModal, setShowCustomerStockModal] = useState(false);
  const [claimTargetItem, setClaimTargetItem] = useState<CartItem | null>(null);
  const [showCashDrawerModal, setShowCashDrawerModal] = useState(false);

  /** A scan is ignored while one of these is open. */
  const scanBlocked =
    showPayment || showOpenShift || showCloseShift || !!editItem || showCustomerSelect || showHeldBills;

  // start-of-bill dialog (pos-add.ts): scans still go through (they wait for the choice), keys and clicks do not
  const startOpen = usePosStart((s) => s.open);
  // บิลส่งของ preview (lib/pos/delivery-note-store.ts)
  const deliveryNoteOpen = useDeliveryNote((s) => !!s.data);
  // ค่าส่ง (F7) and เช็คของ (F6) windows (lib/pos/delivery-fee.ts, lib/pos/picking-check-store.ts)
  const deliveryFeeOpen = useDeliveryFeeDialog((s) => s.open);
  const pickingCheckOpen = usePickingCheck((s) => !!s.session);
  // เลือกสี / ลาย (Shift+F2, lib/pos/variant-picker-store.ts)
  const variantPickOpen = useVariantPicker((s) => !!s.target);

  /** Every POS dialog except the start-of-bill dialog (it opens by itself on a new empty bill, use-pos-controller.ts). */
  const otherDialogOpen =
    scanBlocked || deliveryNoteOpen || deliveryFeeOpen || pickingCheckOpen || variantPickOpen || !!qtyEditItem || showDebtCollectModal || showCashDrawerModal ||
    showUnitModal || showRedeemModal || showBarcodeScan || showBillDiscount ||
    !!priceEditItem || showOrderHistoryModal || showCustomerStockModal || !!claimTargetItem;

  /** A click on empty space re-focuses the hidden scanner input unless one of these is open. */
  const focusClickBlocked =
    scanBlocked || startOpen || deliveryNoteOpen || deliveryFeeOpen || pickingCheckOpen || variantPickOpen || !!qtyEditItem || showDebtCollectModal || showCashDrawerModal ||
    showUnitModal || showRedeemModal || showBarcodeScan || showBillDiscount;

  /** Page shortcuts are off while any of these is open (the dialog handles its own keys). */
  const keyboardBlocked =
    focusClickBlocked || !!priceEditItem || showOrderHistoryModal || showCustomerStockModal || !!claimTargetItem;

  const openPaymentWith = (method: 'SPLIT' | null) => {
    if (useCartStore.getState().items.length === 0) {
      toast.warning(EMPTY_CART_PAY_WARNING);
      return;
    }
    setPaymentInitialMethod(method);
    setShowPayment(true);
  };

  /**
   * F12: open the payment dialog when the cart has items (silently does nothing otherwise).
   * Not a toggle: in list mode the list layout's own F12 handler calls this too, and a toggle run twice
   * by one key press used to open and immediately close the dialog.
   */
  const openPaymentIfItems = () => {
    if (useCartStore.getState().items.length > 0) {
      setPaymentInitialMethod(null);
      setShowPayment(true);
    }
  };

  const openDebtPay = (customer: Customer | null) => {
    setDebtTargetCustomer(customer);
    setShowDebtCollectModal(true);
  };

  return {
    showPayment, setShowPayment, paymentInitialMethod,
    editItem, setEditItem,
    qtyEditItem, setQtyEditItem,
    priceEditItem, setPriceEditItem,
    showBillDiscount, setShowBillDiscount,
    showOpenShift, setShowOpenShift,
    showCloseShift, setShowCloseShift,
    showHeldBills, setShowHeldBills,
    showCustomerSelect, setShowCustomerSelect, customerSelectAuto, openCustomerSelectAuto,
    showBarcodeScan, setShowBarcodeScan,
    showOrderHistoryModal, setShowOrderHistoryModal,
    unitModalProduct, setUnitModalProduct,
    showUnitModal, setShowUnitModal,
    showRedeemModal, setShowRedeemModal,
    showDebtCollectModal, setShowDebtCollectModal,
    debtTargetCustomer,
    showCustomerStockModal, setShowCustomerStockModal,
    claimTargetItem, setClaimTargetItem,
    showCashDrawerModal, setShowCashDrawerModal,
    scanBlocked,
    otherDialogOpen,
    focusClickBlocked,
    keyboardBlocked,
    /** "ชำระเงิน" button: warns when the cart is empty */
    openPayment: () => openPaymentWith(null),
    /** split payment: warns when the cart is empty */
    openSplitPayment: () => openPaymentWith('SPLIT'),
    openPaymentIfItems,
    openDebtPay,
  };
}

export type PosDialogs = ReturnType<typeof usePosDialogs>;
