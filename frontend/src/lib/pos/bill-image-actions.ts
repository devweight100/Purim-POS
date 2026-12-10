'use client';

/**
 * POS "รูปบิล" and "ส่ง LINE" (docs/pos-bill-image.md): the current bill as a picture for the customer.
 * - copy: the picture goes to the clipboard (desktop app / secure page) or is saved as a file;
 * - LINE: the picture goes to every LINE account linked to the bill's member (server: PosBillLineService).
 * Nothing here sells, moves stock, takes a document number or changes the cart.
 */
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api';
import { useCartStore } from '@/lib/store/cart-store';
import { useAuthStore } from '@/lib/store/auth-store';
import { ensureCustomer } from '@/lib/customer-service';
import { billToDeliveryNote, type DeliveryNoteData } from '@/lib/delivery-note';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { blobToDataUrl, copyImageToClipboard } from '@/lib/clipboard-image';
import { canvasBlob, renderBillCanvas, scaledCanvas } from '@/components/pos/BillImageCard';
import { billImageFileName } from './bill-image-name';

const cashierName = () => {
  const u = useAuthStore.getState().user;
  return u?.fullName || u?.username || null;
};

/** the current cart as the picture's data (null + a warning when the bill is empty) */
function hasItems(): boolean {
  if (useCartStore.getState().items.length > 0) return true;
  toast.warning('ยังไม่มีสินค้าในบิล');
  return false;
}

async function cartBillData(): Promise<DeliveryNoteData> {
  const cart = useCartStore.getState();
  const customer = cart.customerId ? await ensureCustomer(cart.customerId) : null;
  return billToDeliveryNote(cart, { source: 'cart', reference: '', customer, cashierName: cashierName() });
}

/** "รูปบิล": copy the picture of the current bill (or save it when this page cannot copy images). */
export async function copyCartBillImage() {
  if (!hasItems()) return;
  const id = toast.loading('กำลังสร้างรูปบิล...');
  // started at once and handed over as a promise: the clipboard write stays inside the click (Safari)
  const png = (async () => canvasBlob(await renderBillCanvas(await cartBillData(), loadStoreSettings()), 'image/png'))();
  try {
    const r = await copyImageToClipboard(png, billImageFileName());
    if (r === 'copied') toast.success('คัดลอกรูปบิลแล้ว วาง (Ctrl+V) ในแชทของลูกค้าได้เลย', { id });
    else toast.success('บันทึกรูปบิลเป็นไฟล์แล้ว (เครื่องนี้คัดลอกรูปลงคลิปบอร์ดไม่ได้: อัปเดตโปรแกรมหน้าร้านเพื่อคัดลอกได้ทันที)', { id, duration: 8000 });
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'สร้างรูปบิลไม่สำเร็จ', { id });
  }
}

/** "ส่ง LINE": send the picture of the current bill to the bill's member on LINE. */
export async function sendCartBillToLine() {
  if (!hasItems()) return;
  const cart = useCartStore.getState();
  if (!cart.customerId) {
    toast.warning('เลือกลูกค้าสมาชิกก่อน (Ctrl+M) แล้วจึงส่ง LINE');
    return;
  }
  const name = cart.customerName || 'ลูกค้า';
  const id = toast.loading(`กำลังส่งรูปบิลไปที่ LINE ของ ${name}...`);
  try {
    const st = await apiFetch<{ linked: number; ready: boolean }>(`/online-shop/bill-image/status?customerId=${encodeURIComponent(cart.customerId)}`);
    if (!st.linked) {
      toast.error(`${name} ยังไม่ได้เชื่อม LINE กับร้าน (ให้ลูกค้าเปิดร้านออนไลน์ใน LINE แล้วผูกเบอร์สมาชิกก่อน)`, { id, duration: 8000 });
      return;
    }
    const canvas = await renderBillCanvas(await cartBillData(), loadStoreSettings());
    const [image, preview] = await Promise.all([
      canvasBlob(canvas, 'image/jpeg', 0.9).then(blobToDataUrl),
      canvasBlob(scaledCanvas(canvas, 480), 'image/jpeg', 0.8).then(blobToDataUrl),
    ]);
    const r = await apiFetch<{ sent: number; recipients: number; message: string | null }>('/online-shop/bill-image/line', {
      method: 'POST',
      body: JSON.stringify({ customerId: cart.customerId, image, preview }),
    });
    if (r.sent > 0) toast.success(`ส่งรูปบิลไปที่ LINE ของ ${name} แล้ว${r.recipients > 1 ? ` (${r.sent}/${r.recipients} บัญชี)` : ''}`, { id });
    else toast.error(r.message || 'ส่ง LINE ไม่สำเร็จ', { id, duration: 8000 });
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'ส่ง LINE ไม่สำเร็จ', { id, duration: 8000 });
  }
}
