'use client';

import { useState, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter, usePathname } from 'next/navigation';
import {
  ReportTimeRange,
  ReportTabsResponse,
  fetchReportTabs,
  type ReportTabsParams,
  type PaymentDetailsReport,
  type TransferReceiptsReport,
  EMPTY_SALES,
  EMPTY_CLAIMS_AND_VAT,
  EMPTY_BESTSELLERS,
  EMPTY_INVENTORY,
  EMPTY_PAYMENTS,
  EMPTY_CUSTOMERS,
  EMPTY_PURCHASES,
} from '@/lib/reports-service';
import { downloadReport, ExportColumn } from './report-export';
import { approvedExport } from '@/lib/export-approval';
import { pctChange } from '@/lib/mobile';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { formatCurrency, formatDate, formatListDateTime } from '@/lib/utils';
import { SearchableSelect } from '@/components/common/SearchableSelect';
import { TransferReceiptsTable } from './TransferReceiptsTable';
import { MemberPurchasesDialog } from './MemberPurchasesDialog';
import { Button } from '@/components/ui/button';
import { StatusChip } from '@/components/ui/status-chip';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Legend, CartesianGrid } from 'recharts';
import {
  BarChart3,
  TrendingUp,
  TrendingDown,
  Minus,
  Sparkles,
  Boxes,
  Coins,
  Users,
  Truck,
  Calendar,
  Printer,
  Download,
  Search,
  AlertTriangle,
  PackageX,
  RefreshCw,
  Layers,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Receipt,
  Building2,
  Tag,
  Landmark,
  ArrowUpDown,
  ExternalLink,
  Clock,
} from 'lucide-react';
import { toast } from 'sonner';
import { PageTitleIcon } from '@/components/layout/NavIcon';

export type ReportTabKey = 'sales' | 'bestsellers' | 'inventory' | 'payments' | 'customers' | 'purchases';

const TIME_RANGES: { key: ReportTimeRange; label: string; compareLabel: string }[] = [
  { key: 'today', label: 'วันนี้', compareLabel: 'เทียบเมื่อวาน' },
  { key: 'yesterday', label: 'เมื่อวาน', compareLabel: 'เทียบวันก่อนหน้า' },
  { key: '7days', label: '7 วันล่าสุด', compareLabel: 'เทียบ 7 วันก่อน' },
  { key: '30days', label: '30 วันล่าสุด', compareLabel: 'เทียบ 30 วันก่อน' },
  { key: 'thisMonth', label: 'เดือนนี้', compareLabel: 'เทียบเดือนก่อน' },
  { key: 'lastMonth', label: 'เดือนที่แล้ว', compareLabel: 'เทียบเดือนก่อนหน้า' },
  { key: 'thisYear', label: 'ปีนี้', compareLabel: 'เทียบปีก่อน' },
  { key: 'all', label: 'ทั้งหมด', compareLabel: '' },
  { key: 'custom', label: 'กำหนดเอง...', compareLabel: 'เทียบช่วงก่อนหน้า' },
];

const TAB_TITLES: Record<ReportTabKey, string> = {
  sales: 'รายงานยอดขายและกำไรขั้นต้น',
  bestsellers: 'รายงานสินค้าขายดีและทำกำไร',
  inventory: 'รายงานมูลค่าคลังสินค้าและสต็อกเคลื่อนไหวช้า',
  payments: 'รายงานช่องทางรับชำระเงิน บัญชีเงินโอน และปิดกะ',
  customers: 'รายงานวิเคราะห์ยอดซื้อลูกค้าและอายุหนี้คงค้าง',
  purchases: 'รายงานยอดจัดซื้อผู้จำหน่ายและสถิติของเคลม',
};

const EMPTY_TRANSFER_RECEIPTS: TransferReceiptsReport = { lines: [], total: 0, truncated: false };
const EMPTY_PAYMENT_DETAILS: PaymentDetailsReport = {
  transferAccounts: [],
  transferGrandTotal: 0,
  shiftList: [],
};

function formatCategory(cat: unknown): string {
  if (!cat) return 'ทั่วไป';
  if (typeof cat === 'string') return cat;
  if (typeof cat === 'object' && (cat as { name?: unknown }).name) return String((cat as { name?: unknown }).name);
  return 'ทั่วไป';
}

