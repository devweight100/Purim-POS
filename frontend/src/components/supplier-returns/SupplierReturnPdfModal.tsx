'use client';

import { apiFetch } from '@/lib/api';
import { normDocNameMode, type DocNameMode } from '@shared/product-names';
import { DocNameModeToggle } from '@/components/common/DocNameModeToggle';
import { useRef, useState } from 'react';
import { 
  Building2, CheckCircle2, Download, Printer, 
  X, FileText, ShieldAlert, Package, Tag
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { formatCurrency, formatDocDate } from '@/lib/utils';
import { SupplierReturnNote } from '@/lib/types';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { A4StoreHeader } from '@/components/common/A4StoreHeader';
import { A4CarriedForward, A4Clamp, A4PagedDocument, a4WordsText } from '@/components/common/A4PagedDocument';
import { charsPerLine, estimateLines, PX_MM, type A4FrameLayout } from '@/lib/a4-layout';
import { printDocumentIframe, exportElementToPdf } from '@/lib/pdf-print-service';
import { BarcodeView } from '@/components/common/BarcodeView';
import { toast } from 'sonner';
import { formatQty } from '@/lib/qty';

interface SupplierReturnPdfModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnNote: SupplierReturnNote | null;
  /** the note after "ใช้ชื่อร้าน / ใช้ชื่อผู้ผลิต" was changed here (saved on the server) */
  onNoteChange?: (note: SupplierReturnNote) => void;
}

/*
 * Fixed A4 frame (docs/a4-fixed-layout.md): full header (shop, title, supplier box) and full footer (credit total,
 * notes / deductions, signatures) on EVERY sheet at the same place; the item table between them has a fixed height.
 */
export const SUPPLIER_RETURN_A4_LAYOUT: A4FrameLayout = { paddingMm: 10, headerMm: 68, footerMm: 82, tableHeadMm: 9, fontPx: 12, linePx: 16, rowPadPx: 7 };
const SR_REASON_PX = 192;

/** Planned lines of each return row: name (up to 3) + SKU line + claim line; the reason column may need more. */
export function supplierReturnRowLines(items: Array<{ printedName: string; itemType: string; claimId?: string; defectReason?: string; returnReason?: string }>): number[] {
  const fixedPx = 48 + SR_REASON_PX + 80 + 96 + 112;
  const nameCpl = charsPerLine(190 - fixedPx * PX_MM, 12.5, 24);
  const reasonCpl = charsPerLine(SR_REASON_PX * PX_MM, 12, 20);
  return items.map((i) => {
    const defective = i.itemType === 'DEFECTIVE';
    const nameCol = estimateLines(i.printedName, nameCpl, 3) + 1 + (defective && i.claimId ? 1 : 0);
    const reason = `คืนสต็อก ${defective ? i.defectReason || 'สินค้าชำรุดจากการใช้งาน' : i.returnReason || 'สินค้าปกติขายไม่ออก / คืนสต็อก'}`;
    return Math.max(nameCol, estimateLines(reason, reasonCpl, 3));
  });
}

