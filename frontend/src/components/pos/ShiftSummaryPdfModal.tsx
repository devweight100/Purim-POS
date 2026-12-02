'use client';

import { useState, useRef } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Printer, Download, ExternalLink, FileText, CheckCircle2 } from 'lucide-react';
import { formatDocDate } from '@/lib/utils';
import { SlipPaper, SlipRow, SlipShopHeader, slipMoney } from '@/components/pos/slip-parts';
import { capturePrintable as html2canvas } from '@/lib/pdf-print-service';
import jsPDF from 'jspdf';
import { toast } from 'sonner';
import { printDocumentIframe, exportElementToPdf } from '@/lib/pdf-print-service';
import { loadStoreSettings } from '@/lib/store-settings-storage';

import type { ShiftCashMovementItem, ShiftTransferAccount } from '@/lib/types';

export interface BankAccountBreakdownItem {
  accountLabel: string;
  amount: number;
}

/**
 * Displays the receiving bank account on the shift slip by its account holder name (`accountName`)
 * without ever exposing `accountNumber` (owner rule, Round 6). When two accounts share the exact
 * same `accountName`, appends the bank name (never the account number) so they stay distinguishable.
 */
export function formatSlipTransferAccountName(
  a: ShiftTransferAccount,
  allAccounts?: ShiftTransferAccount[],
): string {
  const holder = (a.accountName || '').trim();
  const bank = (a.bankName || '').trim();
  if (!holder) return bank || 'บัญชีรับโอน';
  const duplicateHolder =
    Array.isArray(allAccounts) &&
    allAccounts.filter((x) => (x.accountName || '').trim() === holder).length > 1;
  if (duplicateHolder && bank && !holder.includes(bank)) {
    return `${holder} (${bank})`;
  }
  return holder;
}

const SlipSectionRule = () => <div className="border-t border-dashed border-black my-2.5" />;

export interface ShiftSummaryData {
  /** Database UUID of the shift when known */
  id?: string;
  /** UUID or shift number; prefer shiftCode/code for display */
  shiftId: string;
  /** readable shift number, e.g. SH2611-0003 (older SHF-261100003) */
  shiftCode?: string;
  code?: string;
  shiftNumber?: string;
  /** OPEN / CLOSED - an open shift is printed as "ยังไม่ปิดกะ" */
  status?: string;
  terminalId?: string | null;
  note?: string;
  userId?: string;
  userName: string;
  openedAt: string;
  closedAt: string;
  openingCash: number;
  cashSales: number;
  qrSales: number;
  cardSales: number;
  transferSales: number;
  creditSales?: number;
  totalSales: number;
  debtCollectionCount?: number;
  debtCollectionTotal?: number;
  debtCollectionCash?: number;
  debtCollectionQrTransfer?: number;
  transferAccounts?: ShiftTransferAccount[];
  transferSalesTotal?: number;
  transferGrandTotal?: number;
  cashIn: number;
  cashOut: number;
  cashRefunds?: number;
  claimRefundCount?: number;
  cashMovements?: ShiftCashMovementItem[];
  orderCount: number;
  voidCount: number;
  expectedCash: number;
  actualCash: number;
  billDiscountsTotal?: number;
  pointsDiscountsTotal?: number;
  bankAccountBreakdown?: BankAccountBreakdownItem[];
  /** shift still open: no closing time / counted cash yet */
  isOpen?: boolean;
  /** cashIn excludes cash debt collections, which then get their own line */
  cashInExcludesDebt?: boolean;
  returnsTotal?: number;
  returnCount?: number;
  netSales?: number;
  returnRefundAmount?: number;
  returnRefundCount?: number;
  voidRefundAmount?: number;
  voidRefundCount?: number;
  claimRefundAmount?: number;
}

interface ShiftSummaryPdfModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: ShiftSummaryData | null;
}