function DeltaBadge({ current, previous, label }: { current: number; previous: number | undefined; label: string }) {
  if (previous === undefined || !label) return null;
  const pct = pctChange(current, previous);
  const up = pct !== null && pct > 0;
  const down = pct !== null && pct < 0;
  const Icon = up ? TrendingUp : down ? TrendingDown : Minus;
  const text = pct === null ? (current > 0 ? 'ใหม่' : '0%') : `${pct > 0 ? '+' : ''}${pct.toLocaleString('th-TH')}%`;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
        up
          ? 'bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200'
          : down
            ? 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200'
            : 'bg-slate-100 text-slate-600'
      }`}
    >
      {pct !== null && <Icon className="w-3.5 h-3.5 shrink-0" />}
      <span>{text}</span>
      <span className="font-normal opacity-80">{label} ({formatCurrency(previous)})</span>
    </span>
  );
}

interface ReportPaginationProps {
  totalItems: number;
  currentPage: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  unitLabel?: string;
}

function ReportPagination({
  totalItems,
  currentPage,
  pageSize,
  onPageChange,
  onPageSizeChange,
  unitLabel = 'รายการ',
}: ReportPaginationProps) {
  if (totalItems <= 0) return null;

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const start = (currentPage - 1) * pageSize + 1;
  const end = Math.min(currentPage * pageSize, totalItems);

  return (
    <div className="p-3 sm:px-4 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs print:hidden">
      <div className="text-slate-500 font-medium">
        แสดงรายการที่ <span className="font-bold text-slate-800">{start}</span> - <span className="font-bold text-slate-800">{end}</span> จากทั้งหมด{' '}
        <span className="font-bold text-slate-800">{totalItems.toLocaleString()}</span> {unitLabel}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5 text-slate-600">
          <span>แสดงหน้าละ:</span>
          <select
            value={pageSize}
            onChange={(e) => {
              onPageSizeChange(Number(e.target.value));
              onPageChange(1);
            }}
            aria-label="จำนวนรายการต่อหน้า"
            className="h-8 rounded-lg border border-slate-300 bg-white px-2 font-bold text-slate-800 outline-none focus:border-indigo-500 shadow-2xs cursor-pointer"
          >
            <option value={10}>10 {unitLabel}</option>
            <option value={15}>15 {unitLabel}</option>
            <option value={25}>25 {unitLabel}</option>
            <option value={50}>50 {unitLabel}</option>
            <option value={100}>100 {unitLabel}</option>
          </select>
        </div>

        <div className="flex items-center gap-btn">
          <Button
            variant="outline"
            size="sm"
            disabled={currentPage <= 1}
            onClick={() => onPageChange(1)}
            className="h-8 w-8 p-0 text-slate-600 cursor-pointer disabled:cursor-not-allowed"
            title="หน้าแรก"
          >
            <ChevronsLeft className="w-4 h-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={currentPage <= 1}
            onClick={() => onPageChange(Math.max(1, currentPage - 1))}
            className="h-8 w-8 p-0 text-slate-600 cursor-pointer disabled:cursor-not-allowed"
            title="หน้าก่อนหน้า"
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>

          <div className="px-2 font-bold text-slate-800 tabular-nums">
            หน้า {currentPage} / {totalPages}
          </div>

          <Button
            variant="outline"
            size="sm"
            disabled={currentPage >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
            className="h-8 w-8 p-0 text-slate-600 cursor-pointer disabled:cursor-not-allowed"
            title="หน้าถัดไป"
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={currentPage >= totalPages}
            onClick={() => onPageChange(totalPages)}
            className="h-8 w-8 p-0 text-slate-600 cursor-pointer disabled:cursor-not-allowed"
            title="หน้าสุดท้าย"
          >
            <ChevronsRight className="w-4 h-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}

interface ReportsViewProps {
  initialTab?: ReportTabKey;
}

export function ReportsView({ initialTab = 'sales' }: ReportsViewProps) {
  const router = useRouter();
  const pathname = usePathname();

  const [activeTab, setActiveTab] = useState<ReportTabKey>(initialTab);
  const [pageSize, setPageSize] = useState<number>(15);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Time Filter (Bangkok today by default)
  const [timeRange, setTimeRange] = useState<ReportTimeRange>('today');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');

  // Search, Sort & Filters
  const [search, setSearch] = useState('');
  const [serverSearch, setServerSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setServerSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const [bestSellersSort, setBestSellersSort] = useState<'quantity' | 'revenue' | 'profit' | 'margin'>('quantity');
  const [customerSort, setCustomerSort] = useState<'spent' | 'debt' | 'orders' | 'name'>('spent');
  // customers tab: everyone, or members only (docs/member-purchase-report.md); the member whose purchases are open
  const [customerList, setCustomerList] = useState<'all' | 'members'>('all');
  const [memberDetail, setMemberDetail] = useState<{ id: string; name: string } | null>(null);
  const [inventorySubFilter, setInventorySubFilter] = useState<'all' | 'deadstock' | 'lowstock'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('');
  const [supplierFilter, setSupplierFilter] = useState<string>('');

  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<ReportTabsResponse | null>(null);
  const isClient = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const storeName = (isClient && loadStoreSettings()?.storeName) || 'ร้านปุริม POS';
  const [printedAtIso, setPrintedAtIso] = useState<string>('');

  // Reset pagination on filter/sort/tab change
  const currentPageResetKey = JSON.stringify([
    activeTab,
    timeRange,
    search,
    customStartDate,
    customEndDate,
    inventorySubFilter,
    bestSellersSort,
    customerSort,
    customerList,
    categoryFilter,
    supplierFilter,
  ]);
  const [currentPageResetKeySeen, setCurrentPageResetKeySeen] = useState(currentPageResetKey);
  if (currentPageResetKeySeen !== currentPageResetKey) {
    setCurrentPageResetKeySeen(currentPageResetKey);
    setCurrentPage(1);
  }

  const requestSeq = useRef(0);
  const periodParams = { range: timeRange, start: customStartDate, end: customEndDate };
  const isServerListTab = activeTab === 'bestsellers' || activeTab === 'inventory' || activeTab === 'customers';

  const activeSort =
    activeTab === 'bestsellers' && bestSellersSort !== 'quantity'
      ? bestSellersSort
      : activeTab === 'customers' && customerSort !== 'spent'
        ? customerSort
        : undefined;

  const tabParams = (): ReportTabsParams => ({
    ...periodParams,
    tab: activeTab,
    ...(isServerListTab
      ? {
          page: currentPage,
          limit: pageSize,
          q: serverSearch,
          ...(activeSort ? { sort: activeSort } : {}),
          ...(activeTab === 'inventory' ? { list: inventorySubFilter } : {}),
          ...(activeTab === 'customers' ? { list: customerList } : {}),
          ...((activeTab === 'bestsellers' || activeTab === 'inventory') && categoryFilter ? { categoryId: categoryFilter } : {}),
          ...(activeTab === 'inventory' && supplierFilter ? { supplierId: supplierFilter } : {}),
        }
      : {}),
  });

  const listKey = isServerListTab
    ? JSON.stringify([
        currentPage,
        pageSize,
        serverSearch,
        activeSort || '',
        activeTab === 'inventory' ? inventorySubFilter : activeTab === 'customers' ? customerList : '',
        activeTab === 'bestsellers' || activeTab === 'inventory' ? categoryFilter : '',
        activeTab === 'inventory' ? supplierFilter : '',
      ])
    : '';

  const fetchTab = async (seq: number) => {
    try {
      const data = await fetchReportTabs(tabParams());
      if (seq === requestSeq.current) setReport(data);
    } catch (err) {
      console.error('Failed to load reports data:', err);
      if (seq === requestSeq.current) toast.error('ไม่สามารถโหลดข้อมูลรายงานได้');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  };

  const loadData = async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    await fetchTab(seq);
  };
  const loadDataRef = useRef(loadData);
  useEffect(() => {
    loadDataRef.current = loadData;
  });

  const loadKey = JSON.stringify([activeTab, timeRange, customStartDate, customEndDate]);
  const [loadKeySeen, setLoadKeySeen] = useState<string | null>(null);
  if (loadKeySeen !== loadKey) {
    setLoadKeySeen(loadKey);
    setLoading(true);
  }

  useEffect(() => {
    const seq = ++requestSeq.current;
    const run = async () => {
      await fetchTab(seq);
    };
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, timeRange, customStartDate, customEndDate, listKey]);

  useEffect(() => {
    let dirty = false;
    let lastLoad = Date.now();
    const quiet = new Set(['approval', 'user', 'settings', 'onlineOrder', 'shift', 'bankAccount']);
    const handleRealtime = (e: Event) => {
      const entity = (e as CustomEvent<{ entity?: string }>).detail?.entity;
      if (entity && !quiet.has(entity)) dirty = true;
    };
    const handleSynced = () => {
      if (!dirty && Date.now() - lastLoad < 60_000) return;
      dirty = false;
      lastLoad = Date.now();
      loadDataRef.current();
    };
    window.addEventListener('purim:realtime', handleRealtime);
    window.addEventListener('purim:data-synced', handleSynced);
    return () => {
      window.removeEventListener('purim:realtime', handleRealtime);
      window.removeEventListener('purim:data-synced', handleSynced);
    };
  }, []);

  const [seenInitialTab, setSeenInitialTab] = useState(initialTab);
  if (seenInitialTab !== initialTab) {
    setSeenInitialTab(initialTab);
    if (initialTab) setActiveTab(initialTab);
  }

  const handleTabChange = (tab: ReportTabKey) => {
    setActiveTab(tab);
    setSearch('');
    setCategoryFilter('');
    setSupplierFilter('');
    if (pathname.startsWith('/reports/') && pathname !== `/reports/${tab}`) {
      router.push(`/reports/${tab}`);
    }
  };

  const canSeeCost = report?.canViewCost !== false;
  const salesProfitReport = report?.sales ?? EMPTY_SALES;
  const salesPrevious = report?.salesPrevious ?? null;
  const claimsAndVat = report?.claimsAndVat ?? EMPTY_CLAIMS_AND_VAT;
  const bestSellersReport = report?.bestsellers ?? EMPTY_BESTSELLERS;
  const inventoryReport = report?.inventory ?? EMPTY_INVENTORY;
  const paymentsShiftsReport = report?.payments ?? EMPTY_PAYMENTS;
  const paymentDetails = report?.paymentDetails ?? EMPTY_PAYMENT_DETAILS;
  const customerDebtsReport = report?.customers ?? EMPTY_CUSTOMERS;
  const purchasesClaimsReport = report?.purchases ?? EMPTY_PURCHASES;

  const categoryOptions = useMemo(
    () => (report?.filterOptions?.categories || []).map((c) => ({ value: c.id, label: c.name })),
    [report?.filterOptions?.categories],
  );
  const supplierOptions = useMemo(
    () => (report?.filterOptions?.suppliers || []).map((s) => ({ value: s.id, label: s.name })),
    [report?.filterOptions?.suppliers],
  );

  const activeRangeMeta = TIME_RANGES.find((t) => t.key === timeRange) || TIME_RANGES[0];
  const periodDisplayText =
    activeTab === 'inventory'
      ? 'ข้อมูลสต็อกคงคลัง ณ ปัจจุบัน'
      : timeRange === 'custom'
        ? `${customStartDate || '-'} ถึง ${customEndDate || '-'}`
        : activeRangeMeta.label;

  // 1. Sales client pagination
  const filteredDailySales = useMemo(() => {
    if (!search.trim()) return salesProfitReport.dailyBreakdown;
    const q = search.toLowerCase().trim();
    return salesProfitReport.dailyBreakdown.filter((d) => d.date.includes(q));
  }, [salesProfitReport.dailyBreakdown, search]);

  const paginatedDailySales = useMemo(() => {
    return filteredDailySales.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  }, [filteredDailySales, currentPage, pageSize]);

  // 2-4. Server-paged tabs
  const paginatedBestSellers = bestSellersReport.allProducts;
  const paginatedInventoryItems = inventoryReport.items;
  const paginatedCustomers = customerDebtsReport.allCustomers;

  // 6. Purchases / Suppliers
  const filteredSuppliers = useMemo(() => {
    const list = purchasesClaimsReport.supplierBreakdown || [];
    if (!search.trim()) return list;
    const q = search.toLowerCase().trim();
    return list.filter((s) => s.supplierName.toLowerCase().includes(q));
  }, [purchasesClaimsReport.supplierBreakdown, search]);

  const paginatedSuppliers = useMemo(() => {
    return filteredSuppliers.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  }, [filteredSuppliers, currentPage, pageSize]);

  const filteredPurchasesTotals = useMemo(() => {
    return filteredSuppliers.reduce(
      (acc, s) => ({
        poCount: acc.poCount + s.poCount,
        totalPurchaseAmount: acc.totalPurchaseAmount + s.totalPurchaseAmount,
        orderedNotReceived: acc.orderedNotReceived + s.orderedNotReceived,
        remainingPayable: acc.remainingPayable + s.remainingPayable,
        claimPieces: acc.claimPieces + s.claimPieces,
        claimCostTotal: acc.claimCostTotal + s.claimCostTotal,
      }),
      { poCount: 0, totalPurchaseAmount: 0, orderedNotReceived: 0, remainingPayable: 0, claimPieces: 0, claimCostTotal: 0 },
    );
  }, [filteredSuppliers]);

  const handlePrint = () => {
    setPrintedAtIso(new Date().toISOString());
    setTimeout(() => window.print(), 50);
  };

  // Export (Excel .xlsx or CSV) of the active tab (with manager PIN approval)
  const handleExport = async (format: 'csv' | 'xlsx') => {
    const base = `report_${activeTab}_${timeRange === 'custom' ? `${customStartDate || 'start'}_${customEndDate || 'end'}` : timeRange}`;
    const no = { header: 'ลำดับ', value: (_r: unknown, i: number) => i + 1 };
    let file = '';
    const exportParams: Record<string, string | undefined> = {
      ...periodParams,
      ...(activeSort ? { sort: activeSort } : {}),
      ...(activeTab === 'inventory' && inventorySubFilter !== 'all' ? { list: inventorySubFilter } : {}),
      ...(activeTab === 'customers' && customerList !== 'all' ? { list: customerList } : {}),
      ...((activeTab === 'bestsellers' || activeTab === 'inventory') && categoryFilter ? { categoryId: categoryFilter } : {}),
      ...(activeTab === 'inventory' && supplierFilter ? { supplierId: supplierFilter } : {}),
      ...(isServerListTab && serverSearch ? { q: serverSearch } : {}),
    };
    const filters = { tab: activeTab, params: exportParams };
    const tabName: Record<string, string> = {
      sales: 'ยอดขาย',
      bestsellers: 'สินค้าขายดี',
      inventory: 'มูลค่าคลัง',
      payments: 'ช่องทางชำระ',
      customers: 'ลูกค้า',
      purchases: 'จัดซื้อ',
    };
    try {
      const res = await approvedExport<{ data: Record<string, unknown> }>({
        kind: 'report',
        filters,
        path: '/exports/report',
        body: filters,
        what: `รายงาน${tabName[activeTab] || ''} (${format === 'xlsx' ? 'Excel' : 'CSV'}) ช่วง ${base.replace(/^report_[a-z]+_/, '')}`,
      });
      if (!res) return;
      const d = res.data as never as {
        dailyBreakdown: typeof salesProfitReport.dailyBreakdown;
        allProducts: typeof bestSellersReport.allProducts;
        items: typeof inventoryReport.items;
        channels: typeof paymentsShiftsReport.channels;
        totalCollected: number;
        shifts: typeof paymentsShiftsReport.shifts;
        paymentDetails?: PaymentDetailsReport;
        allCustomers: typeof customerDebtsReport.allCustomers;
        supplierBreakdown: typeof purchasesClaimsReport.supplierBreakdown;
      };
      if (activeTab === 'sales') {
        const cols: ExportColumn<(typeof salesProfitReport.dailyBreakdown)[number]>[] = [
          no,
          { header: 'วันที่', value: (r) => r.date },
          { header: 'จำนวนออเดอร์', value: (r) => r.orderCount },
          { header: 'ยอดขายรวมก่อนส่วนลด (Gross)', value: (r) => r.grossSales },
          { header: 'ส่วนลด (สินค้า+บิล)', value: (r) => r.discounts },
          { header: 'ยอดขายสุทธิหลังคืนสินค้า (Net)', value: (r) => r.netSales },
          ...(canSeeCost
            ? ([
                { header: 'ต้นทุน (COGS)', value: (r) => r.cogs },
                { header: 'กำไรขั้นต้น', value: (r) => r.grossProfit },
                { header: '% กำไร', value: (r) => r.profitMarginPercent },
              ] as ExportColumn<(typeof salesProfitReport.dailyBreakdown)[number]>[])
            : []),
        ];
        file = await downloadReport(format, base, 'ยอดขาย', d.dailyBreakdown || [], cols);
      } else if (activeTab === 'bestsellers') {
        const cols: ExportColumn<(typeof bestSellersReport.allProducts)[number]>[] = [
          no,
          { header: 'รหัส/บาร์โค้ด', value: (r) => r.sku },
          { header: 'ชื่อสินค้า', value: (r) => r.name },
          { header: 'หมวดหมู่', value: (r) => formatCategory(r.category) },
          { header: 'จำนวนขายสุทธิ', value: (r) => r.quantitySold },
          { header: 'ยอดขายสุทธิ', value: (r) => r.totalRevenue },
          ...(canSeeCost
            ? ([
                { header: 'ต้นทุนรวม', value: (r) => r.totalCost },
                { header: 'กำไร', value: (r) => r.totalProfit },
                { header: '% กำไร', value: (r) => r.profitMarginPercent },
              ] as ExportColumn<(typeof bestSellersReport.allProducts)[number]>[])
            : []),
        ];
        file = await downloadReport(format, base, 'สินค้าขายดี', d.allProducts || [], cols);
      } else if (activeTab === 'inventory') {
        const cols: ExportColumn<(typeof inventoryReport.items)[number]>[] = [
          no,
          { header: 'รหัส/บาร์โค้ด', value: (r) => r.sku },
          { header: 'ชื่อสินค้า', value: (r) => r.name },
          { header: 'หมวดหมู่', value: (r) => formatCategory(r.category) },
          { header: 'ผู้จำหน่าย', value: (r) => r.supplierName },
          { header: 'สต็อกคงเหลือ', value: (r) => r.stock },
          ...(canSeeCost
            ? ([
                { header: 'ราคาทุนเฉลี่ย', value: (r) => r.costPrice },
                { header: 'มูลค่าทุนรวม', value: (r) => r.totalCostValue },
              ] as ExportColumn<(typeof inventoryReport.items)[number]>[])
            : []),
          { header: 'ราคาขาย', value: (r) => r.retailPrice },
          { header: 'มูลค่าขายรวม', value: (r) => r.totalRetailValue },
          { header: 'สถานะ', value: (r) => (r.isDeadstock ? 'ขายช้า(Deadstock)' : r.isLowStock ? 'สต็อกต่ำ' : 'ปกติ') },
        ];
        file = await downloadReport(format, base, 'มูลค่าคลัง', d.items || [], cols);
      } else if (activeTab === 'payments') {
        const bankRows = (d.paymentDetails?.transferAccounts || []).map((b) => ({
          label: `บัญชีรับโอน: ${b.bankName}${b.accountName ? ` (${b.accountName})` : ''}`,
          count: b.txCount as number | null,
          amount: b.netTotal,
          pct: null as number | null,
        }));
        const rows = [
          ...(d.channels || []).map((c) => ({ label: c.label, count: c.orderCount as number | null, amount: c.totalAmount, pct: c.percentage as number | null })),
          ...bankRows,
          { label: 'เงินรับจริง (รวมรับชำระหนี้ ไม่รวมขายเชื่อ)', count: null, amount: d.totalCollected, pct: null },
          { label: `ผลต่างปิดกะสะสม (${d.shifts.totalShiftsCount} กะ)`, count: d.shifts.totalShiftsCount, amount: d.shifts.totalCashDiscrepancy, pct: null },
        ];
        const cols: ExportColumn<(typeof rows)[number]>[] = [
          no,
          { header: 'ช่องทาง / รายการ', value: (r) => r.label },
          { header: 'จำนวนรายการ', value: (r) => r.count },
          { header: 'ยอดเงิน', value: (r) => r.amount },
          { header: '% ของยอดขาย', value: (r) => r.pct },
        ];
        file = await downloadReport(format, base, 'ช่องทางชำระ', rows, cols);
      } else if (activeTab === 'customers') {
        const cols: ExportColumn<(typeof customerDebtsReport.allCustomers)[number]>[] = [
          no,
          { header: 'รหัสลูกค้า', value: (r) => r.code },
          { header: 'ชื่อลูกค้า', value: (r) => r.name },
          { header: 'เบอร์โทรศัพท์', value: (r) => r.phone },
          { header: 'จำนวนครั้งที่ซื้อ', value: (r) => r.orderCount },
          { header: 'ยอดซื้อเฉลี่ยต่อบิล', value: (r) => r.averageTicket },
          { header: 'ยอดซื้อสุทธิ (หลังคืนสินค้า)', value: (r) => r.totalSpent },
          { header: 'แต้มสะสม', value: (r) => r.points },
          { header: 'หนี้คงค้าง', value: (r) => r.outstandingDebt },
          { header: 'วันที่ซื้อล่าสุด', value: (r) => r.lastOrderDate },
        ];
        file = await downloadReport(format, base, 'ลูกค้า', d.allCustomers || [], cols);
      } else if (activeTab === 'purchases') {
        const cols: ExportColumn<(typeof purchasesClaimsReport.supplierBreakdown)[number]>[] = [
          no,
          { header: 'บริษัทคู่ค้า', value: (r) => r.supplierName },
          { header: 'PO ที่รับของในช่วงนี้', value: (r) => r.poCount },
          { header: 'ยอดซื้อ (รับของแล้วในช่วงนี้)', value: (r) => r.totalPurchaseAmount },
          { header: 'สั่งแล้วยังไม่รับของ', value: (r) => r.orderedNotReceived },
          { header: 'ค้างจ่าย (AP) ปัจจุบัน', value: (r) => r.remainingPayable },
          { header: 'จำนวนเคลม', value: (r) => r.claimsCount },
          { header: 'ชิ้นที่เคลม', value: (r) => r.claimPieces },
          { header: 'มูลค่าเคลมรวม', value: (r) => r.claimCostTotal },
        ];
        file = await downloadReport(format, base, 'จัดซื้อ', d.supplierBreakdown || [], cols);
      }
      toast.success(`ส่งออกไฟล์ ${file} เรียบร้อยแล้ว`);
    } catch (err) {
      console.error('export failed', err);
      toast.error(`ส่งออกไฟล์ไม่สำเร็จ${err instanceof Error && err.message ? `: ${err.message}` : ''}`);
    }
  };

  const bestTotals = bestSellersReport.filteredTotals ?? bestSellersReport.totals;
  const bestFilteredMargin =
    canSeeCost && bestTotals.revenue > 0 ? Math.round((bestTotals.profit / bestTotals.revenue) * 1000) / 10 : 0;
  const invTotals = inventoryReport.filteredTotals ?? {
    stock: inventoryReport.totalStockPieces,
    costValue: inventoryReport.totalCostVal,
    retailValue: inventoryReport.totalRetailVal,
  };
  const custTotals = customerDebtsReport.filteredTotals ?? {
    orders: customerDebtsReport.allCustomers.reduce((s, c) => s + c.orderCount, 0),
    spent: customerDebtsReport.totalSpentAll,
    debt: customerDebtsReport.totalOutstandingDebt,
    points: customerDebtsReport.allCustomers.reduce((s, c) => s + c.points, 0),
  };

  return (
    <div className="page-shell" data-report-print-root>
      {/* ─── STANDARD PRINT HEADER (Visible only on paper / print preview) ─── */}
      <div className="hidden print:block border-b-2 border-slate-800 pb-3 mb-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-slate-600">{storeName}</p>
            <div className="text-xl font-bold text-slate-900 mt-0.5">{TAB_TITLES[activeTab]}</div>
          </div>
          <div className="text-right text-xs text-slate-600 space-y-0.5">
            <div>
              ช่วงข้อมูล: <b className="text-slate-900">{periodDisplayText}</b>
            </div>
            {printedAtIso && <div>พิมพ์เมื่อ: {formatListDateTime(printedAtIso)} น.</div>}
          </div>
        </div>
      </div>

      {/* ─── SCREEN HEADER ─── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 print:hidden">
        <div>
          <h1 className="page-title">
            <PageTitleIcon href="/reports" />
            <span>รายงาน & วิเคราะห์ธุรกิจ</span>
          </h1>
          <p className="page-subtitle">
            ศูนย์รวมรายงานเชิงลึกสำหรับเจ้าของร้าน: ยอดขาย กำไร สต็อกคงคลัง บัญชีเงินโอน ลูกค้า และยอดจัดซื้อ
          </p>
        </div>

        <div className="flex flex-wrap gap-btn items-center">
          <Button
            variant="outline"
            onClick={loadData}
            className="border-slate-300 text-slate-700 hover:bg-slate-50 gap-1.5"
            title="รีเฟรชข้อมูลล่าสุด"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรช</span>
          </Button>

          <Button
            variant="outline"
            onClick={handlePrint}
            className="border-slate-300 text-slate-700 hover:bg-slate-50 gap-1.5"
            title="พิมพ์หน้ารายงานปัจจุบัน"
          >
            <Printer className="w-3.5 h-3.5 text-slate-600" />
            <span>พิมพ์รายงาน</span>
          </Button>

          <Button
            onClick={() => handleExport('xlsx')}
            className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
            title="ส่งออกไฟล์ Excel (.xlsx)"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Excel</span>
          </Button>
          <Button
            variant="outline"
            onClick={() => handleExport('csv')}
            className="border-slate-300 text-slate-700 hover:bg-slate-50 gap-1.5"
            title="ส่งออกไฟล์ CSV (UTF-8)"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </Button>
        </div>
      </div>

      {/* ─── TIME RANGE FILTER BAR (or Real-time Snapshot Banner on Inventory Tab) ─── */}
      {activeTab === 'inventory' ? (
        <div
          data-testid="inventory-snapshot-banner"
          className="bg-sky-50/70 px-3.5 py-2.5 rounded-xl border border-sky-200/90 flex flex-wrap items-center justify-between gap-2 text-xs print:hidden"
        >
          <div className="flex items-center gap-2 text-sky-950">
            <Clock className="w-4 h-4 text-sky-700 shrink-0" />
            <span>
              <b>ข้อมูลสต็อกคงคลัง ณ ปัจจุบัน</b> — คำนวณยอดคงเหลือและมูลค่าทุน FIFO จากสต็อกจริงขณะนี้ (ไม่เปลี่ยนตามตัวเลือกช่วงวันที่)
            </span>
          </div>
          <Link href="/inventory" className="font-semibold text-indigo-700 hover:underline inline-flex items-center gap-1">
            <span>ไปหน้าจัดการคลังสินค้า</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </Link>
        </div>
      ) : (
        <div className="bg-white p-2.5 rounded-xl border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-2 print:hidden">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
              <Calendar className="w-4 h-4 text-indigo-600" />
              <span>ช่วงเวลาการวิเคราะห์:</span>
            </div>

            <div className="flex flex-wrap items-center gap-btn">
              {TIME_RANGES.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  aria-pressed={timeRange === t.key}
                  onClick={() => setTimeRange(t.key)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    timeRange === t.key
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {timeRange === 'custom' && (
            <div className="flex items-center gap-2 text-xs">
              <Input
                type="date"
                aria-label="ตั้งแต่วันที่กำหนดเอง"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="h-8 w-38"
              />
              <span className="text-slate-400">ถึง</span>
              <Input
                type="date"
                aria-label="ถึงวันที่กำหนดเอง"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="h-8 w-38"
              />
            </div>
          )}
        </div>
      )}

      {/* ─── MAIN REPORT TABS (6 Core Executive Reports) ─── */}
      <div className="border-b border-slate-200 print:hidden">
        <div className="flex flex-wrap gap-btn pb-2" role="tablist" aria-label="รายงาน">
          {[
            { key: 'sales', label: '1. ยอดขาย & กำไรขั้นต้น', icon: TrendingUp },
            { key: 'bestsellers', label: '2. สินค้าขายดี & ทำกำไร', icon: Sparkles },
            { key: 'inventory', label: '3. มูลค่าคลัง & สต็อกช้า', icon: Boxes },
            { key: 'payments', label: '4. ช่องทางชำระ & ปิดกะ', icon: Coins },
            { key: 'customers', label: '5. วิเคราะห์ลูกค้า & อายุหนี้', icon: Users },
            { key: 'purchases', label: '6. ยอดจัดซื้อ & สถิติของเคลม', icon: Truck },
          ].map((tab) => {
            const Icon = tab.icon;
            const isTabActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={isTabActive}
                onClick={() => handleTabChange(tab.key as ReportTabKey)}
                className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all whitespace-nowrap cursor-pointer ${
                  isTabActive
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <Icon className={`w-4 h-4 ${isTabActive ? 'text-white' : 'text-slate-500'}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ─── SEARCH, CATEGORY/SUPPLIER FILTER & SORT TOOLBAR ─── */}
      {(isServerListTab || activeTab === 'purchases') && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 print:hidden">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  activeTab === 'customers'
                    ? 'ค้นหาชื่อ / รหัส / เบอร์โทรลูกค้า'
                    : activeTab === 'purchases'
                      ? 'ค้นหาชื่อบริษัทผู้จำหน่าย'
                      : activeTab === 'inventory'
                        ? 'ค้นหาชื่อสินค้า / SKU / ผู้จำหน่าย'
                        : 'ค้นหาชื่อสินค้า / SKU / หมวดหมู่'
                }
                className="pl-8 bg-white"
                aria-label="ค้นหาในรายงาน"
              />
            </div>

            {(activeTab === 'bestsellers' || activeTab === 'inventory') && (
              <div className="w-full sm:w-52">
                <SearchableSelect
                  testId={`report-${activeTab}-category`}
                  ariaLabel="กรองหมวดหมู่สินค้า"
                  value={categoryFilter}
                  options={categoryOptions}
                  onChange={setCategoryFilter}
                  emptyLabel="ทุกหมวดหมู่"
                  placeholder="พิมพ์ค้นหาหมวดหมู่..."
                />
              </div>
            )}

            {activeTab === 'inventory' && (
              <div className="w-full sm:w-56">
                <SearchableSelect
                  testId="report-inventory-supplier"
                  ariaLabel="กรองผู้จำหน่าย"
                  value={supplierFilter}
                  options={supplierOptions}
                  onChange={setSupplierFilter}
                  emptyLabel="ทุกผู้จำหน่าย"
                  placeholder="พิมพ์ค้นหาผู้จำหน่าย..."
                />
              </div>
            )}
          </div>

          {activeTab === 'bestsellers' && (
            <div className="flex flex-wrap items-center gap-btn" role="group" aria-label="เรียงลำดับสินค้าขายดี">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600">
                <ArrowUpDown className="w-3.5 h-3.5" />
                <span>เรียงตาม:</span>
              </span>
              {(
                [
                  { key: 'quantity', label: 'จำนวนขาย' },
                  { key: 'revenue', label: 'ยอดขาย' },
                  ...(canSeeCost
                    ? [
                        { key: 'profit', label: 'กำไรสูงสุด' },
                        { key: 'margin', label: '% กำไร' },
                      ]
                    : []),
                ] as { key: typeof bestSellersSort; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={bestSellersSort === opt.key}
                  onClick={() => setBestSellersSort(opt.key)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    bestSellersSort === opt.key
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {activeTab === 'customers' && (
            <div className="flex flex-wrap items-center gap-btn" role="group" aria-label="แสดงลูกค้า">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600">
                <Users className="w-3.5 h-3.5" />
                <span>แสดง:</span>
              </span>
              {(
                [
                  { key: 'all', label: 'ลูกค้าทั้งหมด' },
                  { key: 'members', label: 'เฉพาะสมาชิก' },
                ] as { key: typeof customerList; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={customerList === opt.key}
                  onClick={() => setCustomerList(opt.key)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    customerList === opt.key
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {activeTab === 'customers' && (
            <div className="flex flex-wrap items-center gap-btn" role="group" aria-label="เรียงลำดับลูกค้า">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600">
                <ArrowUpDown className="w-3.5 h-3.5" />
                <span>เรียงตาม:</span>
              </span>
              {(
                [
                  { key: 'spent', label: 'ยอดซื้อสูงสุด' },
                  { key: 'debt', label: 'หนี้ค้างสูงสุด' },
                  { key: 'orders', label: 'จำนวนบิล' },
                  { key: 'name', label: 'ชื่อ ก-ฮ' },
                ] as { key: typeof customerSort; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={customerSort === opt.key}
                  onClick={() => setCustomerSort(opt.key)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    customerSort === opt.key
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════════
          REPORT 1: SALES & GROSS PROFIT REPORT
      ══════════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'sales' && (
        <div className="space-y-3">
          <div className={`grid grid-cols-1 sm:grid-cols-2 ${canSeeCost ? 'xl:grid-cols-4' : 'xl:grid-cols-2'} gap-2`}>
            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <TrendingUp className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">ยอดขายสุทธิ (Net):</span>
              </div>
              <div className="flex items-baseline gap-1.5 tabular-nums">
                <span className="stat-tile-value">{formatCurrency(salesProfitReport.totalNetSales)}</span>
              </div>
            </div>

            {canSeeCost && (
              <div className="stat-tile">
                <div className="flex items-center gap-2">
                  <div className="stat-tile-icon">
                    <Tag className="w-4 h-4" />
                  </div>
                  <span className="stat-tile-label">ต้นทุนสินค้า (COGS):</span>
                </div>
                <div className="flex items-baseline gap-1.5 tabular-nums">
                  <span className="stat-tile-value">{formatCurrency(salesProfitReport.totalCogs)}</span>
                </div>
              </div>
            )}

            {canSeeCost && (
              <div className="stat-tile">
                <div className="flex items-center gap-2">
                  <div className="stat-tile-icon">
                    <Coins className="w-4 h-4" />
                  </div>
                  <span className="stat-tile-label">กำไรขั้นต้น (Profit):</span>
                </div>
                <div className="flex items-baseline gap-1.5 tabular-nums">
                  <span className="stat-tile-value">{formatCurrency(salesProfitReport.totalGrossProfit)}</span>
                </div>
              </div>
            )}

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <BarChart3 className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">{canSeeCost ? 'อัตรากำไร (Margin):' : 'จำนวนออเดอร์สำเร็จ:'}</span>
              </div>
              <div className="flex items-baseline gap-1.5 tabular-nums">
                {canSeeCost ? (
                  <>
                    <span className="stat-tile-value">{salesProfitReport.overallMargin}%</span>
                    <span className="stat-tile-unit">({salesProfitReport.totalOrders} ออเดอร์)</span>
                  </>
                ) : (
                  <span className="stat-tile-value">
                    {salesProfitReport.totalOrders.toLocaleString()} <span className="stat-tile-unit">ออเดอร์</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Period-over-period comparison strip */}
          {salesPrevious && activeRangeMeta.compareLabel && (
            <div className="flex flex-wrap items-center gap-2 text-xs px-1 print:hidden" data-testid="sales-period-compare">
              <span className="text-slate-500 font-medium">เปรียบเทียบยอดขาย:</span>
              <DeltaBadge
                current={salesProfitReport.totalNetSales}
                previous={salesPrevious.totalNetSales}
                label={activeRangeMeta.compareLabel}
              />
              {canSeeCost && (
                <>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-500 font-medium">กำไรขั้นต้น:</span>
                  <DeltaBadge
                    current={salesProfitReport.totalGrossProfit}
                    previous={salesPrevious.totalGrossProfit}
                    label={activeRangeMeta.compareLabel}
                  />
                </>
              )}
            </div>
          )}

          {/* Net profit after claims + output VAT */}
          <div className={`grid grid-cols-1 ${canSeeCost ? 'lg:grid-cols-2' : ''} gap-3`}>
            {canSeeCost && (
              <div className="bg-white p-3.5 rounded-xl border border-rose-200/80 shadow-2xs space-y-1.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold text-rose-900">ผลกระทบจากเคลมสินค้า (ช่วงเวลาเดียวกัน)</p>
                  <Link href="/claims" className="text-xs font-semibold text-indigo-600 hover:underline print:hidden">
                    ดูรายการเคลม &gt;
                  </Link>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">ต้นทุนของที่เปลี่ยนให้ลูกค้า</span>
                  <span className="tabular-nums font-bold text-rose-700">-{formatCurrency(claimsAndVat.replacementCost)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">คืนเงินลูกค้า (เงินสด/โอน)</span>
                  <span className="tabular-nums font-bold text-rose-700">-{formatCurrency(claimsAndVat.refundsPaid)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">ได้คืนจากบริษัท (ใบลดหนี้ของเสีย)</span>
                  <span className="tabular-nums font-bold text-emerald-700">+{formatCurrency(claimsAndVat.supplierRecovery)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1.5 font-semibold">
                  <span className="text-slate-900">กำไรสุทธิหลังหักเคลม</span>
                  <span className="tabular-nums text-emerald-800">
                    {formatCurrency(salesProfitReport.totalGrossProfit - claimsAndVat.claimNetCost)}
                  </span>
                </div>
              </div>
            )}
            <div className="bg-white p-3.5 rounded-xl border border-sky-200/80 shadow-2xs space-y-1.5 text-sm">
              <p className="font-bold text-sky-900">ภาษีขาย (VAT) จากบิลที่คิด VAT</p>
              <div className="flex justify-between">
                <span className="text-slate-600">ยอดขายรวม VAT</span>
                <span className="tabular-nums font-bold">{formatCurrency(claimsAndVat.vatSales)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">ยอดขายก่อน VAT (ฐานภาษี)</span>
                <span className="tabular-nums font-bold">{formatCurrency(claimsAndVat.vatBase)}</span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-1.5 font-semibold">
                <span className="text-slate-900">ภาษีขายในบิล</span>
                <span className="tabular-nums text-sky-800">{formatCurrency(claimsAndVat.vatAmount)}</span>
              </div>
            </div>
          </div>

          {/* Chart Visualization */}
          {salesProfitReport.dailyBreakdown.length > 1 && (
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
              <div className="flex justify-between items-center mb-3">
                <p className="font-bold text-sm text-slate-900 flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4 text-indigo-600" />
                  <span>แนวโน้มยอดขาย{canSeeCost ? 'และกำไรขั้นต้น' : ''}รายวัน</span>
                </p>
                <span className="text-xs text-slate-400 tabular-nums">
                  {canSeeCost ? 'เปรียบเทียบ ยอดขาย vs ต้นทุน vs กำไร' : 'ยอดขายสุทธิรายวัน'}
                </span>
              </div>
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={[...salesProfitReport.dailyBreakdown].reverse()}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                    <XAxis dataKey="date" tick={{ fontSize: 13 }} tickLine={false} />
                    <YAxis
                      tick={{ fontSize: 13 }}
                      tickLine={false}
                      tickFormatter={(v) => `฿${v >= 1000 ? (v / 1000).toFixed(0) + 'k' : v}`}
                    />
                    <Tooltip formatter={(value) => formatCurrency(Number(value))} />
                    <Legend wrapperStyle={{ fontSize: 12, paddingTop: 6 }} />
                    <Bar dataKey="netSales" name="ยอดขายสุทธิ" fill="#2563eb" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    {canSeeCost && <Bar dataKey="cogs" name="ต้นทุนสินค้า" fill="#f59e0b" radius={[4, 4, 0, 0]} isAnimationActive={false} />}
                    {canSeeCost && <Bar dataKey="grossProfit" name="กำไรขั้นต้น" fill="#10b981" radius={[4, 4, 0, 0]} isAnimationActive={false} />}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {/* Data Table */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <Table className="max-xl:[&_th:first-child]:hidden max-xl:[&_td:first-child:not([colspan])]:hidden">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-center w-10">ลำดับ</TableHead>
                    <TableHead className="text-left">วันที่ (คลิกดูบิล)</TableHead>
                    <TableHead className="text-center">จำนวนออเดอร์</TableHead>
                    <TableHead className="text-right">ยอดขายรวม (Gross)</TableHead>
                    <TableHead className="text-right">ส่วนลด</TableHead>
                    <TableHead className="text-right">ยอดขายสุทธิ (Net)</TableHead>
                    {canSeeCost && <TableHead className="text-right">ต้นทุน (COGS)</TableHead>}
                    {canSeeCost && <TableHead className="text-right">กำไรขั้นต้น</TableHead>}
                    {canSeeCost && <TableHead className="text-center">% กำไร</TableHead>}
                  </TableRow>
                </TableHeader>

                <TableBody className="divide-y divide-slate-100">
                  {filteredDailySales.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={canSeeCost ? 9 : 6} className="tbl-empty">
                        ไม่พบข้อมูลยอดขายในช่วงเวลาที่เลือก
                      </TableCell>
                    </TableRow>
                  ) : (
                    paginatedDailySales.map((row, idx) => {
                      const itemIndex = (currentPage - 1) * pageSize + idx + 1;
                      return (
                        <tr key={row.date} className="hover:bg-slate-50/70 transition-colors">
                          <td className="text-center doc-no whitespace-nowrap font-medium text-muted-foreground">{itemIndex}</td>
                          <td className="doc-no whitespace-nowrap font-medium">
                            <Link
                              href={`/orders?startDate=${encodeURIComponent(row.date)}&endDate=${encodeURIComponent(row.date)}`}
                              className="text-info hover:underline inline-flex items-center gap-1"
                              title={`ดูบิลขายของวันที่ ${formatDate(row.date)}`}
                            >
                              <span>{formatDate(row.date)}</span>
                            </Link>
                          </td>
                          <td className="text-center doc-no whitespace-nowrap font-medium text-fg">{row.orderCount} บิล</td>
                          <td className="text-right tabular-nums whitespace-nowrap text-muted-foreground">
                            {formatCurrency(row.grossSales)}
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap text-danger">
                            {row.discounts > 0 ? `-${formatCurrency(row.discounts)}` : '-'}
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap font-medium text-fg">
                            {formatCurrency(row.netSales)}
                          </td>
                          {canSeeCost && (
                            <td className="text-right tabular-nums whitespace-nowrap text-warn">{formatCurrency(row.cogs)}</td>
                          )}
                          {canSeeCost && (
                            <td className="text-right tabular-nums whitespace-nowrap font-medium text-ok">
                              {formatCurrency(row.grossProfit)}
                            </td>
                          )}
                          {canSeeCost && (
                            <td className="text-center tabular-nums whitespace-nowrap font-medium text-ok">
                              {row.profitMarginPercent}%
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </TableBody>

                {filteredDailySales.length > 0 && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50/90 font-semibold">
                    <tr>
                      <td className="text-center text-muted-foreground">-</td>
                      <td className="text-fg">รวมทั้งหมด ({salesProfitReport.dailyBreakdown.length} วัน)</td>
                      <td className="text-center tabular-nums text-fg">{salesProfitReport.totalOrders.toLocaleString()} บิล</td>
                      <td className="text-right tabular-nums text-muted-foreground">
                        {formatCurrency(salesProfitReport.totalGrossSales)}
                      </td>
                      <td className="text-right tabular-nums text-danger">
                        {salesProfitReport.totalDiscounts > 0 ? `-${formatCurrency(salesProfitReport.totalDiscounts)}` : '-'}
                      </td>
                      <td className="text-right tabular-nums text-fg">{formatCurrency(salesProfitReport.totalNetSales)}</td>
                      {canSeeCost && (
                        <td className="text-right tabular-nums text-warn">{formatCurrency(salesProfitReport.totalCogs)}</td>
                      )}
                      {canSeeCost && (
                        <td className="text-right tabular-nums text-ok">{formatCurrency(salesProfitReport.totalGrossProfit)}</td>
                      )}
                      {canSeeCost && (
                        <td className="text-center tabular-nums text-ok">{salesProfitReport.overallMargin}%</td>
                      )}
                    </tr>
                  </tfoot>
                )}
              </Table>
            </div>

            <ReportPagination
              totalItems={filteredDailySales.length}
              currentPage={currentPage}
              pageSize={pageSize}
              onPageChange={setCurrentPage}
              onPageSizeChange={setPageSize}
              unitLabel="วัน"
            />
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════════
          REPORT 2: BEST SELLING & TOP PROFIT PRODUCTS
      ══════════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'bestsellers' && (
        <div className="space-y-3">
          <div className={`grid grid-cols-1 sm:grid-cols-2 ${canSeeCost ? 'xl:grid-cols-4' : 'xl:grid-cols-2'} gap-2`}>
            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Boxes className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">สินค้าที่มีการขาย:</span>
              </div>
              <div className="flex items-baseline gap-1.5 tabular-nums">
                <span className="stat-tile-value">{bestSellersReport.productCount}</span>
                <span className="stat-tile-unit">รายการ</span>
              </div>
            </div>

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Sparkles className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">ขายดีอันดับ 1:</span>
              </div>
              <span className="text-xs sm:text-sm font-semibold text-emerald-700 truncate max-w-[180px]" title={bestSellersReport.topByQuantity[0]?.name}>
                {bestSellersReport.topByQuantity[0]?.name || '-'}
              </span>
            </div>

            {canSeeCost && (
              <div className="stat-tile">
                <div className="flex items-center gap-2">
                  <div className="stat-tile-icon">
                    <Coins className="w-4 h-4" />
                  </div>
                  <span className="stat-tile-label">กำไรสูงสุดอันดับ 1:</span>
                </div>
                <span className="text-xs sm:text-sm font-semibold text-sky-700 truncate max-w-[180px]" title={bestSellersReport.topByProfit[0]?.name}>
                  {bestSellersReport.topByProfit[0]?.name || '-'}
                </span>
              </div>
            )}

            {canSeeCost && (
              <div className="stat-tile">
                <div className="flex items-center gap-2">
                  <div className="stat-tile-icon">
                    <Tag className="w-4 h-4" />
                  </div>
                  <span className="stat-tile-label">กำไรรวมทุกรายการ:</span>
                </div>
                <span className="stat-tile-value">{formatCurrency(bestSellersReport.totals.profit)}</span>
              </div>
            )}
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <Table className="max-xl:[&_th:first-child]:hidden max-xl:[&_td:first-child:not([colspan])]:hidden">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-center w-10">ลำดับ</TableHead>
                    <TableHead data-narrow="hide" className="text-left">บาร์โค้ด / SKU</TableHead>
                    <TableHead className="text-left min-w-44 xl:min-w-56">ชื่อสินค้า</TableHead>
                    <TableHead data-narrow="hide" className="text-left">หมวดหมู่</TableHead>
                    <TableHead className="text-right">จำนวนที่ขายได้</TableHead>
                    <TableHead className="text-right">ยอดขายรวม</TableHead>
                    {canSeeCost && <TableHead className="text-right">ต้นทุนรวม</TableHead>}
                    {canSeeCost && <TableHead className="text-right">กำไรสุทธิ</TableHead>}
                    {canSeeCost && <TableHead className="text-center">% กำไร</TableHead>}
                  </TableRow>
                </TableHeader>

                <TableBody className="divide-y divide-slate-100">
                  {paginatedBestSellers.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={canSeeCost ? 9 : 6} className="tbl-empty">
                        ไม่พบข้อมูลสินค้าขายในช่วงเวลานี้
                      </TableCell>
                    </TableRow>
                  ) : (
                    paginatedBestSellers.map((p, idx) => {
                      const itemIndex = (currentPage - 1) * pageSize + idx + 1;
                      return (
                        <tr key={p.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="text-center doc-no whitespace-nowrap font-medium text-muted-foreground">{itemIndex}</td>
                          <td data-narrow="hide" className="doc-no whitespace-nowrap text-muted-foreground">
                            {p.sku}
                          </td>
                          <td className="font-medium text-fg min-w-44 xl:min-w-56">
                            <Link
                              href={`/inventory?product=${encodeURIComponent(p.id)}&open=card`}
                              className="line-clamp-2 break-words hover:text-info hover:underline"
                              title={`คลิกเพื่อเปิดดูสต็อกการ์ด: ${p.name}`}
                            >
                              {p.name}
                            </Link>
                          </td>
                          <td data-narrow="hide" className="text-left">
                            <span className="block max-w-36 truncate text-muted-foreground" title={formatCategory(p.category)}>
                              {formatCategory(p.category)}
                            </span>
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap font-medium">
                            {p.quantitySold.toLocaleString()}{' '}
                            <span className="text-sub font-medium text-muted-foreground">{p.unitName}</span>
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap font-medium text-fg">
                            {formatCurrency(p.totalRevenue)}
                          </td>
                          {canSeeCost && (
                            <td className="text-right tabular-nums whitespace-nowrap text-warn">{formatCurrency(p.totalCost)}</td>
                          )}
                          {canSeeCost && (
                            <td className="text-right tabular-nums whitespace-nowrap font-medium text-ok">
                              {formatCurrency(p.totalProfit)}
                            </td>
                          )}
                          {canSeeCost && (
                            <td className="text-center doc-no whitespace-nowrap font-medium text-ok">{p.profitMarginPercent}%</td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </TableBody>

                {paginatedBestSellers.length > 0 && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50/90 font-semibold">
                    <tr>
                      <td className="text-center text-muted-foreground">-</td>
                      <td data-narrow="hide" className="text-muted-foreground">-</td>
                      <td className="text-fg">รวมตามเงื่อนไข ({bestSellersReport.total.toLocaleString()} รายการ)</td>
                      <td data-narrow="hide" className="text-muted-foreground">-</td>
                      <td className="text-right tabular-nums text-fg">{bestTotals.quantity.toLocaleString()} หน่วย</td>
                      <td className="text-right tabular-nums text-fg">{formatCurrency(bestTotals.revenue)}</td>
                      {canSeeCost && <td className="text-right tabular-nums text-warn">{formatCurrency(bestTotals.cost)}</td>}
                      {canSeeCost && <td className="text-right tabular-nums text-ok">{formatCurrency(bestTotals.profit)}</td>}
                      {canSeeCost && <td className="text-center tabular-nums text-ok">{bestFilteredMargin}%</td>}
                    </tr>
                  </tfoot>
                )}
              </Table>
            </div>

            <ReportPagination
              totalItems={bestSellersReport.total}
              currentPage={currentPage}
              pageSize={pageSize}
              onPageChange={setCurrentPage}
              onPageSizeChange={setPageSize}
              unitLabel="สินค้า"
            />
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════════
          REPORT 3: INVENTORY VALUATION & DEADSTOCK REPORT
      ══════════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'inventory' && (
        <div className="space-y-3">
          <div className={`grid grid-cols-1 sm:grid-cols-2 ${canSeeCost ? 'xl:grid-cols-4' : 'xl:grid-cols-2'} gap-2`}>
            {canSeeCost && (
              <div className="stat-tile">
                <div className="flex items-center gap-2">
                  <div className="stat-tile-icon">
                    <Boxes className="w-4 h-4" />
                  </div>
                  <span className="stat-tile-label">มูลค่าทุนคลังรวม:</span>
                </div>
                <span className="stat-tile-value">{formatCurrency(inventoryReport.totalCostVal)}</span>
              </div>
            )}

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <TrendingUp className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">มูลค่าขายปลีกรวม:</span>
              </div>
              <span className="stat-tile-value">{formatCurrency(inventoryReport.totalRetailVal)}</span>
            </div>

            {canSeeCost && (
              <div className="stat-tile">
                <div className="flex items-center gap-2">
                  <div className="stat-tile-icon">
                    <AlertTriangle className="w-4 h-4" />
                  </div>
                  <span className="stat-tile-label">ทุนจมของขายช้า:</span>
                </div>
                <span className="stat-tile-value is-danger">{formatCurrency(inventoryReport.deadstockCostVal)}</span>
              </div>
            )}

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">สินค้าสต็อกต่ำ (≤ {inventoryReport.lowStockThreshold}):</span>
              </div>
              <span className="stat-tile-value">
                {inventoryReport.lowStockCount} <span className="stat-tile-unit">รายการ</span>
              </span>
            </div>
          </div>

          {/* Subfilter Bar */}
          <div className="flex flex-wrap gap-btn items-center print:hidden">
            <span className="text-xs font-bold text-slate-600">กรองมุมมอง:</span>
            <button
              type="button"
              aria-pressed={inventorySubFilter === 'all'}
              onClick={() => setInventorySubFilter('all')}
              className={`px-3 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                inventorySubFilter === 'all' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              สินค้าทั้งหมด ({inventoryReport.listCounts.all})
            </button>
            <button
              type="button"
              aria-pressed={inventorySubFilter === 'deadstock'}
              onClick={() => setInventorySubFilter('deadstock')}
              className={`px-3 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                inventorySubFilter === 'deadstock' ? 'bg-rose-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              ขายช้า: ไม่มีขายและไม่ได้รับเข้า &gt; 30 วัน ({inventoryReport.listCounts.deadstock})
            </button>
            <button
              type="button"
              aria-pressed={inventorySubFilter === 'lowstock'}
              onClick={() => setInventorySubFilter('lowstock')}
              className={`px-3 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                inventorySubFilter === 'lowstock' ? 'bg-amber-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              สินค้าใกล้หมดสต็อก ({inventoryReport.listCounts.lowstock})
            </button>
          </div>

          {/* Table */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <Table className="max-xl:[&_th:first-child]:hidden max-xl:[&_td:first-child:not([colspan])]:hidden">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-center w-10">ลำดับ</TableHead>
                    <TableHead data-mid="hide" className="text-left">บาร์โค้ด / SKU</TableHead>
                    <TableHead className="text-left min-w-36 xl:min-w-52">ชื่อสินค้า</TableHead>
                    <TableHead className="text-left">ผู้จำหน่าย</TableHead>
                    <TableHead className="text-right">คงคลัง</TableHead>
                    {canSeeCost && <TableHead data-narrow="hide" className="text-right">ราคาทุน</TableHead>}
                    {canSeeCost && <TableHead className="text-right">มูลค่าทุนรวม</TableHead>}
                    <TableHead data-narrow="hide" className="text-right">มูลค่าขายรวม</TableHead>
                    <TableHead className="text-center">สถานะสต็อก</TableHead>
                  </TableRow>
                </TableHeader>

                <TableBody className="divide-y divide-slate-100">
                  {paginatedInventoryItems.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={canSeeCost ? 9 : 7} className="tbl-empty">
                        ไม่พบรายการสินค้าคงคลังที่ตรงกับเงื่อนไข
                      </TableCell>
                    </TableRow>
                  ) : (
                    paginatedInventoryItems.map((item, idx) => {
                      const itemIndex = (currentPage - 1) * pageSize + idx + 1;
                      const isUnknownSupplier = item.supplierName === 'ไม่ระบุผู้จำหน่าย';
                      return (
                        <tr key={item.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="text-center doc-no whitespace-nowrap font-medium text-muted-foreground">{itemIndex}</td>
                          <td data-mid="hide" className="doc-no whitespace-nowrap text-muted-foreground">
                            {item.sku}
                          </td>
                          <td className="font-medium text-fg min-w-36 xl:min-w-52">
                            <Link
                              href={`/inventory?product=${encodeURIComponent(item.id)}&open=card`}
                              className="line-clamp-2 break-words hover:text-info hover:underline"
                              title={`คลิกเพื่อเปิดดูสต็อกการ์ด: ${item.name}`}
                            >
                              {item.name}
                            </Link>
                          </td>
                          <td className={`max-w-38 ${isUnknownSupplier ? 'text-subtle' : 'text-fg'}`}>
                            <span className="line-clamp-2 break-words" title={item.supplierName}>
                              {item.supplierName}
                            </span>
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap font-medium text-fg">
                            {item.stock.toLocaleString()}{' '}
                            <span className="text-sub font-normal text-muted-foreground">{item.unitName}</span>
                          </td>
                          {canSeeCost && (
                            <td data-narrow="hide" className="text-right tabular-nums whitespace-nowrap text-fg">
                              {formatCurrency(item.costPrice)}
                            </td>
                          )}
                          {canSeeCost && (
                            <td className="text-right tabular-nums whitespace-nowrap font-medium text-fg">
                              {formatCurrency(item.totalCostValue)}
                            </td>
                          )}
                          <td data-narrow="hide" className="text-right tabular-nums whitespace-nowrap font-medium">
                            {formatCurrency(item.totalRetailValue)}
                          </td>
                          <td className="text-center whitespace-nowrap">
                            {item.isDeadstock ? (
                              <StatusChip tone="danger">
                                ขายช้า ({item.daysSinceLastSale === 999 ? 'ไม่เคยขาย' : `${item.daysSinceLastSale} วัน`})
                              </StatusChip>
                            ) : item.isLowStock ? (
                              <StatusChip tone="warning">สต็อกต่ำ</StatusChip>
                            ) : (
                              <StatusChip tone="success">ปกติ</StatusChip>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </TableBody>

                {paginatedInventoryItems.length > 0 && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50/90 font-semibold">
                    <tr>
                      <td className="text-center text-muted-foreground">-</td>
                      <td data-mid="hide" className="text-muted-foreground">-</td>
                      <td className="text-fg">รวมตามเงื่อนไข ({inventoryReport.total.toLocaleString()} รายการ)</td>
                      <td className="text-muted-foreground">-</td>
                      <td className="text-right tabular-nums text-fg">{invTotals.stock.toLocaleString()} หน่วย</td>
                      {canSeeCost && <td data-narrow="hide" className="text-right text-muted-foreground">-</td>}
                      {canSeeCost && <td className="text-right tabular-nums text-fg">{formatCurrency(invTotals.costValue)}</td>}
                      <td data-narrow="hide" className="text-right tabular-nums text-fg">{formatCurrency(invTotals.retailValue)}</td>
                      <td className="text-center text-muted-foreground">-</td>
                    </tr>
                  </tfoot>
                )}
              </Table>
            </div>

            <ReportPagination
              totalItems={inventoryReport.total}
              currentPage={currentPage}
              pageSize={pageSize}
              onPageChange={setCurrentPage}
              onPageSizeChange={setPageSize}
              unitLabel="รายการ"
            />
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════════
          REPORT 4: PAYMENT CHANNELS, BANK TRANSFERS & SHIFT RECONCILIATION
      ══════════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'payments' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Coins className="w-4 h-4" />
                </div>
                <span
                  className="stat-tile-label"
                  title="เงินที่ได้รับจริง: เงินสด + QR/โอน + บัตร หักคืนเงิน รวมรับชำระหนี้ (ไม่รวมขายเชื่อที่ยังไม่ได้รับเงิน)"
                >
                  เงินรับจริง (รวมรับชำระหนี้):
                </span>
              </div>
              <span className="stat-tile-value">{formatCurrency(paymentsShiftsReport.totalCollected)}</span>
            </div>

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Coins className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">เงินสด (Cash):</span>
              </div>
              <span className="stat-tile-value">
                {formatCurrency(paymentsShiftsReport.channels.find((c) => c.method === 'CASH')?.totalAmount || 0)}
              </span>
            </div>

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Landmark className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">QR / โอนเงินรวม:</span>
              </div>
              <span className="stat-tile-value">
                {formatCurrency(paymentsShiftsReport.channels.find((c) => c.method === 'QR_PROMPTPAY')?.totalAmount || 0)}
              </span>
            </div>

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">ผลต่างปิดกะสะสม:</span>
              </div>
              <span className={`stat-tile-value${paymentsShiftsReport.shifts.totalCashDiscrepancy < 0 ? ' is-danger' : ''}`}>
                {paymentsShiftsReport.shifts.totalCashDiscrepancy > 0
                  ? `+${formatCurrency(paymentsShiftsReport.shifts.totalCashDiscrepancy)}`
                  : formatCurrency(paymentsShiftsReport.shifts.totalCashDiscrepancy)}
              </span>
            </div>
          </div>

          <div className="text-xs text-slate-500 flex flex-wrap gap-x-4 gap-y-1 px-1">
            <span>
              ยอดขายรับเงินแล้ว (สุทธิหลังคืนเงิน):{' '}
              <b className="tabular-nums text-slate-700">{formatCurrency(paymentsShiftsReport.salesCollected)}</b>
            </span>
            <span>
              รับชำระหนี้ลูกค้า: <b className="tabular-nums text-slate-700">{formatCurrency(paymentsShiftsReport.debtReceived)}</b>
            </span>
            <span>
              ขายเชื่อ (ยังไม่ได้รับเงิน ไม่นับเป็นเงินรับ):{' '}
              <b className="tabular-nums text-amber-700">{formatCurrency(paymentsShiftsReport.creditSales)}</b>
            </span>
            <span>
              สถิติปิดกะในช่วงนี้: <b className="tabular-nums text-slate-700">{paymentsShiftsReport.shifts.totalShiftsCount} กะ</b> (เงินตรง{' '}
              {paymentsShiftsReport.shifts.balancedShifts} · ขาด {paymentsShiftsReport.shifts.shortShifts} · เกิน{' '}
              {paymentsShiftsReport.shifts.overShifts})
            </span>
          </div>

          {/* Table 1: Payment Methods Summary */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 bg-slate-50/50 flex justify-between items-center gap-2">
              <span className="font-bold text-sm text-slate-900">สรุปยอดตามช่องทางรับชำระเงิน</span>
              <span className="text-xs text-slate-500 tabular-nums">กระทบยอดเงินสดและเงินโอนเข้าบัญชี</span>
            </div>
            <div className="overflow-x-auto">
              <Table className="max-xl:[&_th:first-child]:hidden max-xl:[&_td:first-child:not([colspan])]:hidden">
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-center w-10">ลำดับ</TableHead>
                    <TableHead className="text-left">ช่องทางการชำระเงิน</TableHead>
                    <TableHead className="text-center">จำนวนรายการ</TableHead>
                    <TableHead className="text-right">ยอดเงินรวม</TableHead>
                    <TableHead className="text-center">สัดส่วนยอดขาย</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y divide-slate-100">
                  {paymentsShiftsReport.channels.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="tbl-empty">
                        ไม่มีรายการรับชำระเงินในช่วงเวลาที่เลือก
                      </TableCell>
                    </TableRow>
                  ) : (
                    paymentsShiftsReport.channels.map((c, i) => (
                      <TableRow key={c.method} className="hover:bg-slate-50">
                        <td className="text-center doc-no whitespace-nowrap font-medium text-muted-foreground">{i + 1}</td>
                        <td className="font-medium text-fg">{c.label}</td>
                        <td className="text-center doc-no whitespace-nowrap text-fg">{c.orderCount} ครั้ง</td>
                        <td className="text-right tabular-nums whitespace-nowrap font-medium text-fg">
                          {formatCurrency(c.totalAmount)}
                        </td>
                        <td className="text-center">
                          <span className="tabular-nums text-muted-foreground">{c.percentage}%</span>
                        </td>
                      </TableRow>
                    ))
                  )}
                </TableBody>
                {paymentsShiftsReport.channels.length > 0 && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50/90 font-semibold">
                    <tr>
                      <td className="text-center text-muted-foreground">-</td>
                      <td className="text-fg">รวมเงินรับจริงเข้ากิจการ (รวมรับชำระหนี้ ไม่รวมขายเชื่อ)</td>
                      <td className="text-center text-muted-foreground">-</td>
                      <td className="text-right tabular-nums text-ok">{formatCurrency(paymentsShiftsReport.totalCollected)}</td>
                      <td className="text-center text-muted-foreground">-</td>
                    </tr>
                  </tfoot>
                )}
              </Table>
            </div>
          </div>

          {/* Table 2: Per-Bank QR / Transfer Breakdown */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden" data-testid="payments-bank-breakdown">
            <div className="p-3.5 border-b border-slate-100 bg-slate-50/50 flex flex-wrap justify-between items-center gap-2">
              <div>
                <span className="font-bold text-sm text-slate-900 flex items-center gap-1.5">
                  <Landmark className="w-4 h-4 text-indigo-600" />
                  <span>สรุปยอดเงินโอนและ QR แยกตามบัญชีธนาคารที่รับเงิน</span>
                </span>
                <p className="text-xs text-slate-500 mt-0.5">
                  รวมเงินโอนจากการขายหน้าร้านและโอนรับชำระหนี้ลูกค้า เพื่อใช้ตรวจกับรายการเดินบัญชีธนาคาร (Statement)
                </p>
              </div>
              <Link href="/accounts" className="text-xs font-semibold text-indigo-600 hover:underline print:hidden">
                จัดการบัญชีธนาคาร &gt;
              </Link>
            </div>
            <div className="overflow-x-auto">
              <Table className="max-xl:[&_th:first-child]:hidden max-xl:[&_td:first-child:not([colspan])]:hidden">
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-center w-10">ลำดับ</TableHead>
                    <TableHead className="text-left">บัญชีธนาคารที่รับเงิน</TableHead>
                    <TableHead className="text-center">จำนวนครั้ง</TableHead>
                    <TableHead className="text-right">โอนจากการขาย</TableHead>
                    <TableHead data-narrow="hide" className="text-right">โอนรับชำระหนี้</TableHead>
                    <TableHead data-narrow="hide" className="text-right">หักโอนคืนเงิน</TableHead>
                    <TableHead className="text-right">ยอดเข้าบัญชีสุทธิ</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y divide-slate-100">
                  {paymentDetails.transferAccounts.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="tbl-empty">
                        ไม่มีรายการโอนเงินเข้าบัญชีธนาคารในช่วงเวลาที่เลือก
                      </TableCell>
                    </TableRow>
                  ) : (
                    paymentDetails.transferAccounts.map((acc, idx) => (
                      <TableRow key={acc.bankAccountId || `unknown-${idx}`} className="hover:bg-slate-50">
                        <td className="text-center doc-no whitespace-nowrap font-medium text-muted-foreground">{idx + 1}</td>
                        <td className="font-medium text-fg">
                          <div>{acc.bankName}</div>
                          {acc.accountName && <div className="text-sub text-muted-foreground">{acc.accountName}</div>}
                        </td>
                        <td className="text-center doc-no whitespace-nowrap text-fg">{acc.txCount} ครั้ง</td>
                        <td className="text-right tabular-nums whitespace-nowrap text-fg">{formatCurrency(acc.salesAmount)}</td>
                        <td data-narrow="hide" className="text-right tabular-nums whitespace-nowrap text-fg">
                          {acc.debtAmount > 0 ? formatCurrency(acc.debtAmount) : '-'}
                        </td>
                        <td data-narrow="hide" className="text-right tabular-nums whitespace-nowrap text-danger">
                          {acc.refundAmount > 0 ? `-${formatCurrency(acc.refundAmount)}` : '-'}
                        </td>
                        <td className="text-right tabular-nums whitespace-nowrap font-medium text-ok">
                          {formatCurrency(acc.netTotal)}
                        </td>
                      </TableRow>
                    ))
                  )}
                </TableBody>
                {paymentDetails.transferAccounts.length > 0 && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50/90 font-semibold">
                    <tr>
                      <td className="text-center text-muted-foreground">-</td>
                      <td className="text-fg">รวมเงินโอนเข้าทุกบัญชีธนาคาร</td>
                      <td className="text-center tabular-nums text-fg">
                        {paymentDetails.transferAccounts.reduce((s, a) => s + a.txCount, 0)} ครั้ง
                      </td>
                      <td className="text-right tabular-nums text-fg">
                        {formatCurrency(paymentDetails.transferAccounts.reduce((s, a) => s + a.salesAmount, 0))}
                      </td>
                      <td data-narrow="hide" className="text-right tabular-nums text-fg">
                        {formatCurrency(paymentDetails.transferAccounts.reduce((s, a) => s + a.debtAmount, 0))}
                      </td>
                      <td data-narrow="hide" className="text-right tabular-nums text-danger">
                        {paymentDetails.transferAccounts.some((a) => a.refundAmount > 0)
                          ? `-${formatCurrency(paymentDetails.transferAccounts.reduce((s, a) => s + a.refundAmount, 0))}`
                          : '-'}
                      </td>
                      <td className="text-right tabular-nums text-ok">{formatCurrency(paymentDetails.transferGrandTotal)}</td>
                    </tr>
                  </tfoot>
                )}
              </Table>
            </div>
          </div>

          {/* Table 2b: every transfer with its customer and receiving account (docs/transfer-receipts-report.md) */}
          <TransferReceiptsTable
            data={report?.transferReceipts ?? EMPTY_TRANSFER_RECEIPTS}
            rangeLabel={timeRange === 'custom' ? `${customStartDate || 'start'}_${customEndDate || 'end'}` : timeRange}
          />

          {/* Table 3: Per-Shift Cash Discrepancy Table */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden" data-testid="payments-shift-list">
            <div className="p-3.5 border-b border-slate-100 bg-slate-50/50 flex flex-wrap justify-between items-center gap-2">
              <div>
                <span className="font-bold text-sm text-slate-900">รายการกะการขายและกระทบยอดเงินสดในลิ้นชัก</span>
                <p className="text-xs text-slate-500 mt-0.5">ตรวจสอบเงินสดตามระบบเทียบกับเงินนับจริงตอนปิดกะของแคชเชียร์แต่ละกะ</p>
              </div>
              <Link href="/shifts" className="text-xs font-semibold text-indigo-600 hover:underline print:hidden">
                ไปหน้ากะการขายทั้งหมด &gt;
              </Link>
            </div>
            <div className="overflow-x-auto">
              <Table className="max-xl:[&_th:first-child]:hidden max-xl:[&_td:first-child:not([colspan])]:hidden">
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-center w-10">ลำดับ</TableHead>
                    <TableHead className="text-left">เลขที่กะ</TableHead>
                    <TableHead className="text-left">แคชเชียร์</TableHead>
                    <TableHead data-narrow="hide" className="text-left">เวลาปิดกะ / เปิดกะ</TableHead>
                    <TableHead className="text-right">เงินสดตามระบบ</TableHead>
                    <TableHead className="text-right">นับจริงปิดกะ</TableHead>
                    <TableHead className="text-right">ผลต่าง</TableHead>
                    <TableHead className="text-center">สถานะ</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y divide-slate-100">
                  {paymentDetails.shiftList.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={8} className="tbl-empty">
                        ไม่มีข้อมูลกะการขายในช่วงเวลาที่เลือก
                      </TableCell>
                    </TableRow>
                  ) : (
                    paymentDetails.shiftList.map((sh, idx) => {
                      const isOpen = sh.status === 'OPEN';
                      const diff = sh.discrepancy ?? 0;
                      const isShort = !isOpen && diff <= -0.005;
                      const isOver = !isOpen && diff >= 0.005;
                      return (
                        <TableRow key={sh.id} className="hover:bg-slate-50">
                          <td className="text-center doc-no whitespace-nowrap font-medium text-muted-foreground">{idx + 1}</td>
                          <td className="doc-no whitespace-nowrap font-medium">
                            <Link href="/shifts" className="text-info hover:underline">
                              {sh.shiftNumber}
                            </Link>
                          </td>
                          <td className="font-medium text-fg">{sh.cashierName}</td>
                          <td data-narrow="hide" className="doc-no whitespace-nowrap text-muted-foreground">
                            {sh.closedAt ? formatListDateTime(sh.closedAt) : formatListDateTime(sh.openedAt)}
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap text-fg">{formatCurrency(sh.expectedCash)}</td>
                          <td className="text-right tabular-nums whitespace-nowrap text-fg">
                            {sh.actualCash !== null ? formatCurrency(sh.actualCash) : '-'}
                          </td>
                          <td
                            className={`text-right tabular-nums whitespace-nowrap font-medium ${
                              isShort ? 'text-danger' : isOver ? 'text-warn' : 'text-muted-foreground'
                            }`}
                          >
                            {isOpen
                              ? '-'
                              : diff > 0.005
                                ? `+${formatCurrency(diff)}`
                                : Math.abs(diff) < 0.005
                                  ? formatCurrency(0)
                                  : formatCurrency(diff)}
                          </td>
                          <td className="text-center whitespace-nowrap">
                            {isOpen ? (
                              <StatusChip tone="info">กำลังเปิดกะ</StatusChip>
                            ) : isShort ? (
                              <StatusChip tone="danger">เงินขาด</StatusChip>
                            ) : isOver ? (
                              <StatusChip tone="warning">เงินเกิน</StatusChip>
                            ) : (
                              <StatusChip tone="success">เงินตรง</StatusChip>
                            )}
                          </td>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════════
          REPORT 5: CUSTOMERS PURCHASES & DEBTS AGING
      ══════════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'customers' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Users className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">ลูกค้าทั้งหมด:</span>
              </div>
              <span className="stat-tile-value">
                {customerDebtsReport.customerCount} <span className="stat-tile-unit">คน</span>
              </span>
            </div>

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <TrendingUp className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">ยอดซื้อเฉลี่ย/คน:</span>
              </div>
              <span className="stat-tile-value">
                {formatCurrency(
                  customerDebtsReport.customerCount > 0
                    ? Math.round(customerDebtsReport.totalSpentAll / customerDebtsReport.customerCount)
                    : 0,
                )}
              </span>
            </div>

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Sparkles className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">ลูกค้ายอดซื้อสูงสุด:</span>
              </div>
              <span className="text-xs sm:text-sm font-semibold text-amber-700 truncate max-w-[175px]" title={customerDebtsReport.topCustomers[0]?.name}>
                {customerDebtsReport.topCustomers[0]?.name || '-'}
              </span>
            </div>

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Receipt className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">หนี้เงินเชื่อคงค้าง:</span>
              </div>
              <span className="stat-tile-value is-danger">{formatCurrency(customerDebtsReport.totalOutstandingDebt)}</span>
            </div>
          </div>

          {/* Table 1: Customer Purchases & Spending Report */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Users className="w-4 h-4 text-indigo-600" />
                <span className="font-bold text-sm text-slate-900">ตารางสรุปยอดซื้อและประวัติลูกค้าแต่ละราย</span>
                <span className="text-xs text-slate-500 print:hidden">คลิกชื่อสมาชิกเพื่อดูสินค้าและบิลที่ซื้อ</span>
              </div>
              <Link href="/customers" className="text-xs font-semibold text-indigo-600 hover:underline print:hidden">
                ไปหน้าทะเบียนสมาชิก &gt;
              </Link>
            </div>
            <div className="overflow-x-auto">
              <Table className="max-xl:[&_th:first-child]:hidden max-xl:[&_td:first-child:not([colspan])]:hidden">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-center w-10">ลำดับ</TableHead>
                    <TableHead data-mid="hide" className="text-left">รหัสสมาชิก</TableHead>
                    <TableHead className="text-left min-w-40 xl:min-w-48">ชื่อ-นามสกุลลูกค้า</TableHead>
                    <TableHead data-narrow="hide" className="text-left">เบอร์โทรศัพท์</TableHead>
                    <TableHead className="text-center">จำนวนบิล</TableHead>
                    <TableHead data-narrow="hide" className="text-right">ยอดซื้อเฉลี่ย/บิล</TableHead>
                    <TableHead className="text-right">ยอดซื้อสะสมรวม</TableHead>
                    <TableHead data-mid="hide" className="text-right">แต้มสะสม</TableHead>
                    <TableHead className="text-right">หนี้ค้างชำระ</TableHead>
                    <TableHead className="text-center">ซื้อล่าสุด</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="divide-y divide-slate-100">
                  {paginatedCustomers.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={10} className="tbl-empty">
                        ไม่พบข้อมูลประวัติยอดซื้อของลูกค้าที่ตรงกับเงื่อนไข
                      </TableCell>
                    </TableRow>
                  ) : (
                    paginatedCustomers.map((c, idx) => {
                      const itemIndex = (currentPage - 1) * pageSize + idx + 1;
                      const isRealMember = c.id && c.id !== 'GENERAL' && !c.id.startsWith('NAME_');
                      return (
                        <tr key={c.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="text-center doc-no whitespace-nowrap font-medium text-muted-foreground">{itemIndex}</td>
                          <td data-mid="hide" className="doc-no whitespace-nowrap text-muted-foreground">
                            {c.code}
                          </td>
                          <td className="font-medium text-fg min-w-40 xl:min-w-48">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {isRealMember ? (
                                <button
                                  type="button"
                                  onClick={() => setMemberDetail({ id: c.id, name: c.name })}
                                  className="line-clamp-2 break-words text-left text-indigo-700 hover:underline cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-indigo-500"
                                  title="ดูยอดซื้อ สินค้าที่ซื้อ และรายการบิลของสมาชิกรายนี้"
                                  data-testid="member-purchases-open"
                                >
                                  {c.name}
                                </button>
                              ) : (
                                <span className="line-clamp-2 break-words" title={c.name}>
                                  {c.name}
                                </span>
                              )}
                              {idx === 0 && currentPage === 1 && !serverSearch && customerSort === 'spent' && (
                                <StatusChip tone="warning">VIP #1</StatusChip>
                              )}
                            </div>
                          </td>
                          <td data-narrow="hide" className="doc-no whitespace-nowrap text-fg">
                            {c.phone}
                          </td>
                          <td className="text-center doc-no whitespace-nowrap font-medium text-fg">{c.orderCount} ครั้ง</td>
                          <td data-narrow="hide" className="text-right tabular-nums whitespace-nowrap text-fg">
                            {formatCurrency(c.averageTicket)}
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap font-medium">{formatCurrency(c.totalSpent)}</td>
                          <td data-mid="hide" className="text-right tabular-nums whitespace-nowrap font-medium text-warn">
                            {c.points.toLocaleString()} แต้ม
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap font-medium">
                            {c.outstandingDebt > 0 ? (
                              isRealMember ? (
                                <Link
                                  href={`/debts?customerId=${encodeURIComponent(c.id)}&customerName=${encodeURIComponent(c.name)}&status=unpaid`}
                                  className="text-danger hover:underline font-medium"
                                  title="คลิกเพื่อเปิดดูรายการหนี้ค้างชำระของลูกค้ารายนี้"
                                >
                                  {formatCurrency(c.outstandingDebt)}
                                </Link>
                              ) : (
                                <span className="text-danger font-medium">{formatCurrency(c.outstandingDebt)}</span>
                              )
                            ) : (
                              <span className="text-subtle">-</span>
                            )}
                          </td>
                          <td data-narrow="wrap" className="text-center doc-no whitespace-nowrap text-muted-foreground">
                            {c.lastOrderDate ? formatDate(c.lastOrderDate) : '-'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </TableBody>
                {paginatedCustomers.length > 0 && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50/90 font-semibold">
                    <tr>
                      <td className="text-center text-muted-foreground">-</td>
                      <td data-mid="hide" className="text-muted-foreground">-</td>
                      <td className="text-fg">รวมตามเงื่อนไข ({customerDebtsReport.total.toLocaleString()} ราย)</td>
                      <td data-narrow="hide" className="text-muted-foreground">-</td>
                      <td className="text-center tabular-nums text-fg">{custTotals.orders.toLocaleString()} ครั้ง</td>
                      <td data-narrow="hide" className="text-right text-muted-foreground">-</td>
                      <td className="text-right tabular-nums text-fg">{formatCurrency(custTotals.spent)}</td>
                      <td data-mid="hide" className="text-right tabular-nums text-warn">
                        {custTotals.points.toLocaleString()} แต้ม
                      </td>
                      <td className="text-right tabular-nums text-danger">{formatCurrency(custTotals.debt)}</td>
                      <td className="text-center text-muted-foreground">-</td>
                    </tr>
                  </tfoot>
                )}
              </Table>
            </div>

            <ReportPagination
              totalItems={customerDebtsReport.total}
              currentPage={currentPage}
              pageSize={pageSize}
              onPageChange={setCurrentPage}
              onPageSizeChange={setPageSize}
              unitLabel="คน"
            />
          </div>

          {/* Table 2: Debt Aging Buckets Table */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 bg-slate-50/50 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-sm text-slate-900">
                    ตารางวิเคราะห์อายุหนี้เงินเชื่อ — นับตามอายุบิล (วันนับจากวันที่ขาย)
                  </span>
                  <StatusChip tone="info">ยอดหนี้คงค้าง ณ ปัจจุบัน</StatusChip>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  ตารางนี้แสดงหนี้ค้างชำระทั้งหมดที่มีอยู่ขณะนี้ (ไม่เปลี่ยนตามตัวเลือกช่วงวันที่ด้านบน)
                </p>
              </div>
              <Link href="/debts?status=unpaid" className="text-xs font-semibold text-indigo-600 hover:underline print:hidden">
                ไปหน้าลูกหนี้ค้างชำระ &gt;
              </Link>
            </div>
            <Table className="max-xl:[&_th:first-child]:hidden max-xl:[&_td:first-child:not([colspan])]:hidden">
              <TableHeader>
                <TableRow>
                  <TableHead className="text-center w-10">ลำดับ</TableHead>
                  <TableHead className="text-left">ช่วงอายุบิล</TableHead>
                  <TableHead className="text-center">จำนวนบิล</TableHead>
                  <TableHead className="text-right">ยอดหนี้ค้างชำระ</TableHead>
                  <TableHead className="text-center">ระดับความเสี่ยง</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="divide-y divide-slate-100">
                {customerDebtsReport.agingBuckets.map((bucket, i) => (
                  <TableRow key={bucket.rangeDays || i} className="hover:bg-slate-50">
                    <td className="text-center doc-no whitespace-nowrap font-medium text-muted-foreground">{i + 1}</td>
                    <td className="font-medium text-fg">{bucket.bucketName}</td>
                    <td className="text-center doc-no whitespace-nowrap font-medium text-fg">{bucket.billCount} บิล</td>
                    <td className="text-right tabular-nums whitespace-nowrap font-medium">
                      <span className={bucket.totalAmount > 0 ? (i >= 2 ? 'text-danger' : 'text-fg') : 'text-subtle'}>
                        {formatCurrency(bucket.totalAmount)}
                      </span>
                    </td>
                    <td className="text-center">
                      <StatusChip tone={i === 0 ? 'success' : i === 1 ? 'info' : i === 2 ? 'warning' : 'danger'}>
                        {i === 0 ? 'หนี้ปกติ' : i === 1 ? 'ครบกำหนด' : i === 2 ? 'เริ่มค้าง' : 'เสี่ยงสูง/เกินกำหนด'}
                      </StatusChip>
                    </td>
                  </TableRow>
                ))}
              </TableBody>
              <tfoot className="border-t-2 border-slate-200 bg-slate-50/90 font-semibold">
                <tr>
                  <td className="text-center text-muted-foreground">-</td>
                  <td className="text-fg">รวมหนี้เงินเชื่อคงค้างทั้งหมด</td>
                  <td className="text-center tabular-nums text-fg">{customerDebtsReport.unpaidBillsCount} บิล</td>
                  <td className="text-right tabular-nums text-danger">{formatCurrency(customerDebtsReport.totalOutstandingDebt)}</td>
                  <td className="text-center text-muted-foreground">-</td>
                </tr>
              </tfoot>
            </Table>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════════
          REPORT 6: PURCHASES & SUPPLIER CLAIMS
      ══════════════════════════════════════════════════════════════════════════ */}
      {activeTab === 'purchases' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Truck className="w-4 h-4" />
                </div>
                <span className="stat-tile-label" title="มูลค่าสินค้าที่รับเข้าแล้วในช่วงเวลาที่เลือก (ตามวันที่รับของ)">
                  ยอดซื้อ (รับของแล้วในช่วงนี้):
                </span>
              </div>
              <span className="stat-tile-value">{formatCurrency(purchasesClaimsReport.totalPurchasesOverall)}</span>
            </div>

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Building2 className="w-4 h-4" />
                </div>
                <span className="stat-tile-label" title="ยอดค้างจ่ายสำหรับสินค้าที่รับแล้ว (ณ ปัจจุบัน)">
                  เจ้าหนี้ค้างจ่าย (AP):
                </span>
              </div>
              <span className="stat-tile-value">{formatCurrency(purchasesClaimsReport.totalRemainingPayable)}</span>
            </div>

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <PackageX className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">มูลค่าของเคลมในช่วงนี้:</span>
              </div>
              <span className="stat-tile-value is-danger">{formatCurrency(purchasesClaimsReport.totalClaimsCostOverall)}</span>
            </div>

            <div className="stat-tile">
              <div className="flex items-center gap-2">
                <div className="stat-tile-icon">
                  <Layers className="w-4 h-4" />
                </div>
                <span className="stat-tile-label">จำนวนชิ้นที่เคลม:</span>
              </div>
              <span className="stat-tile-value">
                {purchasesClaimsReport.supplierBreakdown.reduce((s, i) => s + i.claimPieces, 0)}{' '}
                <span className="stat-tile-unit">ชิ้น</span>
              </span>
            </div>
          </div>

          <div className="text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2 px-1">
            <span>
              สั่งซื้อแล้วยังรอรับของรวมปัจจุบัน:{' '}
              <b className="tabular-nums text-slate-700">{formatCurrency(purchasesClaimsReport.totalOrderedNotReceived)}</b>
            </span>
            <div className="flex items-center gap-3 print:hidden">
              <Link href="/purchase-orders" className="font-semibold text-indigo-600 hover:underline">
                ไปหน้าใบสั่งซื้อ (PO) &gt;
              </Link>
              <Link href="/payables" className="font-semibold text-indigo-600 hover:underline">
                ไปหน้าเจ้าหนี้การค้า &gt;
              </Link>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <Table className="max-xl:[&_th:first-child]:hidden max-xl:[&_td:first-child:not([colspan])]:hidden">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-center w-10">ลำดับ</TableHead>
                    <TableHead className="text-left min-w-44 xl:min-w-56">บริษัทผู้จำหน่าย</TableHead>
                    <TableHead className="text-center">PO ที่รับของ</TableHead>
                    <TableHead className="text-right">ยอดซื้อ (รับแล้วในช่วงนี้)</TableHead>
                    <TableHead data-narrow="hide" className="text-right">สั่งแล้วยังไม่รับ</TableHead>
                    <TableHead className="text-right">ค้างจ่าย (AP) ปัจจุบัน</TableHead>
                    <TableHead className="text-right">จำนวนเคลม</TableHead>
                    <TableHead className="text-right">มูลค่าเคลมรวม</TableHead>
                  </TableRow>
                </TableHeader>

                <TableBody className="divide-y divide-slate-100">
                  {filteredSuppliers.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={8} className="tbl-empty">
                        ไม่พบข้อมูลการสั่งซื้อบริษัทคู่ค้าที่ตรงกับเงื่อนไข
                      </TableCell>
                    </TableRow>
                  ) : (
                    paginatedSuppliers.map((supp, idx) => {
                      const itemIndex = (currentPage - 1) * pageSize + idx + 1;
                      const hasRealId = supp.supplierId && supp.supplierId !== 'UNKNOWN';
                      return (
                        <tr key={supp.supplierId} className="hover:bg-slate-50/70 transition-colors">
                          <td className="text-center doc-no whitespace-nowrap font-medium text-muted-foreground">{itemIndex}</td>
                          <td className="font-medium text-fg min-w-44 xl:min-w-56">
                            {hasRealId ? (
                              <Link
                                href={`/payables?supplierId=${encodeURIComponent(supp.supplierId)}`}
                                className="line-clamp-2 break-words hover:text-info hover:underline"
                                title="คลิกเพื่อเปิดดูบิลเจ้าหนี้ของผู้จำหน่ายรายนี้"
                              >
                                {supp.supplierName}
                              </Link>
                            ) : (
                              <span className="line-clamp-2 break-words text-subtle" title={supp.supplierName}>
                                {supp.supplierName}
                              </span>
                            )}
                          </td>
                          <td className="text-center doc-no whitespace-nowrap font-medium text-fg">{supp.poCount} ใบ</td>
                          <td className="text-right tabular-nums whitespace-nowrap font-medium text-fg">
                            {formatCurrency(supp.totalPurchaseAmount)}
                          </td>
                          <td data-narrow="hide" className="text-right tabular-nums whitespace-nowrap text-muted-foreground">
                            {formatCurrency(supp.orderedNotReceived)}
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap font-medium">
                            {supp.remainingPayable > 0 && hasRealId ? (
                              <Link
                                href={`/payables?supplierId=${encodeURIComponent(supp.supplierId)}`}
                                className="text-warn hover:underline"
                              >
                                {formatCurrency(supp.remainingPayable)}
                              </Link>
                            ) : (
                              <span className={supp.remainingPayable > 0 ? 'text-warn' : 'text-subtle'}>
                                {supp.remainingPayable > 0 ? formatCurrency(supp.remainingPayable) : '-'}
                              </span>
                            )}
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap font-medium">
                            {supp.claimPieces > 0 ? (
                              <Link href="/claim-inventory" className="text-danger hover:underline">
                                {supp.claimPieces} ชิ้น
                              </Link>
                            ) : (
                              <span className="text-subtle">-</span>
                            )}
                          </td>
                          <td className="text-right tabular-nums whitespace-nowrap font-medium">
                            {supp.claimCostTotal > 0 ? (
                              <span className="text-danger">{formatCurrency(supp.claimCostTotal)}</span>
                            ) : (
                              <span className="text-subtle">-</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </TableBody>

                {filteredSuppliers.length > 0 && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50/90 font-semibold">
                    <tr>
                      <td className="text-center text-muted-foreground">-</td>
                      <td className="text-fg">รวมทั้งหมด ({filteredSuppliers.length} บริษัท)</td>
                      <td className="text-center tabular-nums text-fg">{filteredPurchasesTotals.poCount} ใบ</td>
                      <td className="text-right tabular-nums text-fg">
                        {formatCurrency(filteredPurchasesTotals.totalPurchaseAmount)}
                      </td>
                      <td data-narrow="hide" className="text-right tabular-nums text-muted-foreground">
                        {formatCurrency(filteredPurchasesTotals.orderedNotReceived)}
                      </td>
                      <td className="text-right tabular-nums text-warn">
                        {formatCurrency(filteredPurchasesTotals.remainingPayable)}
                      </td>
                      <td className="text-right tabular-nums text-danger">{filteredPurchasesTotals.claimPieces} ชิ้น</td>
                      <td className="text-right tabular-nums text-danger">
                        {formatCurrency(filteredPurchasesTotals.claimCostTotal)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </Table>
            </div>

            <ReportPagination
              totalItems={filteredSuppliers.length}
              currentPage={currentPage}
              pageSize={pageSize}
              onPageChange={setCurrentPage}
              onPageSizeChange={setPageSize}
              unitLabel="บริษัท"
            />
          </div>
        </div>
      )}
      <MemberPurchasesDialog
        member={memberDetail}
        period={periodParams}
        periodLabel={timeRange === 'custom' ? `${customStartDate || '-'} ถึง ${customEndDate || '-'}` : activeRangeMeta.label}
        onClose={() => setMemberDetail(null)}
      />
    </div>
  );
}
