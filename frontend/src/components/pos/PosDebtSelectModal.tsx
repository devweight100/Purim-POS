'use client';

import { useState, useEffect } from 'react';
import { useHasChanged } from '@/lib/pos/use-has-changed';
import { DebtRecord, DebtPaymentInstallment, Customer } from '@/lib/types';
import { fetchDebtPage } from '@/lib/debt-service';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { formatCurrency, formatListDate } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Search, CreditCard, User, Building2, CheckCircle2, FileText } from 'lucide-react';
import { PayDebtModal } from '@/components/debts/PayDebtModal';
import { DebtReceiptPdfModal } from '@/components/debts/DebtReceiptPdfModal';
import { BillingNoteA4Modal } from '@/components/debts/BillingNoteA4Modal';
import { ReceiptA4PdfModal, type ReceiptA4Data } from '@/components/pos/ReceiptA4PdfModal';
import { buildOrderA4ById } from '@/lib/debt-a4-helpers';
import { toast } from 'sonner';

interface PosDebtSelectModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetCustomer?: Customer | null;
  cashierName?: string;
}

const DEBT_PICKER_LIMIT = 100;

export function PosDebtSelectModal({
  open,
  onOpenChange,
  targetCustomer,
  cashierName = 'พนักงานขาย',
}: PosDebtSelectModalProps) {
  const [debts, setDebts] = useState<DebtRecord[]>([]);
  const [search, setSearch] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);

  // Pay Modal
  const [payModalOpen, setPayModalOpen] = useState<boolean>(false);
  const [selectedDebtForPay, setSelectedDebtForPay] = useState<DebtRecord | null>(null);

  // Receipt Modal
  const [receiptModalOpen, setReceiptModalOpen] = useState<boolean>(false);
  const [receiptDebtRecord, setReceiptDebtRecord] = useState<DebtRecord | null>(null);
  const [receiptInstallment, setReceiptInstallment] = useState<DebtPaymentInstallment | null>(null);

  // Billing Note Modals (Multi-bill A4 & Single-bill Itemized A4)
  const [multiBillingOpen, setMultiBillingOpen] = useState<boolean>(false);
  const [multiBillingCustomerId, setMultiBillingCustomerId] = useState<string | null>(null);
  const [itemizedBillingData, setItemizedBillingData] = useState<ReceiptA4Data | null>(null);
  const [itemizedBillingOpen, setItemizedBillingOpen] = useState<boolean>(false);

  /** bills that still owe something, newest first */
  const [owingTotal, setOwingTotal] = useState(0);
  const debouncedSearch = useDebouncedValue(search.trim(), 300);

  // The server filters (customer / search) and returns the first DEBT_PICKER_LIMIT bills that still owe
  // something (the picker used to download every debt and filter here).
  const reloadDebts = async () => {
    setLoading(true);
    try {
      const res = await fetchDebtPage({
        page: 1,
        limit: DEBT_PICKER_LIMIT,
        statusGroup: 'owing',
        stats: false,
        ...(targetCustomer ? { customerId: targetCustomer.id } : { search: debouncedSearch }),
      });
      setDebts(res.rows);
      setOwingTotal(res.total);
    } catch {
      setDebts([]);
      setOwingTotal(0);
      toast.error('ไม่สามารถโหลดข้อมูลบิลลูกหนี้จากเซิร์ฟเวอร์ได้ กรุณาลองใหม่');
    } finally {
      setLoading(false);
    }
  };

  // Opening (or another target customer) searches for that customer; closing clears the search
  const openChanged = useHasChanged(open);
  const targetChanged = useHasChanged(targetCustomer);
  if (openChanged || targetChanged) {
    setSearch(open && targetCustomer ? targetCustomer.name || targetCustomer.phone || '' : '');
    if (open) setLoading(true);
  }

  // load the debts from the server when opening, and again when the search changes
  useEffect(() => {
    if (!open) return;
    const load = async () => {
      await reloadDebts();
    };
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, targetCustomer, debouncedSearch]);

  const unpaidDebts = debts;

  const handleStartPay = (debt: DebtRecord) => {
    setSelectedDebtForPay(debt);
    setPayModalOpen(true);
  };

  const handleOpenMultiBilling = (customerId?: string | null) => {
    setMultiBillingCustomerId(customerId ?? targetCustomer?.id ?? null);
    setMultiBillingOpen(true);
  };

  const handleOpenItemizedBilling = async (debt: DebtRecord) => {
    try {
      const data = await buildOrderA4ById(debt.orderId, { asBillingNote: true, debtRecord: debt });
      setItemizedBillingData(data);
      setItemizedBillingOpen(true);
    } catch {
      toast.error('ไม่สามารถเปิดเอกสารใบวางบิลรายบิลได้');
    }
  };

  const handlePaymentSuccess = async (updatedDebt: DebtRecord, newInstallment: DebtPaymentInstallment) => {
    void reloadDebts();
    setReceiptDebtRecord(updatedDebt);
    setReceiptInstallment(newInstallment);
    setReceiptModalOpen(true);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="w-[95vw] sm:max-w-3xl bg-white border-slate-200 text-slate-900 rounded-3xl p-5 sm:p-6 shadow-2xl overflow-hidden">
          <DialogHeader className="pb-3 pr-10 border-b border-slate-100">
            <DialogTitle className="text-lg sm:text-xl font-bold flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-slate-800">
                <CreditCard className="w-5 h-5 text-teal-600" />
                <span>รับชำระหนี้ / บิลเงินเชื่อหน้าร้าน (POS)</span>
              </div>
              <div className="flex items-center gap-2">
                {targetCustomer && (
                  <span className="text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-lg">
                    {targetCustomer.name}
                  </span>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="pos-open-billing-note-btn"
                  onClick={() => handleOpenMultiBilling(targetCustomer?.id || null)}
                  className="border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 font-bold text-xs rounded-xl gap-1.5"
                >
                  <FileText className="w-3.5 h-3.5 text-amber-700" />
                  <span>ออกใบวางบิลรวม (A4)</span>
                </Button>
              </div>
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3 py-2">
            {/* Search Input */}
            {!targetCustomer && (
              <div className="relative">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <Input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="ค้นหาตามชื่อลูกค้า, บริษัท, เบอร์โทร, เลขที่บิล..."
                  className="pl-9 h-10 bg-slate-50 border-slate-300 rounded-xl text-xs sm:text-sm font-medium shadow-inner"
                />
              </div>
            )}

            {!loading && owingTotal > unpaidDebts.length && (
              <p className="text-xs text-slate-500" data-testid="debt-picker-more">
                แสดง {unpaidDebts.length} บิลล่าสุด จากบิลค้างชำระ {owingTotal.toLocaleString()} บิล — พิมพ์ค้นหาเพื่อหาบิลอื่น
              </p>
            )}

            {/* List of Unpaid Bills */}
            <div className="max-h-[55vh] overflow-y-auto space-y-2 pr-1">
              {loading ? (
                <div className="text-center py-10 text-xs text-slate-400">
                  กำลังโหลดข้อมูลบิลค้างชำระ...
                </div>
              ) : unpaidDebts.length === 0 ? (
                <div className="text-center py-12 bg-slate-50 rounded-2xl border border-dashed border-slate-200 space-y-1">
                  <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                  <p className="font-bold text-sm text-slate-700">ไม่มียอดค้างชำระ</p>
                  <p className="text-xs text-slate-400">
                    {targetCustomer ? 'ลูกค้ารายนี้ไม่มีบิลค้างชำระในระบบ' : 'ไม่พบบิลค้างชำระตามคำค้นหา'}
                  </p>
                </div>
              ) : (
                unpaidDebts.map((debt) => (
                  <div
                    key={debt.orderId}
                    data-testid="pos-debt-row"
                    className="p-3.5 bg-white rounded-2xl border border-slate-200 hover:border-indigo-300 hover:shadow-sm transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-xs text-slate-900 bg-slate-100 px-2 py-0.5 rounded">
                          {debt.orderNumber}
                        </span>
                        <span className="text-xs text-slate-400 font-mono">
                          {formatListDate(debt.orderDate)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                        {debt.customerType === 'COMPANY' ? <Building2 className="w-3.5 h-3.5 text-indigo-600 shrink-0" /> : <User className="w-3.5 h-3.5 text-sky-600 shrink-0" />}
                        <span className="truncate">{debt.customerName}</span>
                        {debt.customerPhone && <span className="text-xs text-slate-400 font-normal">({debt.customerPhone})</span>}
                      </div>

                      {/* Progress Power Bar */}
                      <div className="space-y-0.5 pt-1 max-w-[280px]">
                        <div className="flex justify-between text-xs font-bold text-slate-500">
                          <span>ชำระแล้ว: {formatCurrency(debt.paidAmount)} / {formatCurrency(debt.totalAmount)}</span>
                          <span className="text-indigo-700">{debt.progressPercent}%</span>
                        </div>
                        <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden border border-slate-200">
                          <div
                            className="bg-indigo-600 h-full rounded-full transition-all duration-300"
                            style={{ width: `${debt.progressPercent}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100 shrink-0">
                      <div className="text-right mr-1">
                        <span className="text-xs text-slate-500 block">ยอดคงค้าง</span>
                        <span className="text-base font-black text-rose-600 font-mono">
                          {formatCurrency(debt.remainingDebt)}
                        </span>
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="pos-debt-itemized-billing-btn"
                        onClick={() => void handleOpenItemizedBilling(debt)}
                        title="พิมพ์ใบวางบิล / ใบแจ้งหนี้รายบิล (แสดงรายการสินค้า A4)"
                        className="border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 font-bold text-xs h-9 px-2.5 rounded-xl gap-1"
                      >
                        <FileText className="w-3.5 h-3.5 text-amber-700" />
                        <span>วางบิล A4</span>
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        onClick={() => handleStartPay(debt)}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs h-9 px-3.5 rounded-xl shadow-xs gap-1"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        <span>รับชำระ</span>
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 flex justify-end">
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

      {/* Pay Debt Modal */}
      <PayDebtModal
        open={payModalOpen}
        onOpenChange={setPayModalOpen}
        debtRecord={selectedDebtForPay}
        cashierName={cashierName}
        onPaymentSuccess={handlePaymentSuccess}
      />

      {/* Debt Payment Settlement Receipt Modal (80mm + A4) */}
      <DebtReceiptPdfModal
        open={receiptModalOpen}
        onOpenChange={setReceiptModalOpen}
        debtRecord={receiptDebtRecord}
        installment={receiptInstallment}
      />

      {/* Multi-bill Customer A4 Billing Note Modal */}
      <BillingNoteA4Modal
        open={multiBillingOpen}
        onOpenChange={setMultiBillingOpen}
        initialCustomerId={multiBillingCustomerId}
        billedByName={cashierName}
      />

      {/* Single-bill Itemized A4 Billing Note Modal */}
      <ReceiptA4PdfModal
        open={itemizedBillingOpen}
        onOpenChange={setItemizedBillingOpen}
        data={itemizedBillingData}
      />
    </>
  );
}
