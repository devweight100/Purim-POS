'use client';

import React, { useRef, useState } from 'react';
import { toast } from 'sonner';
import { FileText, Printer } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { A4StoreHeader } from '@/components/common/A4StoreHeader';
import { A4CarriedForward, A4Clamp, A4PagedDocument } from '@/components/common/A4PagedDocument';
import { charsPerLine, estimateLines, PX_MM, type A4FrameLayout } from '@/lib/a4-layout';
import { formatDocDate, thaiBahtText } from '@/lib/utils';
import { formatQty } from '@/lib/qty';
import { loadStoreSettings, type StoreSettings } from '@/lib/store-settings-storage';
import { printDocumentIframe } from '@/lib/pdf-print-service';
import { useEnterSubmit } from '@/lib/keyboard/enter-submit';
import { slipMoney } from '@/components/pos/slip-parts';
import type { QuotationDetail } from '@/lib/quotations';

/*
 * ใบเสนอราคา on A4 (owner 2026-12-11, docs/quotations-and-picking-check.md), in the fixed A4 frame of every printed
 * A4 document (docs/a4-fixed-layout.md): shop + title + customer / document boxes on every sheet, the line table,
 * totals + validity + signatures at the same place on every sheet.
 */
const QT_FIXED_PX = 32 + 64 + 64 + 92 + 100;
export function quotationA4Layout(q: Pick<QuotationDetail, 'note'>): A4FrameLayout {
  return { paddingMm: 10, headerMm: 64 + (q.note ? 8 : 0), footerMm: 70, tableHeadMm: 8, fontPx: 12, linePx: 16, rowPadPx: 9 };
}
export function quotationRowLines(items: QuotationDetail['items']): number[] {
  const cpl = charsPerLine(190 - QT_FIXED_PX * PX_MM, 12.5, 18);
  return items.map((l) => estimateLines(l.name, cpl, 3));
}

