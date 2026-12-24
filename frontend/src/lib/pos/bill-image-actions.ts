'use client';

/**
 * "รูปบิล", "ส่ง LINE" and "ไลน์ร้าน" (docs/pos-bill-image.md): a bill as pictures for the customer, with how to pay it.
 * Pictures: the lines, 12 per picture, then always one with the total and the QR (billPictures).
 * - the current cart, or a closed bill (POS history, back-office bills page);
 * - a bill still to pay (the cart, a credit bill with debt left) opens the payment dialog first (BillShareDialog):
 *   cash on delivery, or transfer to a shop account (its QR goes with the picture);
 * - a closed bill with nothing left to pay goes at once, stamped "ชำระแล้ว";
 * - copy: a clipboard holds one picture, so the first is copied at once and a window copies the next ones
 *   (BillPagesDialog); where nothing can be copied, all are saved as files;
 * - LINE: the pictures go to every LINE account linked to the member (PosBillLineService);
 * - shop: the same to the shop's own LINE group, for ANY bill; staff forward it to the customer.
 * Nothing here sells, moves stock, takes a document number or changes the cart / the bill.
 */
import { toast } from 'sonner';
import { create } from 'zustand';
import { openLineLinkQr } from './line-link-qr';
import { apiFetch } from '@/lib/api';
import { useCartStore } from '@/lib/store/cart-store';
import { useAuthStore } from '@/lib/store/auth-store';
import { ensureCustomer } from '@/lib/customer-service';
import { billToDeliveryNote, type DeliveryNoteData } from '@/lib/delivery-note';
import { DELIVERY_FEE_SKU } from '@/lib/picking-slip';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { blobToDataUrl, canCopyImage, copyImageToClipboard, downloadBlob } from '@/lib/clipboard-image';
import { isCreditMethod, orderToReceiptData } from '@/lib/receipt-mapper';
import { orderCustomerName } from '@/lib/order-customer';
import type { ApiOrderLike } from '@/lib/types';
import { BILL_IMAGE_MAX_PICTURES, closedBillDue } from '@shared/bill-share';
import { billPictures, canvasBlob, scaledCanvas, type BillImagePayment } from '@/components/pos/BillImageCard';
import { billImageFileName } from './bill-image-name';

export type BillShareAction = 'copy' | 'line' | 'shop';

/** what the payment dialog works on */
export interface BillShareContext {
  action: BillShareAction;
  data: DeliveryNoteData;
  customerId: string | null;
  customerName: string;
  /** a closed bill */
  orderId: string | null;
  /** what the customer is asked to pay */
  due: number;
  /** a closed credit bill: already paid on it */
  paidSoFar: number;
  /** action "shop": name of the shop's LINE group */
  groupName?: string | null;
}

export interface CopiedPage { label: string; png: Blob; url: string; done: boolean }
/** the pictures being copied one by one (components/pos/BillPagesDialog.tsx); null = closed */
export const useBillPages = create<{ pages: CopiedPage[] | null; next: number }>(() => ({ pages: null, next: 0 }));
export function closeBillPages() {
  useBillPages.getState().pages?.forEach((p) => URL.revokeObjectURL(p.url));
  useBillPages.setState({ pages: null, next: 0 });
}

/** the payment dialog (components/pos/BillShareDialog.tsx); null = closed */
export const useBillShare = create<{ ctx: BillShareContext | null }>(() => ({ ctx: null }));
export const closeBillShare = () => useBillShare.setState({ ctx: null });

/** a closed bill as the history lists give it */
export type ShareableOrder = ApiOrderLike & { id: string; customerId?: string | null };

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

const cashierName = () => {
  const u = useAuthStore.getState().user;
  return u?.fullName || u?.username || null;
};

async function cartBillData(): Promise<DeliveryNoteData> {
  const cart = useCartStore.getState();
  const customer = cart.customerId ? await ensureCustomer(cart.customerId) : null;
  return billToDeliveryNote(cart, { source: 'cart', reference: '', customer, cashierName: cashierName() });
}

