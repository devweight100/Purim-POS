'use client';

import { useRef, useState } from 'react';
import { formatCurrency, formatDocDate, formatDocDateTime } from '@/lib/utils';
import { ClaimRecord } from '@/lib/types';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { printDocumentIframe, exportElementToPdf } from '@/lib/pdf-print-service';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { 
  Printer, Download, ShieldAlert, CheckCircle2, 
  Building2, User, Phone, MapPin, FileText, Sparkles, Hash, Mail
} from 'lucide-react';
import { toast } from 'sonner';
import { BarcodeView } from '@/components/common/BarcodeView';
import { formatQty } from '@/lib/qty';
import { SLIP_WIDTH_PX, SlipShopHeader } from '@/components/pos/slip-parts';
import { getReceiptOptions } from '@/lib/receipt-options';
import { A4FooterText, A4StoreHeader } from '@/components/common/A4StoreHeader';
import { A4Clamp, A4PagedDocument, a4WordsText } from '@/components/common/A4PagedDocument';
import { charsPerLine, estimateLines, PX_MM, type A4FrameLayout } from '@/lib/a4-layout';

/*
 * Fixed A4 frame (docs/a4-fixed-layout.md): the claim voucher keeps its header (shop, title, customer box) and its
 * footer (total, resolution box, note, terms, signatures) at the same place; the footer band is sized for the
 * resolution block this claim prints.
 */
const CLAIM_REASON_PX = 168;
const CLAIM_SKU_PX = 104;
export function claimA4Layout(claim: Pick<ClaimRecord, 'resolutionType' | 'note'>): A4FrameLayout {
  const t = claim.resolutionType;
  const block = t === 'REPLACE_ITEM' ? 20 : t === 'REFUND_TRANSFER' ? 23 : isRefundResolution(t) ? 13 : t === 'STORE_DISCOUNT' ? 12 : 0;
  return { paddingMm: 10, headerMm: 68, footerMm: 90 + block + (claim.note ? 12 : 0), tableHeadMm: 9, fontPx: 12, linePx: 16, rowPadPx: 9 };
}
export function claimA4RowLines(claim: Pick<ClaimRecord, 'productName' | 'defectReason' | 'sku'>): number {
  const nameCpl = charsPerLine(190 - (48 + CLAIM_SKU_PX + CLAIM_REASON_PX + 80 + 104) * PX_MM, 12.5, 24);
  return Math.max(
    estimateLines(claim.productName, nameCpl, 3),
    estimateLines(claim.defectReason || 'ไม่ระบุอาการ', charsPerLine(CLAIM_REASON_PX * PX_MM, 12.5, 24), 3),
    estimateLines(claim.sku, charsPerLine(CLAIM_SKU_PX * PX_MM, 12.5, 24), 3),
  );
}

/** Thai labels for every claim resolution type (frontend enum + legacy/backend values). */
export const CLAIM_RESOLUTION_LABELS: Record<string, string> = {
  REPLACE_ITEM: 'เปลี่ยนสินค้าตัวใหม่ทันที (Replacement)',
  REFUND: 'คืนเงินให้ลูกค้า (Refund)',
  REFUND_CASH: 'คืนเงินสดให้ลูกค้า (Cash Refund)',
  REFUND_TRANSFER: 'โอนเงินคืนลูกค้า (Bank Transfer)',
  STORE_DISCOUNT: 'ใช้เป็นส่วนลดซื้อสินค้าในบิลใหม่ (Store Discount)',
  CLAIM_DISCOUNT: 'ใช้เป็นส่วนลดซื้อสินค้าในบิลใหม่ (Claim Discount)',
  SUPPLIER_RMA: 'ส่งเคลมบริษัทผู้จัดจำหน่าย (Supplier RMA)',
  VENDOR_CLAIM: 'ส่งเคลมบริษัทผู้จัดจำหน่าย (Vendor Claim)',
  EXCHANGE: 'เปลี่ยนสินค้า (Exchange)',
  WARRANTY: 'เคลมตามการรับประกัน (Warranty)',
  REPAIR: 'ส่งซ่อม (Repair)',
  REJECT: 'ปฏิเสธการเคลม (Reject)',
  REJECTED: 'ปฏิเสธการเคลม (Reject)',
};

export function claimResolutionLabel(type: string | null | undefined): string {
  if (!type) return '-';
  return CLAIM_RESOLUTION_LABELS[String(type).toUpperCase()] || String(type);
}