export function SupplierReturnPdfModal({
  open,
  onOpenChange,
  returnNote: noteProp,
  onNoteChange,
}: SupplierReturnPdfModalProps) {
  const docRef = useRef<HTMLDivElement>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [changed, setChanged] = useState<SupplierReturnNote | null>(null);
  const [modeBusy, setModeBusy] = useState(false);
  const storeSettings = loadStoreSettings();
  const returnNote = noteProp && changed && changed.id === noteProp.id ? { ...noteProp, docNameMode: changed.docNameMode, items: changed.items } : noteProp;

  if (!returnNote) return null;
  const docNameMode: DocNameMode = normDocNameMode(returnNote.docNameMode);
  const changeDocNameMode = async (mode: DocNameMode) => {
    if (mode === docNameMode || modeBusy) return;
    setModeBusy(true);
    try {
      const updated = (await apiFetch(`/supplier-returns/${encodeURIComponent(returnNote.id)}/doc-name-mode`, { method: 'PATCH', body: JSON.stringify({ mode }) })) as SupplierReturnNote;
      setChanged(updated);
      onNoteChange?.(updated);
    } catch (err) {
      toast.error('เปลี่ยนชื่อสินค้าบนเอกสารไม่สำเร็จ: ' + ((err as Error | undefined)?.message || 'ติดต่อเซิร์ฟเวอร์ไม่ได้'));
    } finally {
      setModeBusy(false);
    }
  };

  // tolerate server-shaped items (product.{name,sku}, unitPrice) so names and line totals always print
  const noteItems = (returnNote.items || []).map((raw) => {
    const i = raw as typeof raw & { product?: { name?: string; sku?: string }; unitPrice?: number };
    const quantity = Number(i.quantity) || 0;
    const unitCost = Number(i.unitCost ?? i.unitPrice) || 0;
    const totalCost = Number(i.totalCost) || Math.round(quantity * unitCost * 100) / 100;
    return {
      ...i,
      productName: i.productName || i.product?.name || 'สินค้า',
      // printed name for the note's name mode (server-resolved), else the line's shop name
      printedName: i.docName || i.productName || i.product?.name || 'สินค้า',
      sku: i.sku || i.product?.sku || '-',
      quantity,
      unitCost,
      totalCost,
    };
  });
  const defectiveItems = noteItems.filter((i) => i.itemType === 'DEFECTIVE');
  const overstockItems = noteItems.filter((i) => i.itemType === 'OVERSTOCK');

  const defectiveTotal = returnNote.defectiveTotalCost !== undefined 
    ? returnNote.defectiveTotalCost 
    : defectiveItems.reduce((s, i) => s + i.totalCost, 0);

  const overstockTotal = returnNote.overstockTotalCost !== undefined 
    ? returnNote.overstockTotalCost 
    : overstockItems.reduce((s, i) => s + i.totalCost, 0);

  const totalItemCost = defectiveTotal + overstockTotal;
  // defective lines first, then overstock (numbered in this order)
  const orderedItems = [...defectiveItems, ...overstockItems];
  const rowLines = supplierReturnRowLines(orderedItems);

  // Print via iframe with 100% WYSIWYG style preservation
  const handlePrint = () => {
    if (!docRef.current) return;
    printDocumentIframe(docRef.current, `ใบส่งคืนสินค้า / ใบลดหนี้ - ${returnNote.id}`, 'a4');
  };

  // Export to PDF (Strict WYSIWYG A4 Fit)
  const handleDownloadPdf = async () => {
    if (!docRef.current) return;
    setIsExporting(true);
    toast.loading('กำลังสร้างไฟล์ PDF...', { id: 'supplier-return-pdf' });
    try {
      const filename = `DebitNote_${returnNote.id}.pdf`;
      const success = await exportElementToPdf(docRef.current, filename, 'a4');
      if (success) {
        toast.success('ดาวน์โหลดไฟล์ PDF สำเร็จเรียบร้อย', { id: 'supplier-return-pdf' });
      } else {
        toast.error('ไม่สามารถสร้างไฟล์ PDF ได้', { id: 'supplier-return-pdf' });
      }
    } catch (e) {
      console.error('PDF export failed:', e);
      toast.error('สร้าง PDF ไม่สำเร็จ', { id: 'supplier-return-pdf' });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] sm:max-w-4xl max-h-[92vh] flex flex-col bg-slate-100 border-slate-200 text-slate-900 rounded-3xl p-4 sm:p-6 shadow-2xl overflow-hidden">
        {/* Header */}
        <DialogHeader className="pb-2.5 border-b border-slate-200 shrink-0">
          <div className="flex items-center justify-between">
            <DialogTitle className="text-lg font-bold flex items-center gap-2 text-slate-800">
              <FileText className="w-5 h-5 text-indigo-600" />
              <span>ใบส่งคืนสินค้า / ใบลดหนี้ผู้จำหน่าย (Debit Note)</span>
            </DialogTitle>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <DocNameModeToggle value={docNameMode} onChange={(m) => void changeDocNameMode(m)} disabled={modeBusy} label="ชื่อสินค้า" />
              <Badge variant="outline" className="font-mono text-xs px-2.5 py-0.5 bg-white font-bold text-indigo-700 border-indigo-200">
                {returnNote.id}
              </Badge>
            </div>
          </div>
        </DialogHeader>

        {/* Scrollable Printable Document Preview (A4 Sheet Preview) */}
        <div className="flex-1 overflow-y-auto pr-1 py-4 flex justify-center bg-slate-200/70 rounded-2xl border border-slate-300">
          <A4PagedDocument
            ref={docRef}
            layout={SUPPLIER_RETURN_A4_LAYOUT}
            rowLines={rowLines}
            amounts={orderedItems.map((i) => i.totalCost)}
            pageTestId="supplier-return-a4-page"
            pageClassName="text-slate-800 select-none"
            header={() => (
              <div className="space-y-2">
            {/* Store & Document Header */}
            <div className="flex justify-between items-start border-b-2 border-slate-800 pb-2">
              <A4StoreHeader settings={storeSettings} showHeaderText={false} className="max-w-[58%]" />

              <div className="text-right space-y-0.5">
                <h3 className="text-sm font-black text-indigo-900 uppercase tracking-tight">
                  ใบส่งคืนสินค้า / ใบลดหนี้
                </h3>
                <p className="text-[10px] font-semibold text-slate-500">DEBIT NOTE / RETURN NOTE</p>
                <div className="pt-1 text-[10px] space-y-0.5 font-mono">
                  <p><b className="text-slate-700">เลขที่:</b> <span className="text-indigo-600 font-bold">{returnNote.id}</span></p>
                  <p><b className="text-slate-700">วันที่:</b> {formatDocDate(returnNote.returnDate)}</p>
                  {returnNote.linkedPoNumber && (
                    <p><b className="text-slate-700">อ้างอิงใบสั่งซื้อ:</b> <span className="font-bold text-amber-700">{returnNote.linkedPoNumber}</span></p>
                  )}
                </div>
                <div className="pt-1 flex justify-end">
                  <BarcodeView value={returnNote.id} height={26} />
                </div>
              </div>
            </div>

            {/* Supplier & Store Information Grid */}
            <div className="grid grid-cols-2 gap-3 bg-slate-50/90 px-3 py-2 rounded-lg border border-slate-200 text-[10.5px]">
              <div className="space-y-0.5">
                <span className="text-[9.5px] font-bold text-slate-500 uppercase tracking-wider block">
                  ส่งคืนถึงบริษัทผู้จำหน่าย (Supplier):
                </span>
                <p className="font-bold text-slate-900 text-xs">{returnNote.supplierName}</p>
                {returnNote.supplierContact && (
                  <p className="text-slate-600 text-[10px]">ผู้ติดต่อ: {returnNote.supplierContact}</p>
                )}
                {returnNote.supplierPhone && (
                  <p className="text-slate-600 text-[10px]">โทรศัพท์: {returnNote.supplierPhone}</p>
                )}
                {returnNote.supplierAddress && (
                  <p className="text-slate-600 text-[10px] leading-tight truncate">{returnNote.supplierAddress}</p>
                )}
              </div>

              <div className="space-y-1 text-right">
                <span className="text-[9.5px] font-bold text-slate-500 uppercase tracking-wider block">
                  สถานะเอกสาร & วัตถุประสงค์:
                </span>
                <div>
                  {returnNote.status === 'DEDUCTED' ? (
                    <Badge className="bg-emerald-600 text-white font-bold text-[10px] py-0">หักลดหนี้ในบิล PO แล้ว</Badge>
                  ) : returnNote.status === 'PARTIALLY_DEDUCTED' ? (
                    <Badge className="bg-sky-600 text-white font-bold text-[10px] py-0">หักลดหนี้บางส่วน</Badge>
                  ) : returnNote.status === 'CANCELLED' ? (
                    <Badge variant="outline" className="border-slate-300 text-slate-400 text-[10px] py-0">ยกเลิกเอกสารแล้ว</Badge>
                  ) : (
                    <Badge variant="outline" className="border-amber-400 text-amber-800 bg-amber-50 font-bold text-[10px] py-0">
                      รอหักลดหนี้กับบริษัท
                    </Badge>
                  )}
                </div>
                <p className="text-slate-600 text-[10px] pt-0.5">
                  ผู้ออกเอกสาร: <strong className="text-slate-800">{returnNote.createdBy || 'เจ้าหน้าที่ฝ่ายส่งคืน'}</strong>
                </p>
              </div>
            </div>

              </div>
            )}
            tableBoxClassName="border border-slate-300 rounded-xl overflow-hidden bg-white"
            theadClassName="bg-slate-100 text-slate-800 font-bold border-b-2 border-slate-300"
            tableHead={(
              <>
                <th className="py-0 px-2 text-center border-r border-slate-300" style={{ width: 48 }}>ลำดับ</th>
                <th className="py-0 px-3 text-center border-r border-slate-300">รายการสินค้า / รหัสสินค้า (SKU)</th>
                <th className="py-0 px-2.5 text-center border-r border-slate-300" style={{ width: SR_REASON_PX }}>หมวดหมู่ / อาการชำรุด / เหตุผล</th>
                <th className="py-0 px-2 text-center border-r border-slate-300" style={{ width: 80 }}>จำนวน</th>
                <th className="py-0 px-2.5 text-center border-r border-slate-300" style={{ width: 96 }}>ราคาทุน (฿)</th>
                <th className="py-0 px-3 text-center" style={{ width: 112 }}>รวมทุน (฿)</th>
              </>
            )}
            rowClassName={() => 'border-t border-slate-200'}
            renderRow={(idx, lines) => {
              const item = orderedItems[idx];
              const defective = item.itemType === 'DEFECTIVE';
              const nameLines = Math.max(1, lines - 1 - (defective && item.claimId ? 1 : 0));
              return (
                <>
                  <td className="py-[3px] px-2 border-r border-slate-300 align-top text-center font-mono text-slate-500">{idx + 1}</td>
                  <td className="py-[3px] px-2 border-r border-slate-300 align-top px-3">
                    <A4Clamp lines={nameLines} className="font-bold text-slate-900"><span data-testid="sr-pdf-line-name">{item.printedName}</span></A4Clamp>
                    <p className="text-[10px] text-slate-500 font-mono truncate">SKU: {item.sku}{item.docCode ? ` · รหัสผู้ขาย: ${item.docCode}` : ''}</p>
                    {defective && item.claimId && (
                      <p className="text-[9.5px] text-indigo-600 font-mono font-medium truncate">ใบเคลม: #{item.claimId}</p>
                    )}
                  </td>
                  <td className={`py-[3px] px-2 border-r border-slate-300 align-top px-2.5 font-medium ${defective ? 'text-rose-700' : 'text-sky-800'}`}>
                    <A4Clamp lines={lines}>
                      <span className={`inline-block border text-[10px] px-1.5 rounded font-bold mr-1 leading-[14px] ${defective ? 'bg-rose-50 text-rose-700 border-rose-200' : 'bg-sky-50 text-sky-700 border-sky-200'}`}>{defective ? 'ชำรุด' : 'คืนสต็อก'}</span>
                      {defective ? item.defectReason || 'สินค้าชำรุดจากการใช้งาน' : item.returnReason || 'สินค้าปกติขายไม่ออก / คืนสต็อก'}
                    </A4Clamp>
                  </td>
                  <td className="py-[3px] px-2 border-r border-slate-300 align-top text-center font-mono font-bold whitespace-nowrap">
                    {formatQty(item.quantity, { grouping: true })} {item.unitName || 'ชิ้น'}
                  </td>
                  <td className="py-[3px] px-2 border-r border-slate-300 align-top px-2.5 text-right font-mono whitespace-nowrap">{formatCurrency(item.unitCost)}</td>
                  <td className="py-[3px] px-2 border-r border-slate-300 align-top px-3 border-r-0 text-right font-mono font-bold text-slate-900 whitespace-nowrap">{formatCurrency(item.totalCost)}</td>
                </>
              );
            }}
            fillerCells={['border-r border-slate-300', 'border-r border-slate-300', 'border-r border-slate-300', 'border-r border-slate-300', 'border-r border-slate-300', '']}
            footer={(page) => (
              <div className="space-y-2">
              <div className="border-2 border-slate-300 rounded-xl bg-slate-50 p-3 space-y-1.5 mt-2">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-slate-700 font-medium">
                    จำนวนสินค้ารวม: <b className="text-slate-900 font-mono font-bold">{formatQty(returnNote.totalQuantity, { grouping: true })} ชิ้น</b>
                    {defectiveItems.length > 0 && overstockItems.length > 0 && (
                      <span className="text-slate-500 ml-2">(ชำรุด {formatCurrency(defectiveTotal)} • ปกติ {formatCurrency(overstockTotal)})</span>
                    )}
                  </span>
                  <span className="font-bold text-indigo-900 text-xs font-sans">
                    ({a4WordsText(page, returnNote.totalCreditAmount)})
                  </span>
                </div>
                {!page.isLast ? <A4CarriedForward page={page} /> : (
                <div className="flex justify-between items-center pt-1 border-t border-slate-200">
                  <span className="font-black text-slate-900 text-sm">
                    มูลค่าลดหนี้สุทธิที่หักจริง (Total Credit Amount):
                  </span>
                  <span className="font-black text-indigo-700 text-base font-mono">
                    {formatCurrency(returnNote.totalCreditAmount)}
                  </span>
                </div>
                )}
              </div>
            {/* Notes & Deductions Summary Row */}
            <div className="grid grid-cols-2 gap-3 pt-0.5">
              <div className="space-y-1 bg-slate-50 p-2.5 rounded-lg border border-slate-200 text-[10.5px]">
                <p className="font-bold text-slate-700 flex items-center gap-1">
                  <Tag className="w-3 h-3 text-indigo-600" />
                  <span>หมายเหตุประกอบเอกสาร:</span>
                </p>
                <p className="text-slate-600 leading-relaxed italic">
                  {returnNote.notes || 'ส่งคืนสินค้าตามข้อตกลงเพื่อหักลดยอดหนี้ในใบเรียกเก็บเงิน/ใบสั่งซื้อของบริษัท'}
                </p>
              </div>

              <div className="space-y-1 bg-indigo-50/40 p-2.5 rounded-lg border border-indigo-200 text-[10.5px]">
                <div className="flex justify-between text-slate-600">
                  <span>เครดิตคงเหลือที่ยังไม่ได้หัก:</span>
                  <strong className="font-mono text-emerald-700 font-bold">{formatCurrency(returnNote.remainingCreditAmount)}</strong>
                </div>
                {returnNote.deductions && returnNote.deductions.length > 0 && (
                  <div className="pt-1 border-t border-indigo-200 space-y-0.5 text-[9.5px]">
                    <span className="font-bold text-slate-700 block">ประวัติการตัดหนี้ในใบ PO:</span>
                    {returnNote.deductions.map((d, i) => (
                      <div key={i} className="flex justify-between text-slate-600">
                        <span>• ตัดหนี้บิล {d.billNumber}:</span>
                        <strong className="text-emerald-700 font-mono">-{formatCurrency(d.deductedAmount)}</strong>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            {/* Signature Blocks (Pinned at bottom of A4) */}
            <div className="pt-4 pb-1 border-t border-slate-300 grid grid-cols-2 gap-8 text-center text-xs">
              <div className="space-y-4">
                <p className="font-bold text-slate-700">ผู้ส่งคืนสินค้า (ตัวแทนร้านปุริม)</p>
                <div className="border-b border-dashed border-slate-400 w-44 mx-auto"></div>
                <p className="text-slate-500 text-[10.5px]">วันที่: ......./......./............</p>
              </div>
              <div className="space-y-4">
                <p className="font-bold text-slate-700">ผู้รับมอบสินค้า (ตัวแทนบริษัทผู้จำหน่าย)</p>
                <div className="border-b border-dashed border-slate-400 w-44 mx-auto"></div>
                <p className="text-slate-500 text-[10.5px]">วันที่: ......./......./............</p>
              </div>
            </div>
              </div>
            )}
          />
        </div>

        {/* Footer Actions */}
        <DialogFooter className="pt-2.5 border-t border-slate-200 flex justify-between items-center shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="rounded-xl font-bold text-slate-700"
          >
            ปิดหน้าต่าง
          </Button>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handlePrint}
              className="gap-1.5 rounded-xl font-bold border-indigo-300 text-indigo-700 hover:bg-indigo-50"
            >
              <Printer className="w-4 h-4" />
              <span>พิมพ์เอกสาร (Print)</span>
            </Button>

            <Button
              type="button"
              onClick={handleDownloadPdf}
              disabled={isExporting}
              className="gap-1.5 rounded-xl font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-md"
            >
              <Download className="w-4 h-4" />
              <span>{isExporting ? 'กำลังสร้าง PDF...' : 'ดาวน์โหลด PDF (A4)'}</span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