/** A closed bill -> the picture's data (its own lines, discounts and total). */
export function orderToBillNote(order: ApiOrderLike): DeliveryNoteData {
  const r = orderToReceiptData(order);
  const items = r.items as (typeof r.items[number] & { sku?: string })[];
  const isFee = (i: { sku?: string }) => i.sku === DELIVERY_FEE_SKU;
  const lines = items.filter((i) => !isFee(i)).map((i) => ({
    name: i.name,
    quantity: i.quantity,
    unitName: i.unitName,
    unitPrice: i.unitPrice,
    discount: round2(i.discountAmount || 0),
    discountNote: i.discountNote,
    lineTotal: i.lineTotal,
    // colour / pattern picks first, then the cashier's note (docs/product-variant-options.md)
    note: [i.variantNote ? `สี/ลาย: ${i.variantNote}` : '', i.itemNote || ''].filter(Boolean).join(' · ') || undefined,
  }));
  const fees = items.filter(isFee);
  return {
    source: 'order',
    reference: r.orderNumber,
    printedAt: r.createdAt,
    customerName: r.customerName || null,
    phone: null,
    address: null,
    note: r.note || null,
    lines,
    goodsTotal: round2(lines.reduce((s, l) => s + l.lineTotal, 0)),
    billDiscount: round2(r.billDiscountAmount || 0),
    pointsDiscount: round2(r.pointsDiscountAmount || 0),
    claimDiscount: round2(r.claimDiscountAmount || 0),
    deliveryFee: fees.length ? round2(fees.reduce((s, i) => s + i.lineTotal, 0)) : null,
    total: round2(r.totalAmount),
    cashierName: r.userName || null,
  };
}

/** "ไลน์ร้าน": the shop's LINE group is chosen and pictures can be sent; else the reason is shown. */
async function shopGroup(): Promise<{ groupName: string | null } | null> {
  const id = toast.loading('กำลังตรวจ LINE ของร้าน...');
  try {
    const st = await apiFetch<{ ready: boolean; groupName: string | null; reason: string | null }>('/online-shop/bill-image/shop-status');
    if (st.ready) {
      toast.dismiss(id);
      return { groupName: st.groupName };
    }
    toast.error(st.reason || 'ส่งไปไลน์ร้านไม่ได้', { id, duration: 12_000 });
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'ตรวจ LINE ของร้านไม่สำเร็จ', { id, duration: 8000 });
  }
  return null;
}

/**
 * LINE: is the member linked (asked before the dialog, so the cashier does not choose for nothing). Not linked ->
 * the "ผูก LINE" QR window (docs/line-link-qr.md); once the customer has scanned it, `retry` sends the bill.
 */
async function lineLinked(customerId: string, name: string, retry: () => void, toShop: () => void): Promise<boolean> {
  const id = toast.loading(`กำลังตรวจ LINE ของ ${name}...`);
  try {
    const st = await apiFetch<{ linked: number; ready: boolean }>(`/online-shop/bill-image/status?customerId=${encodeURIComponent(customerId)}`);
    toast.dismiss(id);
    if (!st.linked) {
      openLineLinkQr({ customerId, customerName: name, onLinked: retry, continueLabel: 'ส่งบิลต่อ', onShop: toShop });
      return false;
    }
    return true;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'ตรวจ LINE ไม่สำเร็จ', { id, duration: 8000 });
    return false;
  }
}

/** "รูปบิล" / "ส่ง LINE" / "ไลน์ร้าน" of the current cart: the payment dialog. */
export async function startCartBillShare(action: BillShareAction) {
  const cart = useCartStore.getState();
  if (cart.items.length === 0) {
    toast.warning('ยังไม่มีสินค้าในบิล');
    return;
  }
  const name = cart.customerName || 'ลูกค้า';
  const shop = action === 'shop' ? await shopGroup() : null;
  if (action === 'shop' && !shop) return;
  if (action === 'line') {
    if (!cart.customerId) {
      toast.warning('เลือกลูกค้าสมาชิกก่อน (Ctrl+M) แล้วจึงส่ง LINE');
      return;
    }
    if (!(await lineLinked(cart.customerId, name, () => void startCartBillShare('line'), () => void startCartBillShare('shop')))) return;
  }
  try {
    const data = await cartBillData();
    useBillShare.setState({
      ctx: { action, data, customerId: cart.customerId || null, customerName: data.customerName || name, orderId: null, due: data.total, paidSoFar: 0, groupName: shop?.groupName },
    });
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'สร้างรูปบิลไม่สำเร็จ');
  }
}

