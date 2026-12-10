'use client';

import React, { type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { formatDocDate } from '@/lib/utils';
import { formatQty } from '@/lib/qty';
import { capturePrintable } from '@/lib/pdf-print-service';
import type { DeliveryNoteData } from '@/lib/delivery-note';
import type { StoreSettings } from '@/lib/store-settings-storage';
import type { BankAccount } from '@/lib/bank-account-storage';
import type { BillQrKind } from '@shared/bill-share';
import type { PromptPayIdType } from '@shared/promptpay';
import { BankLogo } from '@/components/common/BankLogo';
import { PromptPayQr } from '@/components/common/PromptPayQr';
import { slipMoney } from './slip-parts';

/**
 * The bill as a picture for the customer (docs/pos-bill-image.md): the shop, the customer, every line with its price
 * and the total, readable on a phone, and how to pay it (cash on delivery / transfer with the account and its QR /
 * paid). Drawn from the same numbers as บิลส่งของ (billToDeliveryNote, shared cart rules) or the closed bill.
 * Not a receipt: no receipt number, no VAT wording.
 */
export const BILL_IMAGE_WIDTH = 560;

/** how the customer pays, as the picture shows it */
export type BillImagePayment =
  | { method: 'PAID'; /** e.g. "เงินสด", "โอนเงิน" */ methodLabel?: string }
  | { method: 'COD'; amount: number; closed?: boolean; paidSoFar?: number }
  | { method: 'TRANSFER'; amount: number; closed?: boolean; paidSoFar?: number; bank: BankAccount; qr: BillQrKind };

const amountLabel = (p: { closed?: boolean }) => (p.closed ? 'ยอดค้างชำระ' : 'ยอดที่ต้องชำระ');

/** the QR of a transfer: PromptPay with the amount locked, or the account's own QR picture */
function PaymentQr({ p, size }: { p: Extract<BillImagePayment, { method: 'TRANSFER' }>; size: number }) {
  if (p.qr === 'promptpay' && p.bank.promptpayType && p.bank.promptpayId) {
    return <PromptPayQr type={p.bank.promptpayType as PromptPayIdType} id={p.bank.promptpayId} amount={p.amount} accountName={p.bank.accountName} size={size} />;
  }
  const url = p.bank.qrCodeUrl || p.bank.qrImageUrl;
  if (p.qr === 'image' && url) {
    return (
      <div className="flex flex-col items-center text-center">
        {/* eslint-disable-next-line @next/next/no-img-element -- drawn into a canvas, next/image adds nothing */}
        <img src={url} alt="QR ชำระเงิน" data-bill-qr-image="" style={{ width: size, height: size }} className="object-contain" />
        <div className="mt-2 text-[13px] text-slate-600">สแกนแล้วใส่ยอด ฿{slipMoney(p.amount)}</div>
      </div>
    );
  }
  return null;
}

/** the payment box under the total */
function PaymentBox({ p, qrInline }: { p: BillImagePayment; qrInline: boolean }) {
  if (p.method === 'PAID') {
    return (
      <div data-bill-image-pay="PAID" className="mt-3 flex items-center justify-center gap-2 rounded-xl border-2 border-emerald-500 bg-emerald-50 px-4 py-2.5 leading-normal text-emerald-700">
        <span className="text-[20px] font-bold">✓ ชำระเงินแล้ว</span>
        {p.methodLabel && <span className="text-[14px]">({p.methodLabel})</span>}
      </div>
    );
  }
  const owed = (
    <>
      {p.closed && !!p.paidSoFar && p.paidSoFar > 0 && (
        <div className="flex justify-between text-slate-600">
          <span>ชำระแล้ว</span>
          <span className="tabular-nums">฿{slipMoney(p.paidSoFar)}</span>
        </div>
      )}
      <div className="flex items-center justify-between leading-normal">
        <span className="font-bold">{amountLabel(p)}</span>
        <span className="text-[22px] font-bold tabular-nums" data-bill-image-due="">฿{slipMoney(p.amount)}</span>
      </div>
    </>
  );
  if (p.method === 'COD') {
    return (
      <div data-bill-image-pay="COD" className="mt-3 space-y-1 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-2.5 leading-normal text-amber-900">
        <div className="text-[16px] font-bold">วิธีชำระ: เงินสด เก็บเงินปลายทาง</div>
        <div className="text-[13px]">ชำระเป็นเงินสดตอนรับสินค้า</div>
        {owed}
      </div>
    );
  }
  return (
    <div data-bill-image-pay="TRANSFER" className="mt-3 space-y-1 rounded-xl border-2 border-sky-400 bg-sky-50 px-4 py-2.5 leading-normal text-sky-950">
      <div className="text-[16px] font-bold">วิธีชำระ: โอนเงิน</div>
      <div className="flex items-center gap-3 rounded-lg bg-white px-3 py-2">
        <BankLogo account={p.bank} size={40} />
        <div className="min-w-0 flex-1">
          <div className="font-bold break-words">{p.bank.bankName}</div>
          <div className="text-[18px] font-bold tabular-nums tracking-wide" data-bill-image-account="">{p.bank.accountNumber}</div>
          <div className="text-[13px] text-slate-600 break-words">ชื่อบัญชี {p.bank.accountName}</div>
        </div>
      </div>
      {owed}
      {qrInline && p.qr !== 'none' && (
        <div className="flex justify-center rounded-lg bg-white py-3" data-bill-image-qr="">
          <PaymentQr p={p} size={220} />
        </div>
      )}
    </div>
  );
}

export const BillImageCard = React.forwardRef<
  HTMLDivElement,
  { data: DeliveryNoteData; settings: StoreSettings; payment?: BillImagePayment | null; /** the QR inside the picture (copy); LINE sends it as its own picture */ qrInline?: boolean }
>(({ data: d, settings, payment, qrInline = false }, ref) => {
  const logo = settings.logoUrl || '/brand/purim-logo.png';
  const discounts = [
    d.billDiscount > 0 && { label: 'ส่วนลดท้ายบิล', value: d.billDiscount },
    d.pointsDiscount > 0 && { label: 'ส่วนลดจากแต้ม', value: d.pointsDiscount },
    d.claimDiscount > 0 && { label: 'ส่วนลดสินค้าเคลม', value: d.claimDiscount },
  ].filter(Boolean) as { label: string; value: number }[];
  return (
    <div ref={ref} data-bill-image="" style={{ width: BILL_IMAGE_WIDTH }} className="bg-white p-6 text-[15px] leading-snug text-slate-900">
      <div className="flex items-center gap-3 border-b-2 border-slate-200 pb-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- drawn into a canvas, next/image adds nothing */}
        <img src={logo} alt="" className="h-14 w-14 shrink-0 rounded-xl object-contain" />
        <div className="min-w-0 flex-1">
          <div className="text-[20px] font-bold break-words">{settings.storeName || 'ร้าน'}</div>
          {settings.storePhone && <div className="text-[13px] text-slate-600">โทร {settings.storePhone}</div>}
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[17px] font-bold text-indigo-700">รายการสินค้า</div>
          {d.source === 'order' && d.reference && <div className="text-[13px] font-bold text-slate-700" data-bill-image-ref="">บิล {d.reference}</div>}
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
      {payment && <PaymentBox p={payment} qrInline={qrInline} />}
      {d.note && <div className="mt-3 text-[13px] text-slate-600 whitespace-pre-wrap break-words">หมายเหตุ: {d.note}</div>}
      <div className="mt-3 text-center text-[12px] text-slate-400">
        {payment?.method === 'PAID' ? 'รูปนี้ไม่ใช่ใบเสร็จรับเงิน' : 'รายการนี้ยังไม่ใช่ใบเสร็จรับเงิน'}
      </div>
    </div>
  );
});
BillImageCard.displayName = 'BillImageCard';

/** The QR of a transfer as its own picture (sent to LINE after the bill: easy to save and scan in a bank app). */
export const BillQrCard = React.forwardRef<
  HTMLDivElement,
  { settings: StoreSettings; payment: Extract<BillImagePayment, { method: 'TRANSFER' }>; customerName?: string | null }
>(({ settings, payment: p, customerName }, ref) => (
  <div ref={ref} data-bill-qr="" style={{ width: BILL_IMAGE_WIDTH }} className="bg-white p-6 text-[15px] leading-snug text-slate-900">
    <div className="flex items-center gap-3 border-b-2 border-slate-200 pb-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- drawn into a canvas, next/image adds nothing */}
      <img src={settings.logoUrl || '/brand/purim-logo.png'} alt="" className="h-12 w-12 shrink-0 rounded-xl object-contain" />
      <div className="min-w-0 flex-1">
        <div className="text-[19px] font-bold break-words">{settings.storeName || 'ร้าน'}</div>
        <div className="text-[13px] text-slate-600">สแกนเพื่อชำระเงิน{customerName ? ` · คุณ${customerName}` : ''}</div>
      </div>
    </div>
    <div className="mt-4 flex justify-center">
      <PaymentQr p={p} size={340} />
    </div>
    <div className="mt-4 flex items-center gap-3 rounded-xl bg-slate-50 px-3 py-2.5">
      <BankLogo account={p.bank} size={40} />
      <div className="min-w-0 flex-1">
        <div className="font-bold break-words">{p.bank.bankName}</div>
        <div className="text-[17px] font-bold tabular-nums">{p.bank.accountNumber}</div>
        <div className="text-[13px] text-slate-600 break-words">ชื่อบัญชี {p.bank.accountName}</div>
      </div>
    </div>
    <div className="mt-3 flex items-center justify-between rounded-xl bg-sky-50 px-4 py-2 leading-normal">
      <span className="font-bold">{amountLabel(p)}</span>
      <span className="text-[26px] leading-[1.5] font-bold text-sky-800 tabular-nums">฿{slipMoney(p.amount)}</span>
    </div>
  </div>
));
BillQrCard.displayName = 'BillQrCard';

const waitImages = (el: HTMLElement) =>
  Promise.all(Array.from(el.querySelectorAll('img')).map((img) =>
    img.complete ? Promise.resolve() : new Promise<void>((res) => { img.onload = () => res(); img.onerror = () => res(); })));

/** the picture html2canvas 1.4 measures font baselines with (dist/html2canvas.js SMALL_IMAGE) */
const H2C_METRICS_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/** Draw a card off-screen (2x, sharp on phones). */
async function renderToCanvas(card: (ref: (n: HTMLDivElement | null) => void) => ReactNode): Promise<HTMLCanvasElement> {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-20000px;top:0;pointer-events:none;';
  document.body.appendChild(host);
  const root = createRoot(host);
  const fix = document.createElement('style');
  try {
    const el = await new Promise<HTMLDivElement>((resolve) => {
      root.render(card((n) => { if (n) resolve(n); }));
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

export function renderBillCanvas(
  data: DeliveryNoteData,
  settings: StoreSettings,
  payment?: BillImagePayment | null,
  opts: { qrInline?: boolean } = {},
): Promise<HTMLCanvasElement> {
  return renderToCanvas((ref) => <BillImageCard ref={ref} data={data} settings={settings} payment={payment} qrInline={opts.qrInline} />);
}

export function renderQrCanvas(settings: StoreSettings, payment: Extract<BillImagePayment, { method: 'TRANSFER' }>, customerName?: string | null) {
  return renderToCanvas((ref) => <BillQrCard ref={ref} settings={settings} payment={payment} customerName={customerName} />);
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