export function isRefundResolution(type: string | null | undefined): boolean {
  return String(type || '').toUpperCase().startsWith('REFUND');
}

interface ClaimReceiptPdfModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  claim: ClaimRecord | null;
}

export function ClaimReceiptPdfModal({
  open,
  onOpenChange,
  claim,
}: ClaimReceiptPdfModalProps) {
  const printDocRef = useRef<HTMLDivElement>(null);
  const [printFormat, setPrintFormat] = useState<'80mm' | 'a4'>('a4');
  const [isExporting, setIsExporting] = useState(false);
  const [storeSettings] = useState(() => loadStoreSettings());

  if (!claim) return null;

  const getResolutionLabel = (type: string) => claimResolutionLabel(type);
  // any refund (REFUND, REFUND_CASH, REFUND_TRANSFER, ...) prints the refund amount block
  const isRefund = isRefundResolution(claim.resolutionType);

  // Direct WYSIWYG Print with 100% style fidelity
  const handleNativePrint = () => {
    if (!printDocRef.current) return;
    printDocumentIframe(printDocRef.current, `ใบรับเคลมสินค้า - ${claim.id}`, printFormat);
  };

  // Download PDF (True WYSIWYG PDF file)
  const handleDownloadPdf = async () => {
    if (!printDocRef.current) return;
    setIsExporting(true);
    toast.loading('กำลังสร้างไฟล์ PDF...', { id: 'claim-pdf-gen' });
    try {
      const filename = printFormat === '80mm' ? `ClaimSlip_${claim.id}.pdf` : `ClaimDoc_A4_${claim.id}.pdf`;
      const success = await exportElementToPdf(printDocRef.current, filename, printFormat);
      if (success) {
        toast.success('ดาวน์โหลดไฟล์ PDF เรียบร้อยแล้ว', { id: 'claim-pdf-gen' });
      } else {
        toast.error('ไม่สามารถสร้างไฟล์ PDF ได้', { id: 'claim-pdf-gen' });
      }
    } catch (err) {
      console.error(err);
      toast.error('เกิดข้อผิดพลาดในการสร้าง PDF', { id: 'claim-pdf-gen' });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[98vw] max-w-5xl max-h-[94vh] bg-slate-100 border-slate-300 text-slate-900 rounded-3xl p-4 sm:p-6 shadow-2xl flex flex-col overflow-hidden">
        {/* Modal Header */}
        <DialogHeader className="pb-3 border-b border-slate-200 shrink-0">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <DialogTitle className="text-xl font-extrabold flex items-center gap-2 text-slate-900">
                <ShieldAlert className="w-5 h-5 text-indigo-600" />
                <span>ตัวอย่างเอกสารเคลมสินค้า (Claim Preview & Print)</span>
              </DialogTitle>
              <p className="text-xs text-slate-500 font-mono mt-0.5">
                เลขที่เอกสารเคลม: <span className="font-bold text-indigo-700">{claim.id}</span>
                <span className="ml-2 font-sans text-slate-400">| อ้างอิงบิลเดิม: #{claim.orderNumber}</span>
              </p>
            </div>

            {/* Print Mode Switcher & Actions */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2 bg-white p-1 rounded-xl border border-slate-300 shadow-2xs">
                <button
                  type="button"
                  onClick={() => setPrintFormat('80mm')}
                  className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    printFormat === '80mm' ? 'bg-indigo-600 text-white shadow-2xs' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  สลิป 80mm
                </button>
                <button
                  type="button"
                  onClick={() => setPrintFormat('a4')}
                  className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    printFormat === 'a4' ? 'bg-indigo-600 text-white shadow-2xs' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  กระดาษ A4
                </button>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleDownloadPdf}
                disabled={isExporting}
                className="h-9 px-3 text-xs font-bold border-slate-300 text-slate-700 hover:bg-slate-50 rounded-xl gap-1.5"
              >
                <Download className="w-4 h-4" />
                <span className="hidden sm:inline">ดาวน์โหลด PDF</span>
              </Button>

              <Button
                type="button"
                size="sm"
                onClick={handleNativePrint}
                className="h-9 px-4 text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl gap-1.5 shadow-sm cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>พิมพ์เอกสาร ({printFormat.toUpperCase()})</span>
              </Button>
            </div>
          </div>
        </DialogHeader>

        {/* ─── SCROLLABLE PREVIEW CONTAINER ─── */}
        <div className="flex-1 overflow-y-auto p-4 flex justify-center bg-slate-200/70 rounded-2xl border border-slate-300 my-2">
          {/* Target Sheet for Print & Canvas */}
          <div ref={printDocRef}>
            {/* ════════════════════════════════════════════════════════════════
                FORMAT 1: 80MM THERMAL SLIP PAPER PREVIEW
            ════════════════════════════════════════════════════════════════ */}
            {printFormat === '80mm' && (
              <div 
                className="receipt-container bg-white text-black font-sans text-[11.5px] leading-snug rounded-none space-y-2 box-border relative select-none shadow-md ring-1 ring-slate-300 print:shadow-none print:ring-0"
                // printable width of the 80 mm roll (288 px = 72 mm): the preview breaks lines like the paper
                style={{ width: SLIP_WIDTH_PX, maxWidth: '100%', boxSizing: 'border-box', color: '#000000', backgroundColor: '#ffffff', margin: '0 auto', padding: '4px 4px 8px' }}
              >
                {/* Store Header: same rules as every slip (Settings > รูปแบบใบเสร็จ) */}
                <div className="text-center space-y-1 pb-2 border-b-2 border-black">
                  <SlipShopHeader settings={storeSettings} title="ใบรับเคลมสินค้า / สลิปเปลี่ยนของ" />

                  {/* ─── BARCODE OF CLAIM ID ─── */}
                  <div className="pt-2 pb-1 flex justify-center bg-white">
                    <BarcodeView value={claim.id} width={1.8} height={44} fontSize={12} />
                  </div>
                </div>

                {/* Claim Meta */}
                <div className="text-[11.5px] space-y-1 pb-2 border-b-2 border-dashed border-black font-bold text-black">
                  <div className="flex justify-between items-center gap-1">
                    <span className="shrink-0">เลขที่ใบเคลม:</span>
                    <span className="font-black truncate text-right font-mono text-black text-[12px]">{claim.id}</span>
                  </div>
                  <div className="flex justify-between items-center gap-1">
                    <span className="shrink-0">วันที่รับเคลม:</span>
                    <span className="font-bold truncate text-right font-mono text-[11px]">{formatDocDateTime(claim.claimDate)}</span>
                  </div>
                  <div className="flex justify-between items-center gap-1">
                    <span className="shrink-0">อ้างอิงบิลเดิม:</span>
                    <span className="font-black text-black truncate text-right font-mono">#{claim.orderNumber}</span>
                  </div>
                  <div className="flex justify-between items-center gap-1">
                    <span className="shrink-0">ลูกค้า:</span>
                    <span className="font-black text-black truncate text-right max-w-[170px]">{claim.customerName || 'ลูกค้าทั่วไป (Walk-in)'}</span>
                  </div>
                  {claim.customerPhone && (
                    <div className="flex justify-between items-center gap-1">
                      <span className="shrink-0">เบอร์โทร:</span>
                      <span className="font-bold font-mono">{claim.customerPhone}</span>
                    </div>
                  )}
                </div>

                {/* Claimed Item */}
                <div className="space-y-1.5 py-1.5 border-b-2 border-dashed border-black text-[11.5px] font-bold text-black">
                  <div className="font-black text-black break-words font-sans text-[12px]">
                    1. {claim.productName}
                  </div>
                  <div className="flex justify-between text-black text-[11px] pl-1">
                    <span>รหัส: {claim.sku}</span>
                    <span>จำนวน: <b className="font-black font-mono">{formatQty(claim.quantity)} {claim.unitName}</b></span>
                  </div>
                  <div className="flex justify-between text-[11.5px] font-black text-black pl-1">
                    <span>มูลค่าเดิม:</span>
                    <span className="font-mono">{formatCurrency(claim.totalClaimValue)}</span>
                  </div>

                  {/* Defect Reason */}
                  <div className="border-2 border-black p-1.5 text-[11px] text-black font-bold my-1">
                    <b>อาการเสีย:</b> {claim.defectReason || 'ไม่ระบุอาการ'}
                  </div>
                </div>

                {/* Resolution */}
                <div className="py-1.5 border-b-2 border-dashed border-black space-y-1 text-black font-bold text-[11.5px]">
                  <div className="text-[12px] font-black text-black flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4 text-black shrink-0 stroke-[2.5]" />
                    <span>ผลการพิจารณา: {getResolutionLabel(claim.resolutionType)}</span>
                  </div>

                  {claim.resolutionType === 'REPLACE_ITEM' && (
                    <div className="text-[11px] text-black pl-1">
                      เปลี่ยนเป็น: <b>{claim.replacementProductName || claim.productName}</b>
                    </div>
                  )}

                  {isRefund && (
                    <div className="flex justify-between text-[12px] font-black text-black pl-1 pt-1 border-t border-black">
                      <span>ยอดเงินคืน:</span>
                      <span className="font-mono text-[14px]">{formatCurrency(claim.refundAmount || claim.totalClaimValue)}</span>
                    </div>
                  )}

                  {claim.resolutionType === 'STORE_DISCOUNT' && (
                    <div className="flex justify-between text-[12px] font-black text-black pl-1 pt-1 border-t border-black">
                      <span>ส่วนลดบิลนี้:</span>
                      <span className="font-mono text-[14px]">{formatCurrency(claim.discountAmount || claim.totalClaimValue)}</span>
                    </div>
                  )}
                </div>

                {/* Signatures in Slip */}
                <div className="pt-3 grid grid-cols-2 gap-2 text-center text-[10.5px] font-bold text-black">
                  <div>
                    <div className="pt-4 border-b-2 border-black mx-auto w-4/5 border-dashed" />
                    <p className="mt-1">ผู้ส่งเคลม (ลูกค้า)</p>
                  </div>
                  <div>
                    <div className="pt-4 border-b-2 border-black mx-auto w-4/5 border-dashed" />
                    <p className="font-black mt-1">({claim.cashierName || 'พนักงาน'})</p>
                  </div>
                </div>

                {/* Slip Footer Policy */}
                <div className="text-center pt-2 space-y-1 text-[10.5px] text-black font-bold border-t-2 border-black mt-2">
                  {getReceiptOptions(storeSettings).slip.showFooterText && storeSettings.receiptFooter ? (
                    <p className="whitespace-pre-wrap leading-tight">{storeSettings.receiptFooter}</p>
                  ) : (
                    <p>* โปรดเก็บสลิปนี้ไว้เป็นหลักฐานการเคลมสินค้า *</p>
                  )}
                </div>
              </div>
            )}

            {/* ════════════════════════════════════════════════════════════════
                FORMAT 2: FORMAL A4 SHEET DOCUMENT PREVIEW
            ════════════════════════════════════════════════════════════════ */}
            {printFormat === 'a4' && (
              <A4PagedDocument
                layout={claimA4Layout(claim)}
                rowLines={[claimA4RowLines(claim)]}
                pageTestId="claim-a4-page"
                pageClassName="text-xs leading-relaxed select-none"
                header={() => (
                  <div className="space-y-2">
                {/* A4 Header */}
                <div className="flex justify-between items-start border-b-2 border-slate-800 pb-2">
                  <A4StoreHeader settings={storeSettings} className="max-w-[60%]" />

                  {/* Document Title & Metadata Box */}
                  <div className="text-right space-y-1">
                    <h3 className="text-base font-black text-indigo-900 uppercase tracking-tight">
                      ใบรับเคลมสินค้า / เปลี่ยนสินค้า
                    </h3>
                    <p className="text-[10.5px] font-bold text-slate-500 font-mono">CLAIM VOUCHER / REPLACEMENT</p>
                    <div className="pt-1.5 text-xs space-y-1 font-mono">
                      <p><b className="text-slate-700">เลขที่เอกสารเคลม:</b> <span className="text-indigo-700 font-bold">{claim.id}</span></p>
                      <p><b className="text-slate-700">วันที่รับเคลม:</b> {formatDocDateTime(claim.claimDate)}</p>
                      <p><b className="text-slate-700">อ้างอิงบิลเดิม:</b> <span className="font-bold text-slate-900">#{claim.orderNumber}</span></p>
                      <p><b className="text-slate-700">วันที่ซื้อเดิม:</b> {formatDocDate(claim.orderDate)}</p>
                    </div>
                  </div>
                </div>

                {/* Customer Details Box */}
                <div className="grid grid-cols-2 gap-4 bg-slate-50 px-3 py-2 rounded-xl border border-slate-200 text-xs">
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                      ข้อมูลลูกค้า / ผู้ส่งเคลม (Customer):
                    </span>
                    <p className="font-bold text-slate-900 text-sm">{claim.customerName || 'ลูกค้าทั่วไป (Walk-in)'}</p>
                    {claim.customerPhone && (
                      <p className="text-slate-700 font-mono"><b>เบอร์โทรศัพท์:</b> {claim.customerPhone}</p>
                    )}
                  </div>

                  <div className="space-y-1 text-right">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                      ผู้ดำเนินการรับเคลม (Staff):
                    </span>
                    <p className="font-bold text-slate-900">{claim.cashierName || 'พนักงาน POS'}</p>
                    <p className="text-slate-500 text-[11px]">สถานะ: อนุมัติการเคลมเรียบร้อย</p>
                  </div>
                </div>

                    <span className="block font-bold text-xs text-slate-900 pt-1">1. รายการสินค้าที่นำมาเคลม (Claimed Items)</span>
                  </div>
                )}
                theadClassName="bg-slate-100 font-bold text-slate-800 border-b-2 border-slate-300"
                tableHead={(
                  <>
                    <th className="py-0 px-3 text-center border-r border-slate-300" style={{ width: 48 }}>ลำดับ</th>
                    <th className="py-0 px-3 text-center border-r border-slate-300" style={{ width: CLAIM_SKU_PX }}>รหัสสินค้า (SKU)</th>
                    <th className="py-0 px-3 text-center border-r border-slate-300">ชื่อรายการสินค้า</th>
                    <th className="py-0 px-3 text-center border-r border-slate-300" style={{ width: CLAIM_REASON_PX }}>สาเหตุ / อาการเสียที่พบ</th>
                    <th className="py-0 px-3 text-center border-r border-slate-300" style={{ width: 80 }}>จำนวน</th>
                    <th className="py-0 px-3 text-center" style={{ width: 104 }}>มูลค่าเดิม</th>
                  </>
                )}
                renderRow={(_i, lines) => (
                  <>
                    <td className="py-1 px-3 align-top text-center font-mono font-bold border-r border-slate-300">1</td>
                    <td className="py-1 px-3 align-top font-mono font-bold text-indigo-700 border-r border-slate-300"><A4Clamp lines={lines}>{claim.sku}</A4Clamp></td>
                    <td className="py-1 px-3 align-top font-bold text-slate-900 border-r border-slate-300"><A4Clamp lines={lines}>{claim.productName}</A4Clamp></td>
                    <td className="py-1 px-3 align-top text-rose-700 font-medium border-r border-slate-300"><A4Clamp lines={lines}>{claim.defectReason || 'ไม่ระบุอาการ'}</A4Clamp></td>
                    <td className="py-1 px-3 align-top text-center font-mono font-bold border-r border-slate-300 whitespace-nowrap">{formatQty(claim.quantity)} {claim.unitName}</td>
                    <td className="py-1 px-3 align-top text-right font-mono font-black text-slate-900 whitespace-nowrap">{formatCurrency(claim.totalClaimValue)}</td>
                  </>
                )}
                fillerCells={['border-r border-slate-300', 'border-r border-slate-300', 'border-r border-slate-300', 'border-r border-slate-300', 'border-r border-slate-300', '']}
                footer={(page) => (
                  <div className="space-y-2">
                    <div className="mt-2 border-2 border-slate-300 rounded-xl bg-slate-50 px-3 py-1.5 text-xs font-bold flex items-center justify-between gap-3">
                      <span className="text-slate-600">จำนวนรวม: {formatQty(claim.quantity)} {claim.unitName}</span>
                      <span className="text-[11px] font-medium text-slate-500 font-mono">({a4WordsText(page, claim.totalClaimValue)})</span>
                      <span className="text-slate-700">มูลค่ารวม: <span className="font-mono font-black text-indigo-700">{formatCurrency(claim.totalClaimValue)}</span></span>
                    </div>
                {/* Resolution & Compensation Box */}
                <div className="space-y-1">
                  <span className="font-bold text-xs text-slate-900">2. ผลการพิจารณาและการชดเชย (Resolution & Compensation)</span>
                  <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl px-3 py-2 space-y-1.5 text-xs">
                    <div className="flex items-center gap-2 font-bold text-indigo-950 text-sm">
                      <CheckCircle2 className="w-4 h-4 text-indigo-600 shrink-0" />
                      <span>{getResolutionLabel(claim.resolutionType)}</span>
                    </div>

                    {claim.resolutionType === 'REPLACE_ITEM' && (
                      <div className="bg-white px-3 py-1.5 rounded-lg border border-indigo-200 space-y-1 text-slate-800">
                        <p><b>สินค้าตัวใหม่ที่มอบให้ลูกค้า:</b> {claim.replacementProductName || claim.productName}</p>
                        <p><b>จำนวนที่เปลี่ยน:</b> {formatQty(claim.quantity)} {claim.unitName}</p>
                        <p className="text-emerald-700 font-semibold">✨ บันทึกการรับประกันสินค้าชิ้นใหม่ในระบบเรียบร้อยแล้ว</p>
                      </div>
                    )}

                    {isRefund && (
                      <div className="bg-white px-3 py-1.5 rounded-lg border border-rose-200 space-y-1 text-slate-800">
                        <div className="flex justify-between items-center text-sm font-black text-rose-700">
                          <span>จำนวนเงินสด / เงินโอนที่คืนให้ลูกค้า:</span>
                          <span className="font-mono text-base">{formatCurrency(claim.refundAmount || claim.totalClaimValue)}</span>
                        </div>
                        {claim.resolutionType === 'REFUND_TRANSFER' && (
                          <div className="text-xs text-slate-600 pt-1">
                            <p><b>บัญชีปลายทาง:</b> {claim.refundAccountLabel || '-'}</p>
                            <p><b>เลขที่บัญชี:</b> {claim.refundAccountNumber || '-'}</p>
                          </div>
                        )}
                      </div>
                    )}

                    {claim.resolutionType === 'STORE_DISCOUNT' && (
                      <div className="bg-white px-3 py-1.5 rounded-lg border border-emerald-200 flex justify-between items-center text-sm font-black text-emerald-800">
                        <span>มูลค่าส่วนลดเครดิตสำหรับซื้อสินค้า:</span>
                        <span className="font-mono text-base">{formatCurrency(claim.discountAmount || claim.totalClaimValue)}</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Additional Note */}
                {claim.note && (
                  <div className="px-3 py-1.5 bg-slate-50 rounded-lg border border-slate-200 text-xs">
                    <A4Clamp lines={2}><b>หมายเหตุเพิ่มเติม:</b> {claim.note}</A4Clamp>
                  </div>
                )}

                {/* Store Policy & Terms */}
                <div className="px-3 py-1.5 bg-slate-50/80 rounded-lg border border-slate-200 text-[11px] text-slate-600 space-y-0.5">
                  <span className="font-bold text-slate-800 block">เงื่อนไขการรับเคลมสินค้า:</span>
                  <p>1. เอกสารนี้ออกเพื่อเป็นหลักฐานการรับเคลมหรือเปลี่ยนสินค้าของทางร้านค้า</p>
                  <p>2. สินค้าที่เปลี่ยนใหม่หรือได้รับการชดเชยจะอยู่ภายใต้นโยบายการรับประกันของบริษัทฯ</p>
                  <A4FooterText settings={storeSettings} className="text-slate-700 pt-0.5" />
                </div>

                {/* Formal Signatures Grid (Pinned at the bottom of A4) */}
                <div className="pt-3 pb-1 border-t border-slate-300 grid grid-cols-2 gap-8 text-center text-xs">
                  <div className="space-y-2.5">
                    <p className="font-bold text-slate-700">ลงชื่อ ผู้ส่งเคลม / ลูกค้า</p>
                    <div className="pt-5 border-b border-slate-400 mx-auto w-3/4 border-dashed" />
                    <p className="text-slate-600">({claim.customerName || '................................................'})</p>
                    <p className="text-[10.5px] text-slate-400">วันที่: ......./......./...........</p>
                  </div>

                  <div className="space-y-2.5">
                    <p className="font-bold text-slate-700">ลงชื่อ ผู้รับเคลม / เจ้าหน้าที่ผู้อนุมัติ</p>
                    <div className="pt-5 border-b border-slate-400 mx-auto w-3/4 border-dashed" />
                    <p className="text-slate-900 font-bold">({claim.cashierName || 'พนักงาน POS'})</p>
                    <p className="text-[10.5px] text-slate-400">วันที่: {formatDocDateTime(claim.claimDate)}</p>
                  </div>
                </div>
                  </div>
                )}
              />
            )}
          </div>
        </div>

        {/* Modal Footer */}
        <div className="pt-2 border-t border-slate-200 flex justify-end shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="h-10 px-5 border-slate-300 text-slate-700 font-bold rounded-xl"
          >
            ปิดหน้าต่าง
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