const orderCustomerId = (o: ShareableOrder) => o.customerId || (o.customer && typeof o.customer === 'object' ? (o.customer as { id?: string }).id : null) || null;

/**
 * "รูปบิล" / "ส่ง LINE" / "ไลน์ร้าน" of a closed bill: paid -> at once ("ชำระแล้ว"); credit with debt left -> the payment dialog
 * for what is still owed.
 */
export function startOrderBillShare(action: BillShareAction, order: ShareableOrder) {
  if (order.status && order.status !== 'COMPLETED') {
    toast.warning('บิลนี้ถูกยกเลิก / คืนเงินแล้ว');
    return;
  }
  const customerId = orderCustomerId(order);
  const name = orderCustomerName(order as Parameters<typeof orderCustomerName>[0]) || 'ลูกค้า';
  if (action === 'line' && !customerId) {
    toast.warning('บิลนี้ไม่ได้ระบุลูกค้าสมาชิก จึงส่ง LINE ลูกค้าไม่ได้ (กด "ไลน์ร้าน" แทน)');
    return;
  }
  const linked = () => lineLinked(customerId!, name, () => startOrderBillShare('line', order), () => startOrderBillShare('shop', order));
  const credit = (order.payments || []).some((p) => isCreditMethod(p?.method)) || isCreditMethod(order.paymentMethod as string | undefined);
  if (!credit) {
    const data = orderToBillNote(order);
    const paid: BillImagePayment = { method: 'PAID', methodLabel: orderToReceiptData(order).paymentMethod };
    const ctx: BillShareContext = { action, data, customerId, customerName: data.customerName || name, orderId: order.id, due: 0, paidSoFar: data.total };
    if (action === 'copy') {
      void runBillShare(ctx, paid); // the clipboard write starts inside the click
      return;
    }
    void (async () => {
      const shop = action === 'shop' ? await shopGroup() : null;
      if (shop || (action === 'line' && (await linked()))) await runBillShare({ ...ctx, groupName: shop?.groupName }, paid);
    })();
    return;
  }
  void (async () => {
    if (action === 'line' && !(await linked())) return;
    const shop = action === 'shop' ? await shopGroup() : null;
    if (action === 'shop' && !shop) return;
    try {
      // the debt as it is now (the list may be older)
      const full = await apiFetch<ShareableOrder & { debt?: { remainingAmount: unknown } | null }>(`/orders/${encodeURIComponent(order.id)}`);
      const data = orderToBillNote(full);
      const owed = closedBillDue({ totalAmount: data.total, debt: full.debt });
      const ctx: BillShareContext = { action, data, customerId, customerName: data.customerName || name, orderId: order.id, due: owed.due, paidSoFar: owed.paid, groupName: shop?.groupName };
      if (owed.due > 0) useBillShare.setState({ ctx });
      else await runBillShare(ctx, { method: 'PAID', methodLabel: 'เงินเชื่อ ชำระครบแล้ว' });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'โหลดบิลไม่สำเร็จ');
    }
  })();
}

/** Copy picture `i` of the open window; the next one becomes the main button. */
export async function copyBillPage(i: number): Promise<void> {
  const page = useBillPages.getState().pages?.[i];
  if (!page) return;
  const r = await copyImageToClipboard(Promise.resolve(page.png), billImageFileName(i + 1));
  const pages = useBillPages.getState().pages;
  if (!pages || pages[i] !== page) return; // closed meanwhile
  if (r === 'downloaded') toast.info(`คัดลอกไม่ได้ บันทึกรูปที่ ${i + 1} เป็นไฟล์แทนแล้ว`);
  useBillPages.setState({ pages: pages.map((p, n) => (n === i ? { ...p, done: true } : p)), next: i + 1 });
}

export function saveBillPages() {
  const pages = useBillPages.getState().pages || [];
  pages.forEach((p, i) => downloadBlob(p.png, billImageFileName(i + 1)));
  toast.success(`บันทึกรูปบิลเป็นไฟล์แล้ว ${pages.length} รูป`);
}

