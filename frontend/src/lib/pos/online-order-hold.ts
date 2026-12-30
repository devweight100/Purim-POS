import { toast } from 'sonner';
import { apiFetch } from '@/lib/api';
import type { CartItem, Product } from '@/lib/types';
import type { VariantPick } from '@shared/variant-picks';
import { orderUnitId } from './picking-check-order';
import { getTerminalId } from '@/lib/terminal-id';

/**
 * "พักบิล" on a cart opened from an online order / บิลสั่งของ (owner 2026-12-29): the edits are saved back to that
 * order (it is already listed under บิลพัก → ออเดอร์ออนไลน์ รอชำระ), not kept as a second, local held bill.
 * docs/pos-hold-online-order.md
 */

const DELIVERY_SKU = 'SYS-DELIVERY-FEE';

export interface OrderLineNow {
  productId: string;
  unitId: string | null;
  quantity: number;
  unitPrice: number;
  discountType?: 'baht' | 'percent' | null;
  discountValue?: number | null;
  variantPicks?: VariantPick[];
  note?: string | null;
}

export interface HoldBody {
  items: { productId: string; unitId: string | null; quantity: number; unitPrice: number; discountType: 'baht' | 'percent' | null; discountValue: number | null; variantPicks?: VariantPick[]; note?: string }[];
  deliveryFee: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The order unit id of a cart line: null = base unit, a pack = its packaging unit id (`pkg-…` matched back). */
function cartOrderUnit(item: CartItem, product: Product | undefined): string | null {
  if (/^u-.*-base$/.test(item.unitId) || (item.conversionFactor || 1) === 1) return null;
  if (!product) return item.unitId.startsWith('pkg-') ? null : item.unitId;
  return orderUnitId(product, { id: item.unitId, unitName: item.unitName, factor: item.conversionFactor, price: 0 } as Product['units'][number]);
}

/**
 * The PATCH body for the order from the cart: goods lines at the cart's prices and line discounts (the customers'
 * line notes kept from the order), ค่าส่ง from its service line.
 */
export function holdBodyFromCart(items: CartItem[], products: Product[], current: OrderLineNow[]): HoldBody {
  const byId = new Map(products.map((p) => [p.id, p]));
  const notes = new Map(current.filter((l) => l.note).map((l) => [`${l.productId}|${l.unitId ?? ''}`, l.note as string]));
  let deliveryFee = 0;
  const lines: HoldBody['items'] = [];
  for (const it of items) {
    if ((it.sku || '').toUpperCase() === DELIVERY_SKU) {
      deliveryFee = r2((it.customPrice ?? it.originalPrice) * it.quantity);
      continue;
    }
    const unitId = cartOrderUnit(it, byId.get(it.productId));
    const disc = it.discountType === 'baht' || it.discountType === 'percent' ? it.discountType : null;
    const note = notes.get(`${it.productId}|${unitId ?? ''}`);
    lines.push({
      productId: it.productId,
      unitId,
      quantity: it.quantity,
      unitPrice: r2(it.customPrice ?? it.originalPrice),
      discountType: disc,
      discountValue: disc ? Number(it.discountValue) || 0 : null,
      ...(it.variantPicks?.length ? { variantPicks: it.variantPicks } : {}),
      ...(note ? { note } : {}),
    });
  }
  return { items: lines, deliveryFee };
}

const lineSig = (l: { productId: string; unitId: string | null; quantity: number; unitPrice: number; discountType?: string | null; discountValue?: number | null; variantPicks?: VariantPick[] }) =>
  [l.productId, l.unitId ?? '', l.quantity, r2(l.unitPrice), l.discountType ?? '', l.discountType ? Number(l.discountValue) || 0 : '', JSON.stringify(l.variantPicks ?? [])].join('|');

/** True when the cart holds the order exactly as saved (nothing to write: a READY order stays picked). */
export function sameAsOrder(body: HoldBody, current: OrderLineNow[], fee: number | null): boolean {
  if (r2(fee ?? 0) !== body.deliveryFee) return false;
  const a = body.items.map(lineSig).sort();
  const b = current.map(lineSig).sort();
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

interface OrderNow {
  orderNo: string;
  fulfillment: 'PICKUP' | 'DELIVERY';
  deliveryFee: number | null;
  items: OrderLineNow[];
}

/**
 * Writes the held cart back to its order. Resolves true when saved (or unchanged); false on a refusal (claimed by
 * someone else, paid, cancelled, offline): the caller keeps the cart as a local held bill so no edit is lost.
 */
export async function saveHeldOnlineOrder(orderId: string, items: CartItem[], products: Product[]): Promise<boolean> {
  try {
    const o = await apiFetch<OrderNow>(`/online-shop/orders/${orderId}`);
    const body = holdBodyFromCart(items, products, o.items);
    if (!body.items.length) {
      toast.error(`ออเดอร์ ${o.orderNo}: ไม่มีสินค้าในบิล — เก็บไว้เป็นบิลพักในเครื่องแทน`);
      return false;
    }
    if (!sameAsOrder(body, o.items, o.deliveryFee)) {
      // the order keeps its price level (usePriceLevel: false); pickup orders have no ค่าส่ง
      // pos-hold: this machine opened the bill, so a picking claim held by someone else does not refuse it
      // (owner 2026-12-30: the hold made a second bill again; docs/pos-stale-build-and-online-hold.md)
      await apiFetch(`/online-shop/orders/${orderId}/pos-hold`, {
        method: 'POST',
        body: JSON.stringify({ terminalId: getTerminalId(), items: body.items, ...(o.fulfillment === 'DELIVERY' ? { deliveryFee: body.deliveryFee } : {}) }),
      });
      toast.success(`บันทึกการแก้ไขลงออเดอร์ ${o.orderNo} แล้ว — เปิดต่อได้ที่ บิลพัก → ออเดอร์ออนไลน์`);
    } else {
      toast.success(`พักออเดอร์ ${o.orderNo} แล้ว — เปิดต่อได้ที่ บิลพัก → ออเดอร์ออนไลน์`);
    }
    return true;
  } catch (e) {
    const msg = e instanceof Error && e.message ? e.message : 'บันทึกไม่สำเร็จ';
    toast.error(`บันทึกลงออเดอร์ไม่ได้: ${msg} — เก็บไว้เป็นบิลพักในเครื่องแทน`);
    return false;
  }
}
