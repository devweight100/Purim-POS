'use client';

import React from 'react';
import { createRoot } from 'react-dom/client';
import { formatDocDate } from '@/lib/utils';
import { formatQty } from '@/lib/qty';
import { capturePrintable } from '@/lib/pdf-print-service';
import type { DeliveryNoteData } from '@/lib/delivery-note';
import type { StoreSettings } from '@/lib/store-settings-storage';
import { slipMoney } from './slip-parts';

/**
 * The bill as a picture for the customer (docs/pos-bill-image.md): the shop, the customer, every line with its price
 * and the total, readable on a phone. Drawn from the same numbers as บิลส่งของ (billToDeliveryNote, shared cart
 * rules). Not a receipt: no receipt number, no VAT wording, "ยังไม่ใช่ใบเสร็จรับเงิน".
 */
export const BILL_IMAGE_WIDTH = 560;

export const BillImageCard = React.forwardRef<HTMLDivElement, { data: DeliveryNoteData; settings: StoreSettings }>(
  ({ data: d, settings }, ref) => {
    const logo = settings.logoUrl || '/brand/purim-logo.png';
    const discounts = [
      d.billDiscount > 0 && { label: 'ส่วนลดท้ายบิล', value: d.billDiscount },
      d.pointsDiscount > 0 && { label: 'ส่วนลดจากแต้ม', value: d.pointsDiscount },
      d.claimDiscount > 0 && { label: 'ส่วนลดสินค้าเคลม', value: d.claimDiscount },
    ].filter(Boolean) as { label: string; value: number }[];
    return (
      <div
        ref={ref}
        data-bill-image=""
        style={{ width: BILL_IMAGE_WIDTH }}
        className="bg-white p-6 text-[15px] leading-snug text-slate-900"
      >
        <div className="flex items-center gap-3 border-b-2 border-slate-200 pb-4">
          {/* eslint-disable-next-line @next/next/no-img-element -- drawn into a canvas, next/image adds nothing */}
          <img src={logo} alt="" className="h-14 w-14 shrink-0 rounded-xl object-contain" />
          <div className="min-w-0 flex-1">
            <div className="text-[20px] font-bold break-words">{settings.storeName || 'ร้าน'}</div>
            {settings.storePhone && <div className="text-[13px] text-slate-600">โทร {settings.storePhone}</div>}
          </div>
          <div className="shrink-0 text-right">
            <div className="text-[17px] font-bold text-indigo-700">รายการสินค้า</div>
            <div className="text-[12px] text-slate-500">{formatDocDate(d.printedAt, { time: true })}</div>
          </div>
        </div>

        <div className="mt-3 flex items-center gap-1.5 rounded-xl bg-slate-50 px-3 py-2.5 leading-normal">
          <span className="shrink-0 text-slate-500">ลูกค้า</span>
          <span className="min-w-0 font-bold break-words">{d.customerName || 'ลูกค้าทั่วไป'}</span>
        </div>

        <div className="mt-3">
          {d.lines.map((l, i) => (
            <div key={i} className="flex gap-3 border-b border-slate-100 py-2.5" data-bill-image-line="">
              <div className="w-6 shrink-0 text-right text-slate-400">{i + 1}.</div>
              <div className="min-w-0 flex-1">
                <div className="font-bold break-words">{l.name}</div>
                <div className="text-[13px] text-slate-600">
                  {formatQty(l.quantity, { grouping: true })} {l.unitName} × ฿{slipMoney(l.unitPrice)}
                  {l.discount > 0 && <span className="text-rose-600"> · ส่วนลด {l.discountNote ? `${l.discountNote} ` : ''}-฿{slipMoney(l.discount)}</span>}
                </div>
                {l.note && <div className="text-[12px] text-slate-500 break-words">หมายเหตุ: {l.note}</div>}
              </div>
              <div className="shrink-0 text-right font-bold tabular-nums">฿{slipMoney(l.lineTotal)}</div>
            </div>
          ))}
        </div>

        <div className="mt-3 space-y-1">
          <div className="flex justify-between text-slate-600">
            <span>รวมค่าสินค้า {d.lines.length.toLocaleString('th-TH')} รายการ</span>
            <span className="tabular-nums">฿{slipMoney(d.goodsTotal)}</span>
          </div>
          {discounts.map((x) => (
            <div key={x.label} className="flex justify-between text-rose-600">
              <span>{x.label}</span>
              <span className="tabular-nums">-฿{slipMoney(x.value)}</span>
            </div>
          ))}
          {d.deliveryFee !== null && (
            <div className="flex justify-between text-slate-600">
              <span>ค่าส่ง</span>
              <span className="tabular-nums">฿{slipMoney(d.deliveryFee)}</span>
            </div>
          )}
        </div>
        <div className="mt-3 flex items-center justify-between rounded-xl bg-indigo-50 px-4 py-2 leading-normal">
          <span className="text-[17px] font-bold">ยอดรวมทั้งสิ้น</span>
          <span className="text-[28px] leading-[1.5] font-bold text-indigo-700 tabular-nums" data-bill-image-total="">฿{slipMoney(d.total)}</span>
        </div>
        {d.note && <div className="mt-3 text-[13px] text-slate-600 whitespace-pre-wrap break-words">หมายเหตุ: {d.note}</div>}
        <div className="mt-3 text-center text-[12px] text-slate-400">รายการนี้ยังไม่ใช่ใบเสร็จรับเงิน</div>
      </div>
    );
  },
);
BillImageCard.displayName = 'BillImageCard';

const waitImages = (el: HTMLElement) =>
  Promise.all(Array.from(el.querySelectorAll('img')).map((img) =>
    img.complete ? Promise.resolve() : new Promise<void>((res) => { img.onload = () => res(); img.onerror = () => res(); })));

/** the picture html2canvas 1.4 measures font baselines with (dist/html2canvas.js SMALL_IMAGE) */
const H2C_METRICS_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/** Draw the card off-screen (2x, sharp on phones). */
export async function renderBillCanvas(data: DeliveryNoteData, settings: StoreSettings): Promise<HTMLCanvasElement> {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-20000px;top:0;pointer-events:none;';
  document.body.appendChild(host);
  const root = createRoot(host);
  const fix = document.createElement('style');
  try {
    const el = await new Promise<HTMLDivElement>((resolve) => {
      root.render(<BillImageCard data={data} settings={settings} ref={(n) => { if (n) resolve(n); }} />);
    });
    await waitImages(el);
    if (document.fonts?.ready) await document.fonts.ready;
    // html2canvas measures each font's baseline in THIS page with a 1x1 GIF <img>; Tailwind's `img { display: block }`
    // breaks that measurement and every text is drawn about 1/3 line too low. Only that GIF, only while drawing.
    fix.textContent = `img[src="${H2C_METRICS_GIF}"] { display: inline !important; }`;
    document.head.appendChild(fix);
    return await capturePrintable(el, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false });
  } finally {
    fix.remove();
    root.unmount();
    host.remove();
  }
}

export function canvasBlob(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('สร้างรูปบิลไม่สำเร็จ'))), type, quality));
}

/** A smaller copy (LINE's chat preview must stay under 1 MB). */
export function scaledCanvas(canvas: HTMLCanvasElement, width: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  const k = Math.min(1, width / canvas.width);
  out.width = Math.round(canvas.width * k);
  out.height = Math.round(canvas.height * k);
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, 0, 0, out.width, out.height);
  return out;
}