export function ShiftSummaryPdfModal({ open, onOpenChange, data }: ShiftSummaryPdfModalProps) {
  const summaryRef = useRef<HTMLDivElement>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [storeSettings] = useState(() => loadStoreSettings());
  const shiftLabel = data ? data.shiftCode || data.code || data.shiftNumber || data.shiftId : '';
  const isOpenShift = !!data?.isOpen || String(data?.status || '').toUpperCase() === 'OPEN';

  if (!data) return null;

  const diff = data.actualCash - data.expectedCash;
  const transferSalesTotal = data.transferSalesTotal ?? (data.qrSales || 0) + (data.transferSales || 0);
  const debtTransferTotal = data.debtCollectionQrTransfer || 0;
  const transferGrandTotal = data.transferGrandTotal ?? transferSalesTotal + debtTransferTotal;
  const hasServerTransferAccounts = Array.isArray(data.transferAccounts) && data.transferAccounts.length > 0;
  const showTransferSection =
    hasServerTransferAccounts || transferGrandTotal > 0 || (data.bankAccountBreakdown?.length || 0) > 0;
  const totalCashRefunds =
    data.returnRefundAmount !== undefined
      ? (data.returnRefundAmount || 0) + (data.voidRefundAmount || 0) + (data.claimRefundAmount || 0)
      : data.cashRefunds || 0;

  const generatePdfBlob = async () => {
    if (!summaryRef.current) return null;
    try {
      const canvas = await html2canvas(summaryRef.current, {
        scale: 3,
        useCORS: true,
        backgroundColor: '#ffffff',
      });
      const imgData = canvas.toDataURL('image/png');

      const imgWidth = 80;
      const pageHeight = (canvas.height * imgWidth) / canvas.width;

      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: [imgWidth, pageHeight],
      });

      pdf.addImage(imgData, 'PNG', 0, 0, imgWidth, pageHeight);
      return pdf;
    } catch (err) {
      console.error('Failed to generate PDF shift summary:', err);
      toast.error('ไม่สามารถสร้างไฟล์ PDF สรุปกะได้');
      return null;
    }
  };

  const handleDownloadPdf = async () => {
    if (!summaryRef.current) return;
    setIsGenerating(true);
    toast.loading('กำลังสร้างไฟล์ PDF...', { id: 'shift-pdf' });
    try {
      const success = await exportElementToPdf(summaryRef.current, `Shift-Summary-${shiftLabel}.pdf`, '80mm');
      if (success) {
        toast.success(`ดาวน์โหลดไฟล์ PDF ใบสรุปกะ #${shiftLabel} เรียบร้อยแล้ว!`, { id: 'shift-pdf' });
      } else {
        toast.error('ไม่สามารถสร้างไฟล์ PDF ได้', { id: 'shift-pdf' });
      }
    } catch {
      toast.error('เกิดข้อผิดพลาดในการสร้าง PDF', { id: 'shift-pdf' });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleOpenPdfTab = async () => {
    setIsGenerating(true);
    const pdf = await generatePdfBlob();
    if (pdf) {
      const blobUrl = pdf.output('bloburl');
      window.open(blobUrl, '_blank');
    }
    setIsGenerating(false);
  };

  const handlePrint = () => {
    if (!summaryRef.current) return;
    printDocumentIframe(summaryRef.current, `พิมพ์ใบสรุปปิดกะ - Shift ${shiftLabel}`, '80mm');
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] sm:max-w-2xl max-h-[94vh] flex flex-col bg-slate-100 border-slate-200 text-slate-900 rounded-3xl p-5 sm:p-6 shadow-2xl overflow-hidden">
        <DialogHeader className="pb-2.5 pr-12 border-b border-slate-200 shrink-0">
          <DialogTitle className="text-lg sm:text-xl font-bold flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-slate-800">
              <FileText className="w-5 h-5 text-sky-600 shrink-0" />
              <span>ใบสรุปปิดกะ (Shift Summary PDF)</span>
            </div>
            <span className="text-xs font-mono text-slate-600 font-bold bg-slate-200 px-2.5 py-1 rounded-md shrink-0">
              #{shiftLabel}
            </span>
          </DialogTitle>
        </DialogHeader>

        {/* Action Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-white p-2.5 rounded-2xl border border-slate-200 shadow-sm shrink-0 my-1">
          <div className="text-xs text-slate-600 font-medium flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
            <span className="hidden sm:inline">สลิปสรุปปิดกะ 80mm Thermal Slip</span>
            <span className="sm:hidden">สลิป 80mm</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleOpenPdfTab}
              disabled={isGenerating}
              className="border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-bold gap-1 rounded-xl h-10 px-2.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">เปิด PDF แท็บใหม่</span>
              <span className="sm:hidden">เปิด PDF</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleDownloadPdf}
              disabled={isGenerating}
              className="border-sky-300 bg-sky-50 text-sky-700 hover:bg-sky-100 text-xs font-bold gap-1 rounded-xl h-10 px-2.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>ดาวน์โหลด</span>
            </Button>
            <Button
              size="sm"
              onClick={handlePrint}
              className="bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold gap-1 rounded-xl h-10 px-3 shadow-md"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>พิมพ์สลิป</span>
            </Button>
          </div>
        </div>

        {/* Slip preview: 288 px = 72 mm printable width, larger font & clean breathing room */}
        <div className="flex-1 overflow-y-auto overflow-x-auto p-3 sm:p-4 flex justify-center bg-slate-300/60 rounded-2xl border border-slate-300/80 min-h-[420px] max-h-[72vh]">
          <div className="bg-white shadow-md ring-1 ring-slate-300 self-start">
            <SlipPaper ref={summaryRef} className="!text-[13px] !leading-relaxed !p-2">
              <SlipShopHeader
                settings={storeSettings}
                showTaxId={false}
                title={isOpenShift ? 'สรุปยอดระหว่างกะ' : 'ใบสรุปปิดกะ'}
              />

              <SlipSectionRule />
              <div className="space-y-1">
                <SlipRow label="กะ" value={<span className="font-bold">{shiftLabel}</span>} />
                <SlipRow label="พนักงาน" value={data.userName} />
                <SlipRow label="เปิดกะ" value={formatDocDate(data.openedAt, { time: true })} />
                <SlipRow label="ปิดกะ" value={isOpenShift ? 'ยังไม่ปิดกะ' : formatDocDate(data.closedAt, { time: true })} />
                <SlipRow
                  label="จำนวนบิล"
                  value={`${data.orderCount} บิล${data.voidCount > 0 ? ` (ยกเลิก ${data.voidCount})` : ''}`}
                />
              </div>

              {/* 1. ยอดขายในกะ (concise, no duplicated per-bank lines here) */}
              <SlipSectionRule />
              <div className="text-[14px] font-bold mb-1">สรุปยอดขายในกะ</div>
              <div className="space-y-1">
                <SlipRow label="ขายเงินสด" value={slipMoney(data.cashSales)} />
                <SlipRow label="ขายโอน / QR" value={slipMoney(transferSalesTotal)} />
                {data.cardSales > 0 && <SlipRow label="บัตรเครดิต" value={slipMoney(data.cardSales)} />}
                {(data.creditSales || 0) > 0 && <SlipRow label="เงินเชื่อ (ลูกหนี้)" value={slipMoney(data.creditSales || 0)} />}
                <SlipRow
                  className="text-[15px] font-bold pt-1 border-t border-dotted border-black mt-1"
                  label="รวมยอดขาย"
                  value={slipMoney(data.totalSales)}
                />
                {!!data.returnsTotal && (
                  <>
                    <SlipRow label={`หักคืนสินค้า (${data.returnCount || 0})`} value={`-${slipMoney(data.returnsTotal)}`} />
                    <SlipRow
                      className="text-[15px] font-bold"
                      label="ยอดขายสุทธิ"
                      value={slipMoney(data.netSales ?? data.totalSales - data.returnsTotal)}
                    />
                  </>
                )}
              </div>

              {/* 2. เงินโอนเข้าบัญชีรวม (ONE unified place combining POS sales + shift debt collections by accountName) */}
              {showTransferSection && (
                <>
                  <SlipSectionRule />
                  <div className="text-[14px] font-bold mb-1">เงินโอนเข้าบัญชีรวม</div>
                  <div className="space-y-1">
                    {debtTransferTotal > 0 && (
                      <div className="text-[12px] space-y-0.5 pb-0.5">
                        <SlipRow label="จากขายหน้าร้าน" value={slipMoney(transferSalesTotal)} />
                        <SlipRow label="จากรับชำระลูกหนี้" value={slipMoney(debtTransferTotal)} />
                      </div>
                    )}
                    {hasServerTransferAccounts ? (
                      data.transferAccounts!.map((a, idx) => (
                        <SlipRow
                          key={`sum-${a.bankAccountId || idx}`}
                          className="font-bold"
                          label={`• ${formatSlipTransferAccountName(a, data.transferAccounts)}`}
                          value={slipMoney(a.total)}
                        />
                      ))
                    ) : (
                      data.bankAccountBreakdown?.map((item, idx) => (
                        <SlipRow
                          key={`legacy-${idx}`}
                          className="font-bold"
                          label={`• ${item.accountLabel.replace(/\s*\([0-9 -]{6,}\)\s*$/, '')}`}
                          value={slipMoney(item.amount)}
                        />
                      ))
                    )}
                    <SlipRow
                      className="text-[15px] font-bold pt-1 border-t border-dotted border-black mt-1"
                      label="รวมเงินโอนทั้งหมด"
                      value={slipMoney(transferGrandTotal)}
                    />
                  </div>
                </>
              )}

              {/* 3. เงินสดในลิ้นชัก */}
              <SlipSectionRule />
              <div className="text-[14px] font-bold mb-1">เงินสดในลิ้นชัก</div>
              <div className="space-y-1">
                <SlipRow label="เงินเปิดกะ" value={slipMoney(data.openingCash)} />
                <SlipRow label="+ ขายเงินสด" value={slipMoney(data.cashSales)} />
                {!!data.debtCollectionCash && data.cashInExcludesDebt && (
                  <SlipRow label="+ รับชำระหนี้เงินสด" value={slipMoney(data.debtCollectionCash)} />
                )}
                {data.cashIn > 0 && <SlipRow label="+ เงินเข้าลิ้นชัก" value={slipMoney(data.cashIn)} />}
                {data.cashOut > 0 && <SlipRow label="- เงินออกลิ้นชัก" value={slipMoney(data.cashOut)} />}
                {totalCashRefunds > 0 && <SlipRow label="- คืนเงินสด" value={slipMoney(totalCashRefunds)} />}

                <div className="pt-1 border-t border-dotted border-black mt-1 space-y-1">
                  <SlipRow className="text-[14px] font-bold" label="เงินสดที่ควรมี" value={slipMoney(data.expectedCash)} />
                  <SlipRow
                    className="text-[14px] font-bold"
                    label="เงินปิดกะ (นับจริง)"
                    value={isOpenShift ? 'ยังไม่ปิดกะ' : slipMoney(data.actualCash)}
                  />
                  <SlipRow
                    className="text-[15px] font-bold"
                    label={isOpenShift ? 'ผลต่าง' : Math.abs(diff) < 0.005 ? 'ผลต่าง (ครบพอดี)' : diff > 0 ? 'เงินเกิน' : 'เงินขาด'}
                    value={isOpenShift ? '-' : `${diff > 0.005 ? '+' : diff < -0.005 ? '-' : ''}${slipMoney(Math.abs(diff))}`}
                  />
                </div>
              </div>

              <SlipSectionRule />
              <div className="text-[12px] pt-5 grid grid-cols-2 gap-4 text-center">
                <div>
                  <div className="border-b border-dotted border-black h-6 mb-1" />
                  พนักงาน
                </div>
                <div>
                  <div className="border-b border-dotted border-black h-6 mb-1" />
                  ผู้ตรวจนับ
                </div>
              </div>
              <div className="text-center text-[11px] pt-2">พิมพ์ {formatDocDate(new Date(), { time: true })}</div>
            </SlipPaper>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