export const QuotationA4 = React.forwardRef<HTMLDivElement, { q: QuotationDetail; settings: StoreSettings }>(({ q, settings }, ref) => {
  // a discount column only when a line has a discount (the usual quotation keeps its layout)
  const hasDiscount = q.items.some((l) => (l.discount ?? 0) > 0);
  const discountSum = q.items.reduce((s, l) => s + (l.discount ?? 0), 0);
  return (
  <div ref={ref} data-quotation="a4">
    <A4PagedDocument
      layout={quotationA4Layout(q)}
      rowLines={quotationRowLines(q.items)}
      amounts={q.items.map((l) => l.total)}
      pageTestId="quotation-a4-page"
      pageClassName="text-[12px] !shadow-none"
      header={() => (
        <div className="space-y-3">
          <div className="flex justify-between items-start gap-4 pb-2.5 border-b-2 border-slate-800">
            <A4StoreHeader settings={settings} className="max-w-[440px]" />
            <div className="text-right border-2 border-slate-800 p-2.5 rounded-lg min-w-[210px]">
              <div className="text-[18px] font-bold">ใบเสนอราคา</div>
              <div className="text-[11px] font-bold">QUOTATION</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="border border-slate-300 rounded-lg p-2.5 space-y-0.5">
              <div className="font-bold border-b border-slate-200 pb-1 mb-1">ลูกค้า</div>
              <div className="text-[13px] font-bold truncate">{q.customer?.name || q.contactName}</div>
              {q.contactPhone && <div>โทร: {q.contactPhone}</div>}
              {q.customer?.taxId && <div>เลขประจำตัวผู้เสียภาษี: {q.customer.taxId}</div>}
              {q.address && <A4Clamp lines={2} className="whitespace-pre-wrap">ที่อยู่: {q.address}</A4Clamp>}
            </div>
            <div className="border border-slate-300 rounded-lg p-2.5 space-y-0.5">
              <div className="font-bold border-b border-slate-200 pb-1 mb-1">ข้อมูลเอกสาร</div>
              <div className="flex justify-between gap-2"><span>เลขที่</span><b>{q.quotationNo}</b></div>
              <div className="flex justify-between gap-2"><span>วันที่</span><span>{formatDocDate(q.createdAt)}</span></div>
              <div className="flex justify-between gap-2"><span>ยืนราคาถึง</span><span>{q.validUntil ? formatDocDate(q.validUntil) : '-'}</span></div>
              <div className="flex justify-between gap-2"><span>การรับของ</span><span>{q.fulfillment === 'DELIVERY' ? 'ร้านไปส่ง' : 'รับเองที่ร้าน'}</span></div>
              <div className="flex justify-between gap-2"><span>ผู้เสนอราคา</span><span>{q.createdBy?.name || '-'}</span></div>
            </div>
          </div>
          {q.note && <A4Clamp lines={2} className="whitespace-pre-wrap">หมายเหตุ: {q.note}</A4Clamp>}
        </div>
      )}
      tableBoxClassName="border border-slate-400"
      theadClassName="bg-slate-100"
      tableHead={(
        <>
          <th className="border border-slate-400 px-1.5 py-0" style={{ width: 32 }}>#</th>
          <th className="border border-slate-400 px-2 py-0 text-left">รายการ</th>
          <th className="border border-slate-400 px-1.5 py-0 text-right" style={{ width: 64 }}>จำนวน</th>
          <th className="border border-slate-400 px-1.5 py-0" style={{ width: 64 }}>หน่วย</th>
          <th className="border border-slate-400 px-1.5 py-0 text-right" style={{ width: 92 }}>ราคา/หน่วย</th>
          {hasDiscount && <th className="border border-slate-400 px-1.5 py-0 text-right" style={{ width: 72 }}>ส่วนลด</th>}
          <th className="border border-slate-400 px-1.5 py-0 text-right" style={{ width: 100 }}>จำนวนเงิน</th>
        </>
      )}
      renderRow={(i, lines) => {
        const l = q.items[i];
        return (
          <>
            <td className="border border-slate-300 px-1.5 py-1 align-top text-center">{i + 1}</td>
            <td className="border border-slate-300 px-2 py-1 align-top"><A4Clamp lines={lines}>{l.name}</A4Clamp></td>
            <td className="border border-slate-300 px-1.5 py-1 align-top text-right tabular-nums">{formatQty(l.quantity, { grouping: true })}</td>
            <td className="border border-slate-300 px-1.5 py-1 align-top text-center truncate">{l.unitName}</td>
            <td className="border border-slate-300 px-1.5 py-1 align-top text-right tabular-nums">{slipMoney(l.unitPrice)}</td>
            {hasDiscount && (
              <td className="border border-slate-300 px-1.5 py-1 align-top text-right tabular-nums" data-testid="quotation-a4-discount">
                {l.discountType === 'percent' ? `${l.discountValue}%` : (l.discount ?? 0) > 0 ? slipMoney(l.discount ?? 0) : ''}
              </td>
            )}
            <td className="border border-slate-300 px-1.5 py-1 align-top text-right tabular-nums">{slipMoney(l.total)}</td>
          </>
        );
      }}
      fillerCells={Array.from({ length: hasDiscount ? 7 : 6 }, () => 'border-x border-slate-300')}
      footer={(page) => (
        <div className="space-y-2 pt-3">
          <div className="grid grid-cols-2 gap-4 break-inside-avoid">
            <div className="self-start space-y-1 text-[11px] text-slate-700">
              <div className="border border-slate-300 rounded-lg p-2 text-center font-bold text-[12px] text-slate-900">({thaiBahtText(q.totalAmount)})</div>
              <div>ราคานี้ยืนถึง {q.validUntil ? formatDocDate(q.validUntil) : 'ตามที่ตกลง'} · ยังไม่ใช่ใบเสร็จรับเงิน</div>
            </div>
            {!page.isLast ? <A4CarriedForward page={page} className="self-start" label="รวมยกไป (Carried Forward)" /> : (
              <div className="space-y-1">
                {discountSum > 0 && (
                  <>
                    <div className="flex justify-between"><span>รวมเป็นเงิน</span><span className="tabular-nums">{slipMoney(q.subtotal + discountSum)}</span></div>
                    <div className="flex justify-between"><span>ส่วนลดรายการ</span><span className="tabular-nums">-{slipMoney(discountSum)}</span></div>
                  </>
                )}
                <div className="flex justify-between"><span>รวมค่าสินค้า ({q.items.length} รายการ)</span><span className="tabular-nums">{slipMoney(q.subtotal)}</span></div>
                {q.fulfillment === 'DELIVERY' && <div className="flex justify-between"><span>ค่าส่ง</span><span className="tabular-nums">{slipMoney(q.deliveryFee)}</span></div>}
                <div className="flex justify-between border-t-2 border-slate-800 pt-1 text-[15px] font-bold">
                  <span>ยอดรวมทั้งสิ้น</span>
                  <span className="tabular-nums">{slipMoney(q.totalAmount)}</span>
                </div>
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-10 pt-4 break-inside-avoid text-center">
            <div>
              <div className="border-b border-dotted border-slate-800 h-8" />
              <div className="mt-1">ผู้เสนอราคา</div>
              <div className="text-[11px] text-slate-600">วันที่ ......../......../........</div>
            </div>
            <div>
              <div className="border-b border-dotted border-slate-800 h-8" />
              <div className="mt-1">ผู้อนุมัติสั่งซื้อ (ลูกค้า)</div>
              <div className="text-[11px] text-slate-600">วันที่ ......../......../........</div>
            </div>
          </div>
        </div>
      )}
    />
  </div>
  );
});
QuotationA4.displayName = 'QuotationA4';

/** Preview + print of one quotation on A4 (Enter = print, Esc = close). */
export function QuotationPrintDialog({ q, onClose }: { q: QuotationDetail | null; onClose: () => void }) {
  const [settings] = useState<StoreSettings>(() => loadStoreSettings());
  const docRef = useRef<HTMLDivElement>(null);
  const print = async () => {
    if (!q || !docRef.current) return;
    const el = (docRef.current.firstElementChild as HTMLElement | null) || docRef.current;
    await printDocumentIframe(el, `ใบเสนอราคา ${q.quotationNo}`, 'a4');
    toast.success(`ส่งพิมพ์ใบเสนอราคา ${q.quotationNo} แล้ว`);
    onClose();
  };
  const onEnter = useEnterSubmit(print, { disabled: !q });
  return (
    <Dialog open={!!q} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        onKeyDown={onEnter}
        data-testid="quotation-print-dialog"
        className="flex flex-col gap-0 p-0 overflow-hidden w-[calc(100vw-2rem)] sm:max-w-[920px] h-[min(900px,calc(100dvh-2rem))] bg-white"
      >
        <DialogHeader className="border-b border-slate-200 pl-6 pr-16 py-4 bg-slate-50 shrink-0">
          <DialogTitle className="text-xl font-semibold flex items-center gap-2.5">
            <FileText className="w-6 h-6 text-sky-600 shrink-0" /> ใบเสนอราคา {q?.quotationNo}
          </DialogTitle>
          <DialogDescription className="text-sm text-slate-500">กระดาษ A4 · Enter = พิมพ์ · Esc = ปิด</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center justify-end gap-btn px-6 py-3 border-b border-slate-200 shrink-0">
          <Button type="button" variant="outline" onClick={onClose}>ปิด</Button>
          <Button type="button" onClick={() => void print()} autoFocus data-testid="quotation-print">
            <Printer className="w-4 h-4" /> พิมพ์ใบเสนอราคา
          </Button>
        </div>
        <div className="flex-1 min-h-0 overflow-auto bg-slate-200/70 p-4">
          {q && (
            <div ref={docRef} className="w-fit mx-auto shadow-md">
              <QuotationA4 q={q} settings={settings} />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
