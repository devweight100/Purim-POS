import type { CameraScanFeedback } from '@/lib/camera-scan';
import { pendingAsks } from '@/lib/ask-dialog';
import { formatQty } from '@/lib/qty';
import { useCartStore } from '@/lib/store/cart-store';
import { useDocumentSearchStore } from '@/lib/store/document-search-store';
import { useUnknownScanStore } from '@/lib/store/unknown-scan-store';
import type { CartItem } from '@/lib/types';
import { usePosStart } from './pos-add';

/** The cart line a scan added to / changed (new line, or a line whose quantity moved), if any. */
export function changedCartLine(before: CartItem[], after: CartItem[]): CartItem | undefined {
  return after.find((i) => {
    const b = before.find((x) => x.productId === i.productId && x.unitId === i.unitId);
    return !b || b.quantity !== i.quantity;
  });
}

/**
 * A code read by the phone camera on the POS (docs/camera-barcode-scan.md): routed exactly like a USB scanner's scan
 * (`route` = routeScan of use-pos-controller.ts), then told back under the camera. When the scan opened something
 * the cashier must answer (start-of-bill member choice, a price / unit question, the document search) the camera
 * closes so that window can be used.
 */
export function posCameraScan(route: (code: string) => void, code: string): CameraScanFeedback {
  const unknownBefore = useUnknownScanStore.getState().pulseSeq;
  const cartBefore = useCartStore.getState().items;
  route(code);
  if (useUnknownScanStore.getState().pulseSeq !== unknownBefore) return { tone: 'error', text: `ไม่พบบาร์โค้ด ${code} ในระบบ` };
  const line = changedCartLine(cartBefore, useCartStore.getState().items);
  if (line) return { tone: 'ok', text: `${line.name} × ${formatQty(line.quantity)} ${line.unitName}` };
  if (usePosStart.getState().open || pendingAsks().length > 0 || useDocumentSearchStore.getState().isOpen) {
    return { tone: 'ok', text: `อ่านได้ ${code}`, close: true };
  }
  return { tone: 'error', text: `สแกน ${code} แล้ว แต่ไม่ได้เพิ่มลงตะกร้า (ดูข้อความบนหน้าจอ)` };
}
