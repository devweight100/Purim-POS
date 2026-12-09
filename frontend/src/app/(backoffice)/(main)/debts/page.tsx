'use client';

import { ROW_NAV_CLASS, useRowNav } from "@/lib/use-row-nav";
import { useState, useEffect, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { DebtRecord, DebtPaymentInstallment } from '@/lib/types';
import { fetchDebtPage, cancelDebtPayment, type DebtPageStats } from '@/lib/debt-service';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { formatCurrency, formatListDate } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusChip } from '@/components/ui/status-chip';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Receipt, Search, RefreshCw, CreditCard, CheckCircle2, Clock, AlertCircle, User, History, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Layers, X, AlertTriangle, FileText } from 'lucide-react';
import { PayDebtModal } from '@/components/debts/PayDebtModal';
import { DebtReceiptPdfModal } from '@/components/debts/DebtReceiptPdfModal';
import { DebtHistoryModal } from '@/components/debts/DebtHistoryModal';
import { BillingNoteA4Modal } from '@/components/debts/BillingNoteA4Modal';
import { ReceiptA4PdfModal, type ReceiptA4Data } from '@/components/pos/ReceiptA4PdfModal';
import { buildDebtFullPaidA4, buildDebtInstallmentA4, buildOrderA4ById } from '@/lib/debt-a4-helpers';
import { useAuthStore } from '@/lib/store/auth-store';
import { toast } from 'sonner';
import { LoadErrorState, errorMessage } from '@/components/common/LoadErrorState';
import { askReason } from '@/lib/ask-dialog';
import { PageTitleIcon } from '@/components/layout/NavIcon';

function DebtsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const customerIdParam = searchParams.get('customerId');
  const customerNameParam = searchParams.get('customerName');

  const { user } = useAuthStore();
  const [debts, setDebts] = useState<DebtRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  // "now" for overdue checks: the time the debts were (re)loaded
  const [now, setNow] = useState(() => Date.now());
  const [search, setSearch] = useState<string>('');
  // ?status=unpaid|overdue|paid (dashboard credit card)
  const statusParam = searchParams.get('status');
  const statusFromParam = (v: string | null) => (v === 'unpaid' || v === 'overdue' || v === 'paid' ? v : 'all');
  const [statusTab, setStatusTab] = useState<'all' | 'unpaid' | 'overdue' | 'paid'>(() => statusFromParam(statusParam));
  const [seenStatusParam, setSeenStatusParam] = useState(statusParam);
  if (seenStatusParam !== statusParam) {
    setSeenStatusParam(statusParam);
    if (statusParam) setStatusTab(statusFromParam(statusParam));
  }
  const [typeFilter, setTypeFilter] = useState<'all' | 'INDIVIDUAL' | 'COMPANY'>('all');

  // Specific customer filter from URL params
  const [activeCustomerIdFilter, setActiveCustomerIdFilter] = useState<string | null>(customerIdParam);

  // follow a new ?customerId= (adjusted while rendering instead of an effect)
  const [seenCustomerIdParam, setSeenCustomerIdParam] = useState(customerIdParam);
  if (seenCustomerIdParam !== customerIdParam) {
    setSeenCustomerIdParam(customerIdParam);
    if (customerIdParam) {
      setActiveCustomerIdFilter(customerIdParam);
    }
  }

  // Pagination
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);

  // Modals state
  const [payModalOpen, setPayModalOpen] = useState<boolean>(false);
  const [selectedDebtForPay, setSelectedDebtForPay] = useState<DebtRecord | null>(null);

  const [historyModalOpen, setHistoryModalOpen] = useState<boolean>(false);
  const [selectedDebtForHistory, setSelectedDebtForHistory] = useState<DebtRecord | null>(null);

  const [receiptModalOpen, setReceiptModalOpen] = useState<boolean>(false);
  const [receiptDebtRecord, setReceiptDebtRecord] = useState<DebtRecord | null>(null);
  const [receiptInstallment, setReceiptInstallment] = useState<DebtPaymentInstallment | null>(null);

  const [multiBillingOpen, setMultiBillingOpen] = useState<boolean>(false);
  const [multiBillingCustomerId, setMultiBillingCustomerId] = useState<string | null>(null);
  const [multiBillingCustomerName, setMultiBillingCustomerName] = useState<string | null>(null);

  const [a4ReceiptData, setA4ReceiptData] = useState<ReceiptA4Data | null>(null);
  const [a4ReceiptOpen, setA4ReceiptOpen] = useState<boolean>(false);
  const [a4BusyId, setA4BusyId] = useState<string | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  // Server-side paging / filters / search (GET /debts?page&limit&statusGroup&customerType&customerId&search&stats=1)
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const [filteredCount, setFilteredCount] = useState(0);
  const [stats, setStats] = useState<DebtPageStats>({
    totalBills: 0, totalDebtValue: 0, totalCollected: 0, totalOutstanding: 0, paidCount: 0, unpaidCount: 0, overdueCount: 0,
  });

  /** Loads one page; state is only updated after the request. */
  const loadData = async () => {
    try {
      const res = await fetchDebtPage({
        page: currentPage, limit: pageSize, search: debouncedSearch, statusGroup: statusTab,
        customerId: activeCustomerIdFilter, customerType: typeFilter,
      });
      setDebts(res.rows);
      setFilteredCount(res.total);
      if (res.stats) setStats(res.stats);
      setLoadError(null);
    } catch (err) {
      console.warn('Failed to load debt records:', err);
      setDebts([]);
      setFilteredCount(0);
      setLoadError(errorMessage(err, 'ไม่สามารถโหลดข้อมูลบิลค้างชำระได้'));
    } finally {
      setNow(Date.now());
      setLoading(false);
    }
  };

  const reloadData = async () => {
    setLoading(true);
    await loadData();
  };

  // Reset pagination when search or filters change
  const currentPageResetKey = JSON.stringify([search, statusTab, typeFilter, activeCustomerIdFilter, pageSize]);
  const [currentPageResetKeySeen, setCurrentPageResetKeySeen] = useState(currentPageResetKey);
  if (currentPageResetKeySeen !== currentPageResetKey) {
    // a filter changed: back to page 1 (adjusted while rendering, no extra effect pass)
    setCurrentPageResetKeySeen(currentPageResetKey);
    setCurrentPage(1);
  }

  useEffect(() => {
    const run = async () => { await loadData(); };
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, pageSize, debouncedSearch, statusTab, typeFilter, activeCustomerIdFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredCount / pageSize));
  const paginatedDebts = debts;

  const handleOpenPay = (debt: DebtRecord) => {
    setSelectedDebtForPay(debt);
    setPayModalOpen(true);
  };

  const handleOpenHistory = (debt: DebtRecord) => {
    setSelectedDebtForHistory(debt);
    setHistoryModalOpen(true);
  };

  const handlePaymentSuccess = (updatedDebt: DebtRecord, newInstallment: DebtPaymentInstallment) => {
    reloadData();
    setReceiptDebtRecord(updatedDebt);
    setReceiptInstallment(newInstallment);
    setReceiptModalOpen(true);
  };

  const handleSelectHistoryInstallment = (inst: DebtPaymentInstallment) => {
    if (selectedDebtForHistory) {
      setReceiptDebtRecord(selectedDebtForHistory);
      setReceiptInstallment(inst);
      setReceiptModalOpen(true);
    }
  };

  const handleOpenMultiBilling = (customerId?: string | null, customerName?: string | null) => {
    setMultiBillingCustomerId(customerId ?? activeCustomerIdFilter ?? null);
    setMultiBillingCustomerName(customerName ?? activeFilteredCustomerName ?? null);
    setMultiBillingOpen(true);
  };

  const handleOpenItemizedBillingA4 = async (debt: DebtRecord) => {
    if (a4BusyId) return;
    setA4BusyId(debt.orderId);
    try {
      const a4 = await buildOrderA4ById(debt.orderId, { asBillingNote: true, debtRecord: debt });
      setA4ReceiptData(a4);
      setA4ReceiptOpen(true);
    } catch (err) {
      toast.error((err as Error | undefined)?.message || 'ไม่สามารถเปิดใบวางบิล A4 ได้');
    } finally {
      setA4BusyId(null);
    }
  };

  const handleOpenFullPaidA4 = async (debt: DebtRecord) => {
    if (a4BusyId) return;
    setA4BusyId(debt.orderId);
    try {
      const a4 = await buildDebtFullPaidA4(debt);
      setA4ReceiptData(a4);
      setA4ReceiptOpen(true);
    } catch (err) {
      toast.error((err as Error | undefined)?.message || 'ไม่สามารถเปิดใบเสร็จ A4 ได้');
    } finally {
      setA4BusyId(null);
    }
  };

  const handleSelectHistoryInstallmentA4 = async (inst: DebtPaymentInstallment) => {
    if (!selectedDebtForHistory || a4BusyId) return;
    setA4BusyId(inst.id);
    try {
      const a4 = await buildDebtInstallmentA4(selectedDebtForHistory, inst);
      setA4ReceiptData(a4);
      setA4ReceiptOpen(true);
    } catch (err) {
      toast.error((err as Error | undefined)?.message || 'ไม่สามารถเปิดใบเสร็จค่างวด A4 ได้');
    } finally {
      setA4BusyId(null);
    }
  };

  const handleClearCustomerFilter = () => {
    setActiveCustomerIdFilter(null);
    router.replace('/debts');
  };

  const activeFilteredCustomerName = activeCustomerIdFilter
    ? debts.find(d => d.customerId === activeCustomerIdFilter)?.customerName || customerNameParam || 'สมาชิกที่เลือก'
    : null;

  const debtNav = useRowNav(paginatedDebts.length, (i) => handleOpenHistory(paginatedDebts[i]));
  return (
    <div className="page-shell">
      {/* ─── PAGE HEADER (Standard Consistent Header) ─── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5">
        <div>
          <h1 className="page-title">
            <PageTitleIcon href="/debts" />
            <span>ลูกหนี้และบิลค้างชำระ (Accounts Receivable)</span>
          </h1>
          <p className="page-subtitle">
            ติดตามยอดค้างชำระ จัดการเงินเชื่อ และบันทึกรับชำระหนี้ (ชำระเต็มจำนวน / แบ่งชำระ)
          </p>
        </div>

        <div className="flex flex-wrap gap-2 items-center">
          <Button
            variant="outline"
            onClick={() => handleOpenMultiBilling()}
            data-testid="open-billing-note-btn"
            className="border-amber-300 bg-amber-50/70 text-amber-900 hover:bg-amber-100 font-semibold sm:text-sm"
            title="ออกเอกสารใบวางบิลรวมหลายบิลค้างชำระของลูกค้า (ขนาด A4)"
          >
            <FileText className="w-3.5 h-3.5 mr-1.5 text-amber-700" />
            ออกใบวางบิลรวม (A4)
          </Button>
          <Button
            variant="outline"
            onClick={reloadData}
            className="border-slate-300 text-slate-700 hover:bg-slate-50 sm:text-sm"
            title="รีเฟรชข้อมูลลูกหนี้"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            รีเฟรช
          </Button>
        </div>
      </div>

      {/* ─── SPECIFIC CUSTOMER ACTIVE FILTER BANNER (If navigated from /customers) ─── */}
      {activeCustomerIdFilter && (
        <div className="bg-indigo-50 border border-indigo-300 text-indigo-950 px-3 py-1.5 rounded-xl flex items-center justify-between shadow-2xs">
          <div className="flex items-center gap-2 text-xs sm:text-sm font-bold">
            <User className="w-4 h-4 text-indigo-600" />
            <span>กำลังแสดงเฉพาะรายการบิลของ:</span>
            <span className="bg-white px-2 py-0.5 rounded-md border border-indigo-200 text-indigo-900 font-semibold">
              {activeFilteredCustomerName}
            </span>
          </div>
          <button
            type="button"
            onClick={handleClearCustomerFilter}
            className="text-xs font-bold text-indigo-700 hover:text-indigo-900 bg-white hover:bg-indigo-100 border border-indigo-300 px-2.5 py-0.5 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>แสดงบิลลูกหนี้ทั้งหมด</span>
          </button>
        </div>
      )}

      {/* ─── TOP STATS OVERVIEW CARDS (3 Cards, Single-line Inline Layout) ─── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {/* Card 1: Total Outstanding Debt (Inline) */}
        <div className="stat-tile">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <AlertCircle className="w-4 h-4" />
            </div>
            <span className="stat-tile-label">ยอดหนี้ทั้งหมด:</span>
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className="stat-tile-value is-danger">
              {formatCurrency(stats.totalOutstanding)}
            </span>
            <span className="stat-tile-unit">
              ({stats.unpaidCount} บิล)
            </span>
          </div>
        </div>

        {/* Card 2: Pending / Partial Bills Count (Inline) */}
        <div className="stat-tile">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <Clock className="w-4 h-4" />
            </div>
            <span className="stat-tile-label">ยังชำระไม่ครบ:</span>
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className="stat-tile-value">
              {stats.unpaidCount}
            </span>
            <span className="stat-tile-unit">บิล</span>
          </div>
        </div>

        {/* Card 3: Overdue Bills Count (Inline) */}
        <div className="stat-tile">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <span className="stat-tile-label">เกินกำหนดชำระ:</span>
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className="stat-tile-value is-danger">
              {stats.overdueCount}
            </span>
            <span className="stat-tile-unit">บิล</span>
          </div>
        </div>
      </div>

      {/* ─── STATUS FILTER TABS & SEARCH BAR ─── */}
      <div className="bg-white rounded-xl border border-slate-200 p-2 sm:p-2.5 shadow-2xs space-y-2">
        {/* Status Tabs (All / Unpaid / Overdue / Paid) & Customer Type Filter */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
          <div className="flex flex-wrap gap-btn p-0.5 bg-slate-100 rounded-lg border border-slate-200/80">
            <button
              type="button"
              onClick={() => setStatusTab('all')}
              className={`px-3 py-1 rounded-md text-xs sm:text-sm font-bold transition-all flex items-center gap-1.5 ${
                statusTab === 'all'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
              }`}
            >
              <Layers className="w-3.5 h-3.5 text-slate-500" />
              <span>ทั้งหมด ({stats.totalBills})</span>
            </button>

            <button
              type="button"
              onClick={() => setStatusTab('unpaid')}
              className={`px-3 py-1 rounded-md text-xs sm:text-sm font-bold transition-all flex items-center gap-1.5 ${
                statusTab === 'unpaid'
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'text-amber-800 hover:bg-amber-50'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>ยังชำระไม่ครบ ({stats.unpaidCount})</span>
            </button>

            <button
              type="button"
              onClick={() => setStatusTab('overdue')}
              className={`px-3 py-1 rounded-md text-xs sm:text-sm font-bold transition-all flex items-center gap-1.5 ${
                statusTab === 'overdue'
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'text-rose-700 hover:bg-rose-50'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>เกินกำหนดชำระ ({stats.overdueCount})</span>
            </button>

            <button
              type="button"
              onClick={() => setStatusTab('paid')}
              className={`px-3 py-1 rounded-md text-xs sm:text-sm font-bold transition-all flex items-center gap-1.5 ${
                statusTab === 'paid'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-emerald-700 hover:bg-emerald-50'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>ชำระครบแล้ว ({stats.paidCount})</span>
            </button>
          </div>

          {/* Customer Type Quick Filter */}
          <div className="flex items-center gap-1.5 text-xs sm:text-sm text-slate-600">
            <span className="font-semibold text-slate-500">ประเภทลูกค้า:</span>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2 font-bold text-slate-800 text-xs sm:text-sm outline-none focus:border-indigo-500 shadow-2xs"
            >
              <option value="all">ทั้งหมด</option>
              <option value="INDIVIDUAL">บุคคลธรรมดา</option>
              <option value="COMPANY">นิติบุคคล / บริษัท</option>
            </select>
          </div>
        </div>

        {/* Search Input Bar */}
        <div className="flex flex-col sm:flex-row items-center gap-2">
          <div className="relative flex-1 w-full">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <Input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาตามเลขที่บิล, ชื่อลูกค้า, บริษัท, เบอร์โทร, เลขผู้เสียภาษี..."
              className="pl-9 bg-slate-50 border-slate-300 focus:bg-white sm:text-sm"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 hover:text-slate-600"
              >
                ล้าง
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ─── DATA TABLE (Compact Rows for Fitting 10 Bills on Screen) ─── */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader >
              <TableRow className="hover:bg-transparent">
                <TableHead data-mid="hide" className="hidden xl:table-cell text-center w-14">ลำดับ</TableHead>
                <TableHead >เลขที่บิล</TableHead>
                <TableHead>วันที่บิล</TableHead>
                <TableHead className="min-w-36 2xl:min-w-48">ลูกค้า / ผู้ซื้อ</TableHead>
                <TableHead data-narrow="hide" className="text-right">ยอดเต็มบิล</TableHead>
                <TableHead className="text-right">ชำระแล้ว</TableHead>
                <TableHead className="text-right">คงค้าง</TableHead>
                <TableHead data-mid="hide" className="hidden xl:table-cell text-center">
                  ความคืบหน้าชำระ
                </TableHead>
                <TableHead className="text-center">สถานะ</TableHead>
                <TableHead className="text-center">การจัดการ</TableHead>
              </TableRow>
            </TableHeader>

            <TableBody className="divide-y divide-slate-100" {...debtNav.bodyProps}>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={10} className="text-center text-subtle">
                    <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-1.5 text-indigo-500" />
                    กำลังโหลดข้อมูลลูกหนี้และบิลค้างชำระ...
                  </TableCell>
                </TableRow>
              ) : loadError ? (
                <TableRow>
                  <TableCell colSpan={10}>
                    <LoadErrorState message={loadError} onRetry={() => void reloadData()} />
                  </TableCell>
                </TableRow>
              ) : paginatedDebts.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={10} className="text-center text-subtle">
                    <div className="flex flex-col items-center gap-1">
                      <Receipt className="w-6 h-6 text-subtle" />
                      <span className="font-medium text-muted-foreground">ไม่พบบิลค้างชำระตามเงื่อนไข</span>
                      <span className="text-sub text-subtle">ลองเปลี่ยนคำค้นหาหรือเปลี่ยนแท็บสถานะ</span>
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                paginatedDebts.map((debt, idx) => {
                  const isPaid = debt.status === 'PAID' || debt.remainingDebt <= 0;
                  const isPartial = debt.status === 'PARTIAL' || (debt.paidAmount > 0 && debt.remainingDebt > 0);
                  const isOverdue = !!(debt.dueDate && new Date(debt.dueDate).getTime() < now && debt.remainingDebt > 0);
                  const progressPct = debt.progressPercent;

                  return (
                    <TableRow key={debt.orderId} className={`hover:bg-slate-50/70 transition-colors ${ROW_NAV_CLASS}`} {...debtNav.rowProps(idx)}>
                      {/* 1. Index (ลำดับ) */}
                      <TableCell data-mid="hide" className="hidden xl:table-cell text-center tabular-nums whitespace-nowrap text-muted-foreground">
                        {(currentPage - 1) * pageSize + idx + 1}
                      </TableCell>

                      {/* 2. Order Number */}
                      <TableCell className="doc-no whitespace-nowrap">
                        <span className="font-medium text-fg block whitespace-nowrap">{debt.orderNumber}</span>
                      </TableCell>

                      {/* 3. Date (แยก col. วันที่) */}
                      <TableCell data-narrow="wrap" className="tabular-nums whitespace-nowrap">
                        <div className="text-fg">{formatListDate(debt.orderDate)}</div>
                        {debt.dueDate && (
                          <div className={`mt-0.5 text-sub ${isOverdue ? 'text-danger' : 'text-muted-foreground'}`} title={isOverdue ? 'เกินกำหนดชำระ' : undefined}>
                            ครบ {formatListDate(debt.dueDate)}
                            {isOverdue && <span className="block">เกินกำหนด</span>}
                          </div>
                        )}
                      </TableCell>

                      {/* 4. Customer Name, Phone & Type */}
                      <TableCell >
                        <div className="font-medium text-fg leading-snug min-w-36">
                          <span className="line-clamp-2 break-words" title={debt.customerName}>{debt.customerName}</span>
                        </div>

                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sub text-muted-foreground">
                          <span>{debt.customerType === 'COMPANY' ? 'นิติบุคคล' : 'บุคคล'}</span>
                          {debt.customerCode && <span className="text-muted-foreground">[{debt.customerCode}]</span>}
                          {debt.customerPhone && <span>โทร: {debt.customerPhone}</span>}
                          {debt.taxId && <span>Tax: {debt.taxId}</span>}
                        </div>
                      </TableCell>

                      {/* 3. Total Amount */}
                      <TableCell data-narrow="hide" className="text-right text-fg tabular-nums whitespace-nowrap">
                        {formatCurrency(debt.totalAmount)}
                      </TableCell>

                      {/* 4. Paid Amount */}
                      <TableCell className="text-right text-fg tabular-nums whitespace-nowrap">
                        {formatCurrency(debt.paidAmount)}
                      </TableCell>

                      {/* 5. Remaining Balance */}
                      <TableCell className="text-right tabular-nums whitespace-nowrap">
                        <span className={debt.remainingDebt > 0 ? 'font-medium text-danger' : 'text-subtle'}>
                          {formatCurrency(debt.remainingDebt)}
                        </span>
                      </TableCell>

                      {/* 6. Pastel Progress Bar */}
                      <TableCell data-mid="hide" className="hidden xl:table-cell text-center">
                        <div className="space-y-0.5 max-w-[125px] mx-auto">
                          <div className="flex items-center justify-between text-sub">
                            <span className={isPaid ? 'text-ok' : 'text-muted-foreground'}>
                              {isPaid ? '100%' : `${progressPct}%`}
                            </span>
                            <span className="text-sub text-subtle">
                              {debt.installments?.length || 0} งวด
                            </span>
                          </div>

                          {/* Soft Pastel Progress Bar */}
                          <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden border border-slate-200">
                            <div
                              className={`h-full rounded-full transition-all duration-300 ${
                                isPaid
                                  ? 'bg-teal-400'
                                  : isPartial
                                  ? 'bg-indigo-400'
                                  : 'bg-slate-200'
                              }`}
                              style={{ width: `${Math.max(progressPct > 0 ? 5 : 0, progressPct)}%` }}
                            />
                          </div>
                        </div>
                      </TableCell>

                      {/* 7. Status Badge */}
                      <TableCell className="text-center">
                        {isPaid ? (
                          <StatusChip tone="success">
                            ชำระครบแล้ว
                          </StatusChip>
                        ) : isPartial ? (
                          <StatusChip tone="warning">
                            ชำระบางส่วน
                          </StatusChip>
                        ) : (
                          <StatusChip tone="danger">
                            ยังไม่ชำระ
                          </StatusChip>
                        )}
                      </TableCell>

                      {/* 8. Action Buttons */}
                      <TableCell className="text-center w-px whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-nowrap items-center justify-center gap-btn">
                          {/* Pay Button */}
                          {!isPaid ? (
                            <Button
                              size="sm"
                              onClick={() => handleOpenPay(debt)}
                              title="รับชำระหนี้บิลนี้"
                              aria-label="รับชำระ"
                            >
                              <CreditCard className="w-3.5 h-3.5" />
                              <span data-act-label>รับชำระ</span>
                            </Button>
                          ) : null}

                          {/* Billing Note A4 (unpaid) or Full Receipt A4 (paid) */}
                          {!isPaid ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={a4BusyId === debt.orderId}
                              onClick={() => void handleOpenItemizedBillingA4(debt)}
                              data-testid="debt-row-billing-note"
                              className="border-amber-300 text-amber-900 hover:bg-amber-50"
                              title="ออกใบวางบิล / ใบแจ้งหนี้รายบิล (A4)"
                              aria-label="วางบิล"
                            >
                              <FileText className="w-3.5 h-3.5 text-amber-700" />
                              <span data-act-label>วางบิล</span>
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={a4BusyId === debt.orderId}
                              onClick={() => void handleOpenFullPaidA4(debt)}
                              data-testid="debt-row-receipt-a4"
                              title="พิมพ์ใบเสร็จรับเงินขนาด A4"
                              aria-label="ใบเสร็จ A4"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              <span data-act-label>ใบเสร็จ A4</span>
                            </Button>
                          )}

                          {/* History / Slip Button */}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleOpenHistory(debt)}
                            title="ดูประวัติการชำระและพิมพ์สลิป"
                            aria-label="ประวัติ"
                          >
                            <History className="w-3.5 h-3.5" />
                            <span data-act-label>ประวัติ</span>
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>

        {/* ─── PAGINATION ─── */}
        <div className="py-1.5 px-3 sm:px-4 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs sm:text-sm">
          <div className="text-slate-500 font-medium">
            แสดงรายการที่{' '}
            <span className="font-bold text-slate-800">
              {filteredCount === 0 ? 0 : (currentPage - 1) * pageSize + 1}
            </span>{' '}
            -{' '}
            <span className="font-bold text-slate-800">
              {Math.min(currentPage * pageSize, filteredCount)}
            </span>{' '}
            จากทั้งหมด{' '}
            <span className="font-bold text-slate-800">{filteredCount.toLocaleString()}</span> บิล
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5 text-slate-600">
              <span className="font-medium">แสดงหน้าละ:</span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="h-8 rounded-lg border border-slate-300 bg-white px-2 font-bold text-slate-800 text-xs sm:text-sm outline-none focus:border-indigo-500 shadow-2xs"
              >
                <option value={10}>10 บิล</option>
                <option value={20}>20 บิล</option>
                <option value={50}>50 บิล</option>
                <option value={100}>100 บิล</option>
              </select>
            </div>

            <div className="flex items-center gap-btn">
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage(1)}
                className="h-7.5 w-7.5 p-0 text-slate-600 rounded-md"
                title="หน้าแรก"
              >
                <ChevronsLeft className="w-3.5 h-3.5" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="h-7.5 w-7.5 p-0 text-slate-600 rounded-md"
                title="หน้าก่อนหน้า"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </Button>

              <div className="px-2 font-bold text-slate-800 text-xs sm:text-sm">
                หน้า {currentPage} / {totalPages}
              </div>

              <Button
                variant="outline"
                size="sm"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="h-7.5 w-7.5 p-0 text-slate-600"
                title="หน้าถัดไป"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage(totalPages)}
                className="h-7.5 w-7.5 p-0 text-slate-600"
                title="หน้าสุดท้าย"
              >
                <ChevronsRight className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* ─── MODALS ─── */}

      {/* 1. Pay Debt Modal (Full / Partial) */}
      <PayDebtModal
        open={payModalOpen}
        chooseShift
        onOpenChange={setPayModalOpen}
        debtRecord={selectedDebtForPay}
        cashierName={user?.name || 'พนักงานขาย'}
        onPaymentSuccess={handlePaymentSuccess}
      />

      {/* 2. Debt Payment History Modal */}
      <DebtHistoryModal
        open={historyModalOpen}
        onOpenChange={setHistoryModalOpen}
        debtRecord={selectedDebtForHistory}
        onSelectInstallment={handleSelectHistoryInstallment}
        onSelectInstallmentA4={(inst) => void handleSelectHistoryInstallmentA4(inst)}
        onPrintFullA4={selectedDebtForHistory ? () => void handleOpenFullPaidA4(selectedDebtForHistory) : undefined}
        onPrintBillingNoteA4={selectedDebtForHistory ? () => void handleOpenItemizedBillingA4(selectedDebtForHistory) : undefined}
        onPrintMultiBillingNoteA4={selectedDebtForHistory ? () => {
          setHistoryModalOpen(false);
          handleOpenMultiBilling(selectedDebtForHistory.customerId, selectedDebtForHistory.customerName);
        } : undefined}
        onCancelInstallment={user?.role === 'ADMIN' || user?.role === 'MANAGER' ? async (inst) => {
          const reason = await askReason({ title: `ยกเลิกใบรับชำระ ${inst.receiptNo || ''} ยอด ${inst.amountPaid} บาท`, label: 'เหตุผลที่ยกเลิก', confirmLabel: 'ยืนยันยกเลิกใบรับชำระ', cancelLabel: 'ไม่ยกเลิก', inputId: 'debt-payment-cancel-reason' });
          if (!reason) return;
          try {
            await cancelDebtPayment(inst.id, reason);
            toast.success('ยกเลิกใบรับชำระแล้ว ยอดหนี้กลับมาค้างชำระ');
            setHistoryModalOpen(false);
            void reloadData();
          } catch (err) {
            toast.error((err as Error | undefined)?.message || 'ยกเลิกไม่สำเร็จ');
          }
        } : undefined}
      />

      {/* 3. Debt Settlement Receipt Slip Modal (80mm & PDF) */}
      <DebtReceiptPdfModal
        open={receiptModalOpen}
        onOpenChange={setReceiptModalOpen}
        debtRecord={receiptDebtRecord}
        installment={receiptInstallment}
      />

      {/* 4. Multi-bill Customer Summary Billing Note (A4) */}
      <BillingNoteA4Modal
        open={multiBillingOpen}
        onOpenChange={setMultiBillingOpen}
        initialCustomerId={multiBillingCustomerId}
        initialCustomerName={multiBillingCustomerName}
        billedByName={user?.name || 'พนักงาน'}
      />

      {/* 5. Single-bill A4 Receipt / Itemized Billing Note */}
      <ReceiptA4PdfModal
        open={a4ReceiptOpen}
        onOpenChange={setA4ReceiptOpen}
        data={a4ReceiptData}
      />
    </div>
  );
}

export default function DebtsPage() {
  return (
    <Suspense fallback={
      <div className="p-8 text-center text-xs text-slate-400">
        <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-indigo-500" />
        กำลังโหลดระบบจัดการลูกหนี้...
      </div>
    }>
      <DebtsContent />
    </Suspense>
  );
}
