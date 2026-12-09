'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useCartStore } from '@/lib/store/cart-store';
import { useDocumentSearchStore } from '@/lib/store/document-search-store';
import { isSellable, useProductStore } from '@/lib/store/product-store';
import { convertThaiToEnBarcode } from '@/lib/thai-barcode-converter';
import { findProductByScannedCode } from '@/lib/use-scanner';
import type { Product } from '@/lib/types';
import { findDocumentCode, resolveScannedUnit } from './pos-scan';
import type { PosVariant } from './pos-variant';
import { usePosStart } from './pos-add';
import { pendingAsks } from '@/lib/ask-dialog';
import { addToCart } from '@/lib/pos/pos-add';
import { reportUnknownBarcodeScan } from '@/lib/store/unknown-scan-store';
import { refocusAfterScan } from './scan-burst';

interface PosScannerOptions {
  variant: PosVariant;
  products: Product[];
  /** scans are ignored while a blocking dialog is open */
  blocked: boolean;
  /** called after a product was added (the page clears its search box) */
  onProductAdded: () => void;
  /** the scan box took a scan while `blocked`: the POS routes it (never dropped without a word) */
  onBlockedScan?: (code: string) => void;
}

/**
 * Barcode handling of a POS screen: the hidden scanner input, the global scanner listener and the
 * scan processor (product -> cart, document number -> document search, else an error toast).
 */
export function usePosScanner({ variant, products, blocked, onProductAdded, onBlockedScan }: PosScannerOptions) {
  const scannerInputRef = useRef<HTMLInputElement>(null);
  const [scannerInputValue, setScannerInputValue] = useState('');

  const focusScanner = (delayMs: number) => {
    setTimeout(() => scannerInputRef.current?.focus(), delayMs);
  };

  /**
   * A scanned code -> cart / document search / error toast. `refocus` (the scan box path) puts the focus back on
   * the scan box; a burst caught by the global detector in another field leaves the focus where the user is.
   */
  const handleScan = (scannedBarcode: string, refocus: boolean) => {
    const raw = scannedBarcode.trim();
    if (!raw) return;
    if (products.length === 0 && useProductStore.getState().products.length === 0) {
      // the catalogue is not on this screen yet (first load): say so instead of "barcode not found"
      toast.warning(`ยังโหลดรายการสินค้าไม่เสร็จ สแกน ${raw} ใหม่อีกครั้งในอีกสักครู่`, { id: 'scan-catalogue-loading' });
      setScannerInputValue('');
      return;
    }

    // Try the raw code first (ASCII SKUs like "RICE-JAS-5KG" stay intact), then the Thai-keyboard conversion
    const convertedCode = convertThaiToEnBarcode(raw).trim();
    const match = findProductByScannedCode(products, raw);

    if (match) {
      const { product } = match;
      const unit = resolveScannedUnit(product, match.code);
      const cart = useCartStore.getState();
      // Check if item is already in cart to provide clear feedback
      const existingItem = cart.items.find((i) => i.productId === product.id && i.unitId === unit.id);

      addToCart(product, unit, {
        onAdded: () => {
          onProductAdded();
          if (existingItem) {
            toast.success(variant.scanRepeatToast(product.name, existingItem.quantity + 1, unit.unitName));
          } else {
            toast.success(variant.scanFirstToast(product.name, unit.unitName));
          }
        },
      });
    } else {
      const docCode = findDocumentCode(raw, convertedCode);
      const disabled = docCode ? null : findProductByScannedCode(useProductStore.getState().products.filter((p) => !isSellable(p)), raw);
      if (disabled) {
        toast.error(`สินค้า "${disabled.product.name}" ถูกปิดการใช้งาน จึงขายไม่ได้ (เปิดใช้งานได้ที่หน้า รายการสินค้า & ราคา)`);
      } else if (docCode) {
        toast.info(`🔍 ตรวจพบบาร์โค้ดเอกสาร: ${docCode.toUpperCase()} เปิดหน้าค้นหาทันที...`);
        useDocumentSearchStore.getState().openSearch(docCode.toUpperCase());
      } else {
        reportUnknownBarcodeScan(raw, convertedCode);
      }
    }

    // Always reset scanner input and refocus (not while the start-of-bill dialog or a popup asks something)
    setScannerInputValue('');
    if (refocus && !usePosStart.getState().open && pendingAsks().length === 0) refocusAfterScan(() => scannerInputRef.current, 10);
  };

  /** the scan box (hidden scanner input) and the search box: ignored while a blocking dialog is open */
  const processBarcodeScan = (scannedBarcode: string) => {
    if (blocked) {
      // used to return silently: a scan into the scan box while a dialog was open simply vanished
      const code = scannedBarcode.trim();
      setScannerInputValue('');
      if (code) onBlockedScan?.(code);
      return;
    }
    handleScan(scannedBarcode, true);
  };

  /**
   * A burst found by the global detector (use-pos-scan-burst.ts) in any other field or dialog: always goes to the
   * add-to-cart flow (the payment dialog case is handled by the detector); focus stays where it was, or goes
   * back to the scan box when nothing in particular had it.
   */
  const processDetectedScan = (code: string) => {
    const active = document.activeElement;
    const keepFocus = !!active && active !== document.body && !!active.closest('[role="dialog"], [role="alertdialog"], input, textarea, select');
    handleScan(code, !keepFocus);
  };

  /** props for the hidden <input> that receives scanner keystrokes */
  const scannerInputProps = {
    ref: scannerInputRef,
    value: scannerInputValue,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setScannerInputValue(e.target.value),
    // only a scanner types here: whatever is left when the focus moves away is a stray key, not part of the next code
    onBlur: () => setScannerInputValue(''),
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const raw = scannerInputValue.trim();
        setScannerInputValue('');
        if (raw) processBarcodeScan(raw);
      }
    },
  };

  return { scannerInputRef, scannerInputProps, processBarcodeScan, processDetectedScan, focusScanner };
}

export type PosScanner = ReturnType<typeof usePosScanner>;