async function copyPictures(ctx: BillShareContext, payment: BillImagePayment): Promise<boolean> {
  const id = toast.loading('กำลังสร้างรูปบิล...');
  // one after the other: each is drawn off-screen
  const files: Promise<Blob>[] = [];
  const pictures = billPictures(ctx.data, loadStoreSettings(), payment);
  for (const p of pictures) {
    const before = files[files.length - 1] ?? Promise.resolve();
    files.push(before.then(async () => canvasBlob(await p.canvas(), 'image/png')));
  }
  const all = Promise.all(files);
  try {
    if (!canCopyImage()) {
      (await all).forEach((png, i) => downloadBlob(png, billImageFileName(i + 1)));
      toast.success(`บันทึกรูปบิลเป็นไฟล์แล้ว ${pictures.length} รูป (เครื่องนี้คัดลอกรูปลงคลิปบอร์ดไม่ได้: อัปเดตโปรแกรมหน้าร้านเพื่อคัดลอกได้ทันที)`, { id, duration: 8000 });
      return true;
    }
    const [first, pngs] = await Promise.all([copyImageToClipboard(files[0], billImageFileName(1)), all]);
    closeBillPages();
    useBillPages.setState({ pages: pngs.map((png, i) => ({ label: pictures[i].label, png, url: URL.createObjectURL(png), done: i === 0 })), next: 1 });
    toast.success(first === 'copied' ? `คัดลอกรูปที่ 1/${pngs.length} แล้ว วาง (Ctrl+V) ในแชทของลูกค้าได้เลย` : 'บันทึกรูปที่ 1 เป็นไฟล์แล้ว (คัดลอกไม่ได้)', { id });
    return true;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'สร้างรูปบิลไม่สำเร็จ', { id });
    return false;
  }
}

/**
 * Make the pictures and copy / send them. For copy, call it straight from the click (Safari keeps the clipboard
 * write only inside it). Resolves true when done.
 */
export async function runBillShare(ctx: BillShareContext, payment: BillImagePayment): Promise<boolean> {
  if (ctx.action === 'copy') return copyPictures(ctx, payment);

  const toShop = ctx.action === 'shop';
  const where = toShop ? `ไลน์ร้าน${ctx.groupName ? ` (กลุ่ม ${ctx.groupName})` : ''}` : `LINE ของ ${ctx.customerName || 'ลูกค้า'}`;
  const id = toast.loading(`กำลังส่งรูปบิลไปที่ ${where}...`);
  try {
    const all = billPictures(ctx.data, loadStoreSettings(), payment);
    if (all.length > BILL_IMAGE_MAX_PICTURES) throw new Error('บิลนี้มีรายการมากเกินไป ส่งเป็นรูปไม่ได้');
    const pictures: { image: string; preview: string }[] = [];
    for (const p of all) {
      const canvas = await p.canvas();
      const [image, preview] = await Promise.all([
        canvasBlob(canvas, 'image/jpeg', 0.92).then(blobToDataUrl),
        canvasBlob(scaledCanvas(canvas, 480), 'image/jpeg', 0.8).then(blobToDataUrl),
      ]);
      pictures.push({ image, preview });
    }
    const body = {
      target: toShop ? 'shop' : 'customer',
      ...(ctx.customerId ? { customerId: ctx.customerId } : {}),
      pictures,
      ...(ctx.orderId ? { orderId: ctx.orderId } : {}),
      payment:
        payment.method === 'PAID'
          ? { method: 'PAID' }
          : { method: payment.method, amount: payment.amount, ...(payment.method === 'TRANSFER' ? { bankAccountId: payment.bank.id } : {}) },
    };
    const r = await apiFetch<{ sent: number; recipients: number; message: string | null }>('/online-shop/bill-image/line', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (r.sent > 0) {
      toast.success(`ส่งรูปบิลไปที่ ${where} แล้ว${toShop ? ' ส่งต่อให้ลูกค้าได้เลย' : r.recipients > 1 ? ` (${r.sent}/${r.recipients} บัญชี)` : ''}`, { id });
      return true;
    }
    toast.error(r.message || 'ส่ง LINE ไม่สำเร็จ', { id, duration: 8000 });
    return false;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'ส่ง LINE ไม่สำเร็จ', { id, duration: 8000 });
    return false;
  }
}
