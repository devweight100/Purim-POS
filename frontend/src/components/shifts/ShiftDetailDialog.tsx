'use client';

import { ArrowDownLeft, ArrowUpRight, Banknote, Clock, CreditCard, Printer, Receipt, Wallet } from 'lucide-react';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { StatusChip } from '@/components/ui/status-chip';
import { formatCurrency, formatDocDate } from '@/lib/utils';
import { formatSlipTransferAccountName, type ShiftSummaryData } from '@/components/pos/ShiftSummaryPdfModal';
import type { ShiftCashMovementItem } from '@/lib/types';

function movementTypeLabel(m: ShiftCashMovementItem): { label: string; tone: 'success' | 'danger' | 'info' | 'warning' } {
  const isOut = String(m.type).toUpperCase() === 'OUT';
  const cat = String(m.category || '').toUpperCase();
  if (cat === 'DEBT_PAYMENT') return { label: 'รับชำระลูกหนี้ (สด)', tone: 'info' };
  if (cat === 'REFUND') return { label: 'คืนเงินสดลูกค้า', tone: 'warning' };
  return isOut ? { label: 'นำเงินออกลิ้นชัก', tone: 'danger' } : { label: 'นำเงินเข้าลิ้นชัก', tone: 'success' };
}

export function ShiftDetailDialog({
  open,
  onOpenChange,
  shift,
  onPrintSlip,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shift: ShiftSummaryData | null;
  onPrintSlip: (shift: ShiftSummaryData) => void;
}) {
  if (!shift) return null;

  const isOpen = !!shift.isOpen || String(shift.status || '').toUpperCase() === 'OPEN';
  const diff = shift.actualCash - shift.expectedCash;
  const transferSalesTotal = shift.transferSalesTotal ?? (shift.qrSales || 0) + (shift.transferSales || 0);
  const debtTransferTotal = shift.debtCollectionQrTransfer || 0;
  const transferGrandTotal = shift.transferGrandTotal ?? transferSalesTotal + debtTransferTotal;
  const movements = Array.isArray(shift.cashMovements) ? shift.cashMovements : [];
  const totalRefunds =
    shift.returnRefundAmount !== undefined
      ? (shift.returnRefundAmount || 0) + (shift.voidRefundAmount || 0) + (shift.claimRefundAmount || 0)
      : shift.cashRefunds || 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="shift-detail-dialog"
        className="w-[95vw] sm:max-w-3xl max-h-[92dvh] flex flex-col bg-white text-slate-900 p-0 gap-0 overflow-hidden"
      >
        <DialogHeader className="px-6 py-4 border-b border-slate-200 shrink-0 pr-12">
          <DialogTitle className="flex flex-wrap items-center justify-between gap-2 text-lg font-bold">
            <div className="flex items-center gap-2.5">
              <Wallet className="w-5 h-5 text-primary shrink-0" />
              <span>รายละเอียดกะการขาย #{shift.shiftId}</span>
            </div>
            {isOpen ? (
              <StatusChip tone="info">กำลังเปิดอยู่</StatusChip>
            ) : Math.abs(diff) < 0.005 ? (
              <StatusChip tone="success">ปิดแล้ว · เงินตรงพอดี</StatusChip>
            ) : diff < 0 ? (
              <StatusChip tone="danger">ปิดแล้ว · เงินขาด {formatCurrency(Math.abs(diff))}</StatusChip>
            ) : (
              <StatusChip tone="warning">ปิดแล้ว · เงินเกิน +{formatCurrency(diff)}</StatusChip>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* Meta summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">
            <div>
              <div className="text-xs text-slate-500">พนักงานประจำกะ</div>
              <div className="font-semibold text-slate-900 mt-0.5">{shift.userName}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">เวลาเปิดกะ</div>
              <div className="font-medium tabular-nums text-slate-900 mt-0.5">{formatDocDate(shift.openedAt, { time: true })}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">เวลาปิดกะ</div>
              <div className="font-medium tabular-nums text-slate-900 mt-0.5">
                {isOpen ? <span className="text-emerald-700 font-semibold">กำลังเปิดขายอยู่</span> : formatDocDate(shift.closedAt, { time: true })}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">จำนวนบิลในกะ</div>
              <div className="font-semibold tabular-nums text-slate-900 mt-0.5">
                {shift.orderCount} บิล {shift.voidCount > 0 ? `(ยกเลิก ${shift.voidCount})` : ''}
              </div>
            </div>
          </div>

          {/* Two-column: Cash Drawer Reconciliation + Payment Channels */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Cash Drawer */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2.5">
              <div className="flex items-center gap-2 font-bold text-slate-900 text-sm border-b border-slate-100 pb-2">
                <Banknote className="w-4 h-4 text-emerald-600" />
                <span>เงินเปิดกะ – ปิดกะ & ลิ้นชักเงินสด</span>
              </div>
              <div className="space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-600">เงินเปิดกะ (เงินทอนตั้งต้น)</span>
                  <span className="font-semibold tabular-nums">{formatCurrency(shift.openingCash)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">+ ขายรับเงินสด</span>
                  <span className="font-medium tabular-nums text-emerald-700">+{formatCurrency(shift.cashSales)}</span>
                </div>
                {(shift.debtCollectionCash || 0) > 0 && shift.cashInExcludesDebt && (
                  <div className="flex justify-between">
                    <span className="text-slate-600">+ รับชำระลูกหนี้ (เงินสด)</span>
                    <span className="font-medium tabular-nums text-emerald-700">+{formatCurrency(shift.debtCollectionCash || 0)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-600">+ รวมนำเงินเข้าลิ้นชัก</span>
                  <span className="font-medium tabular-nums text-emerald-700">+{formatCurrency(shift.cashIn)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">- รวมนำเงินออกลิ้นชัก</span>
                  <span className="font-medium tabular-nums text-rose-600">-{formatCurrency(shift.cashOut)}</span>
                </div>
                {totalRefunds > 0 && (
                  <div className="flex justify-between">
                    <span className="text-slate-600">- คืนเงินสดลูกค้า</span>
                    <span className="font-medium tabular-nums text-rose-600">-{formatCurrency(totalRefunds)}</span>
                  </div>
                )}
                <div className="border-t border-slate-200 pt-2 mt-2 space-y-1.5">
                  <div className="flex justify-between font-semibold text-slate-900">
                    <span>เงินสดที่ควรมีในลิ้นชัก</span>
                    <span className="tabular-nums">{formatCurrency(shift.expectedCash)}</span>
                  </div>
                  <div className="flex justify-between font-semibold text-slate-900">
                    <span>เงินปิดกะ (นับได้จริง)</span>
                    <span className="tabular-nums">
                      {isOpen ? <span className="text-slate-400 font-normal">ยังไม่ปิดกะ</span> : formatCurrency(shift.actualCash)}
                    </span>
                  </div>
                  {!isOpen && (
                    <div className="flex justify-between font-bold pt-0.5">
                      <span>ผลต่างเงินสด</span>
                      <span
                        className={`tabular-nums ${
                          Math.abs(diff) < 0.005 ? 'text-emerald-600' : diff < 0 ? 'text-rose-600' : 'text-amber-600'
                        }`}
                      >
                        {Math.abs(diff) < 0.005 ? 'ตรงพอดี (฿0.00)' : diff > 0 ? `+${formatCurrency(diff)}` : formatCurrency(diff)}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Sales & Payment Channels */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2.5">
              <div className="flex items-center gap-2 font-bold text-slate-900 text-sm border-b border-slate-100 pb-2">
                <CreditCard className="w-4 h-4 text-sky-600" />
                <span>ยอดขายแยกตามช่องทางชำระเงิน</span>
              </div>
              <div className="space-y-1.5 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-600">เงินสด</span>
                  <span className="font-medium tabular-nums">{formatCurrency(shift.cashSales)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">สแกน QR พร้อมเพย์</span>
                  <span className="font-medium tabular-nums">{formatCurrency(shift.qrSales)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">โอนเงินธนาคาร</span>
                  <span className="font-medium tabular-nums">{formatCurrency(shift.transferSales)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">บัตรเครดิต</span>
                  <span className="font-medium tabular-nums">{formatCurrency(shift.cardSales)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">ขายเชื่อ (ลงบัญชีลูกหนี้)</span>
                  <span className="font-medium tabular-nums">{formatCurrency(shift.creditSales || 0)}</span>
                </div>
                {!!shift.returnsTotal && (
                  <div className="flex justify-between text-rose-600">
                    <span>หักรับคืนสินค้า ({shift.returnCount || 0} ครั้ง)</span>
                    <span className="font-medium tabular-nums">-{formatCurrency(shift.returnsTotal)}</span>
                  </div>
                )}
                <div className="border-t border-slate-200 pt-2 flex justify-between font-bold text-slate-900">
                  <span>{shift.returnsTotal ? 'ยอดขายสุทธิ' : 'รวมยอดขายในกะ'}</span>
                  <span className="tabular-nums text-emerald-700">
                    {formatCurrency(shift.returnsTotal ? (shift.netSales ?? shift.totalSales - shift.returnsTotal) : shift.totalSales)}
                  </span>
                </div>

                {/* Combined Transfer Breakdown by Account Name */}
                {(transferGrandTotal > 0 || (shift.transferAccounts?.length || 0) > 0) && (
                  <div className="mt-2 rounded-xl bg-sky-50/70 border border-sky-100 p-3 space-y-1">
                    <div className="flex justify-between text-xs font-bold text-sky-900">
                      <span>เงินโอนเข้าบัญชีรวม (ขาย + รับหนี้เข้ากะ)</span>
                      <span className="tabular-nums">{formatCurrency(transferGrandTotal)}</span>
                    </div>
                    {shift.transferAccounts?.map((a, idx) => (
                      <div key={a.bankAccountId || idx} className="flex justify-between text-xs text-sky-800">
                        <span className="truncate pr-2">• {formatSlipTransferAccountName(a, shift.transferAccounts)}</span>
                        <span className="font-semibold tabular-nums shrink-0">{formatCurrency(a.total)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Cash In / Out Drawer Movements Table */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
                <Receipt className="w-4 h-4 text-indigo-600" />
                <span>รายการเงินเข้า – เงินออกลิ้นชัก ({movements.length} รายการ)</span>
              </div>
              <div className="text-xs text-slate-500 tabular-nums">
                เข้า +{formatCurrency(shift.cashIn + (shift.cashInExcludesDebt ? shift.debtCollectionCash || 0 : 0))} · ออก -{formatCurrency(shift.cashOut + totalRefunds)}
              </div>
            </div>

            {movements.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">
                ไม่มีรายการนำเงินเข้าหรือนำเงินออกลิ้นชักในกะนี้
              </div>
            ) : (
              <div className="tbl-wrap overflow-x-auto">
                <table className="tbl w-full text-sm" data-testid="shift-cash-movements-table">
                  <thead>
                    <tr>
                      <th className="text-left">เวลา</th>
                      <th className="text-left">ประเภท</th>
                      <th className="text-left">สาเหตุ / รายละเอียด</th>
                      <th className="text-right">จำนวนเงิน</th>
                    </tr>
                  </thead>
                  <tbody>
                    {movements.map((m) => {
                      const info = movementTypeLabel(m);
                      const isOut = String(m.type).toUpperCase() === 'OUT';
                      return (
                        <tr key={m.id}>
                          <td className="whitespace-nowrap tabular-nums text-muted-foreground">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5 text-slate-400" />
                              {formatDocDate(m.createdAt, { time: true })}
                            </span>
                          </td>
                          <td className="whitespace-nowrap">
                            <StatusChip tone={info.tone}>
                              {isOut ? <ArrowUpRight className="w-3 h-3 mr-0.5" /> : <ArrowDownLeft className="w-3 h-3 mr-0.5" />}
                              {info.label}
                            </StatusChip>
                          </td>
                          <td className="text-fg">{m.reason || '-'}</td>
                          <td className={`text-right tabular-nums font-semibold whitespace-nowrap ${isOut ? 'text-rose-600' : 'text-emerald-700'}`}>
                            {isOut ? `-${formatCurrency(m.amount)}` : `+${formatCurrency(m.amount)}`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="mx-0 mb-0 px-6 py-4 border-t border-slate-200 bg-slate-50 flex-row items-center justify-end gap-btn shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            ปิดหน้าต่าง
          </Button>
          <Button
            onClick={() => {
              onOpenChange(false);
              onPrintSlip(shift);
            }}
            className="bg-sky-600 hover:bg-sky-700 text-white gap-1.5"
          >
            <Printer className="w-4 h-4" />
            <span>พิมพ์ใบสรุปกะ</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
