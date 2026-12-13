"use client";

import { useEffect, useState, useMemo } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/api";
import { pctChange } from "@/lib/mobile";
import { formatCurrency, formatListDateTime } from "@/lib/utils";
import { StatusChip } from "@/components/ui/status-chip";
import { Button } from "@/components/ui/button";
import {
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import {
  ShoppingCart,
  Users,
  Package,
  TrendingUp,
  TrendingDown,
  Minus,
  CreditCard,
  AlertTriangle,
  ChevronRight,
  Clock,
  Sparkles,
  RefreshCw,
  Smartphone,
  Coins,
  RotateCcw,
  Boxes,
} from "lucide-react";
import { fetchClaimRefundSummary } from "@/lib/claim-service";
import { CreditCustomersDialog, type CreditSummary } from "@/components/dashboard/CreditCustomersDialog";
import { ObligationPanels, type Obligations, type OverdueDebtor } from "@/components/dashboard/ObligationPanels";
import { bangkokDate, bangkokParts, bangkokStartOfDay, DAY_MS } from "@shared/bangkok-date";
import { orderCustomerName } from "@/lib/order-customer";
import { PageTitleIcon } from "@/components/layout/NavIcon";

const COLORS = ["#2563eb", "#0ea5e9", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6", "#64748b"];

type DashboardRange = "today" | "7days" | "30days" | "month" | "all";

const RANGE_TABS: { id: DashboardRange; label: string; compareLabel: string }[] = [
  { id: "today", label: "วันนี้", compareLabel: "เทียบเมื่อวาน" },
  { id: "7days", label: "7 วันล่าสุด", compareLabel: "เทียบ 7 วันก่อน" },
  { id: "30days", label: "30 วัน", compareLabel: "เทียบ 30 วันก่อน" },
  { id: "month", label: "เดือนนี้", compareLabel: "เทียบเดือนก่อน" },
  { id: "all", label: "ทั้งหมด", compareLabel: "" },
];

/** Thai short label for a Bangkok day key (YYYY-MM-DD) or month key (YYYY-MM). */
function bucketLabel(key: string) {
  if (/^\d{4}-\d{2}$/.test(key)) {
    return new Date(`${key}-01T00:00:00Z`).toLocaleDateString("th-TH", { month: "short", year: "2-digit", timeZone: "UTC" });
  }
  return new Date(`${key}T00:00:00Z`).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "UTC" });
}

type Num = number | string | null | undefined;

interface DashboardOrder {
  id?: string;
  orderNumber?: string;
  status?: string;
  payments?: Array<{ method: string }>;
  customerName?: string | null;
  customer?: string | { name?: string } | null;
  createdAt: string;
  totalAmount?: number;
  total?: number;
  itemCount?: number;
  items?: unknown[];
}

interface DashboardReport {
  canViewCost?: boolean;
  period?: { bucket?: "day" | "month" };
  sales?: {
    voidedAmount?: Num;
    returnsAmount?: Num;
    billsInclVat?: Num;
    netSales?: Num;
    cogs?: Num;
    grossProfit?: Num;
    grossProfitInclVat?: Num;
    completedCount?: Num;
    voidedCount?: Num;
    returnCount?: Num;
    unitsSoldNet?: Num;
    averageBasket?: Num;
  };
  previous?: {
    netSales?: Num;
    completedCount?: Num;
    averageBasket?: Num;
    returnsAmount?: Num;
    grossProfit?: Num;
  } | null;
  payments?: { cash?: Num; qrTransfer?: Num; credit?: Num; card?: Num; other?: Num };
  inventory?: {
    lowStockCount?: Num;
    outOfStockCount?: Num;
    lowStockThreshold?: Num;
    totalProducts?: Num;
    stockCostValue?: Num;
    stockRetailValue?: Num;
  };
  receivables?: { totalPending?: Num };
  totalCustomers?: Num;
  timeline?: Array<{ date: string; sales?: Num; voided?: Num; returns?: Num; netSales?: Num; orders?: Num }>;
  hourly?: Array<{ hour: number; sales: number; returns: number; netSales: number; orders: number }> | null;
  topProducts?: Array<{ productId?: string; name: string; sku?: string; quantity?: Num; revenue?: Num }>;
  recentOrders?: DashboardOrder[];
}

function claimPeriodStart(range: DashboardRange, now: number): number | undefined {
  const today = bangkokStartOfDay(now);
  const { year, month } = bangkokParts(now);
  return range === "today"
    ? today
    : range === "7days"
      ? today - 6 * DAY_MS
      : range === "30days"
        ? today - 29 * DAY_MS
        : range === "month"
          ? bangkokDate(year, month, 1)
          : undefined;
}

function DeltaPill({ current, previous, compareLabel }: { current: number; previous: number | undefined; compareLabel: string }) {
  if (previous === undefined || !compareLabel) return null;
  const pct = pctChange(current, previous);
  const up = pct !== null && pct > 0;
  const down = pct !== null && pct < 0;
  const Icon = up ? TrendingUp : down ? TrendingDown : Minus;
  const text = pct === null ? (current > 0 ? "ใหม่" : "0%") : `${pct > 0 ? "+" : ""}${pct.toLocaleString("th-TH")}%`;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
        up
          ? "bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200"
          : down
            ? "bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200"
            : "bg-slate-100 text-slate-600"
      }`}
      title={`${compareLabel}: ${formatCurrency(previous)}`}
    >
      {pct !== null && <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />}
      <span>{text}</span>
      <span className="font-normal opacity-80 hidden sm:inline">{compareLabel}</span>
    </span>
  );
}

export default function DashboardPage() {
  const [timeFilter, setTimeFilter] = useState<DashboardRange>("today");
  const [loading, setLoading] = useState(true);
  const [dash, setDash] = useState<DashboardReport | null>(null);
  const [claimRefunds, setClaimRefunds] = useState<{ count: number; amount: number }>({ count: 0, amount: 0 });
  const [credit, setCredit] = useState<CreditSummary | null>(null);
  const [creditOpen, setCreditOpen] = useState(false);
  const [creditOverdueOnly, setCreditOverdueOnly] = useState(false);
  const [obligations, setObligations] = useState<Obligations | null>(null);
  const [overdueDebtors, setOverdueDebtors] = useState<OverdueDebtor[] | null>(null);

  const fetchDashboard = async (range: DashboardRange) => {
    try {
      const [dashRes, claimsRes, creditRes, oblRes, debtorsRes] = await Promise.allSettled([
        apiFetch<DashboardReport>(`/reports/dashboard?range=${range}&compare=1`),
        fetchClaimRefundSummary(claimPeriodStart(range, Date.now())),
        apiFetch<CreditSummary>("/debts/credit-summary"),
        apiFetch<Obligations>("/dashboard/obligations"),
        apiFetch<{ data: OverdueDebtor[] }>("/debts/owing-customers?overdue=1&limit=20"),
      ]);
      if (oblRes.status === "fulfilled") setObligations(oblRes.value);
      if (debtorsRes.status === "fulfilled") setOverdueDebtors(debtorsRes.value.data || []);
      else setOverdueDebtors([]);
      if (dashRes.status === "fulfilled") setDash(dashRes.value);
      else setDash(null);
      if (claimsRes.status === "fulfilled") setClaimRefunds(claimsRes.value);
      if (creditRes.status === "fulfilled") setCredit(creditRes.value);
    } finally {
      setLoading(false);
    }
  };

  const loadDashboardData = async (range: DashboardRange = timeFilter) => {
    setLoading(true);
    await fetchDashboard(range);
  };

  const changeTimeFilter = (range: DashboardRange) => {
    if (range !== timeFilter) setLoading(true);
    setTimeFilter(range);
  };

  useEffect(() => {
    const run = async () => {
      await fetchDashboard(timeFilter);
    };
    void run();
  }, [timeFilter]);

  const canSeeCost = dash?.canViewCost !== false;
  const activeMeta = RANGE_TABS.find((t) => t.id === timeFilter) || RANGE_TABS[0];

  const kpi = useMemo(() => {
    const s: NonNullable<DashboardReport["sales"]> = dash?.sales || {};
    const pay: NonNullable<DashboardReport["payments"]> = dash?.payments || {};
    const inv: NonNullable<DashboardReport["inventory"]> = dash?.inventory || {};

    const voidedAmount = Number(s.voidedAmount || 0);
    const returnsAmount = Number(s.returnsAmount || 0);
    const completedRevenue = Number(s.billsInclVat || 0);
    const grossSales = completedRevenue + voidedAmount;
    const totalRefunds = voidedAmount + returnsAmount;
    const netRevenue = Number(s.netSales || 0);
    const cogs = Number(s.cogs || 0);
    const grossProfit = Number(s.grossProfitInclVat ?? (netRevenue - cogs));
    const profitMargin = netRevenue > 0 ? Math.round((grossProfit / netRevenue) * 1000) / 10 : 0;
    const completedOrdersCount = Number(s.completedCount || 0);
    const voidedOrdersCount = Number(s.voidedCount || 0);

    return {
      grossSales,
      completedRevenue,
      voidedAmount,
      returnsAmount,
      returnCount: Number(s.returnCount || 0),
      claimRefundAmount: claimRefunds.amount,
      claimRefundCount: claimRefunds.count,
      totalRefunds,
      netRevenue,
      cogs,
      grossProfit,
      profitMargin,
      totalOrdersCount: completedOrdersCount + voidedOrdersCount,
      completedOrdersCount,
      voidedOrdersCount,
      totalUnitsSold: Number(s.unitsSoldNet || 0),
      averageBasket: Number(s.averageBasket || 0),
      cashSales: Number(pay.cash || 0),
      qrSales: Number(pay.qrTransfer || 0),
      creditSales: Number(pay.credit || 0),
      cardSales: Number(pay.card || 0),
      otherSales: Number(pay.other || 0),
      lowStockCount: Number(inv.lowStockCount || 0),
      outOfStockCount: Number(inv.outOfStockCount || 0),
      lowStockThreshold: Number(inv.lowStockThreshold ?? 5),
      totalProductsCount: Number(inv.totalProducts || 0),
      totalInventoryValue: Number(inv.stockCostValue || 0),
      totalInventoryRetailValue: Number(inv.stockRetailValue || 0),
      totalCustomers: Number(dash?.totalCustomers || 0),
    };
  }, [dash, claimRefunds]);

  const prevNetSales = dash?.previous ? Number(dash.previous.netSales || 0) : undefined;
  const prevGrossProfit = dash?.previous ? Number(dash.previous.grossProfit || 0) : undefined;
  const prevOrders = dash?.previous ? Number(dash.previous.completedCount || 0) : undefined;

  // Smart Sales Chart Data: hourly bars on "today", daily/monthly bars on multi-day periods
  const chartModel = useMemo(() => {
    if (timeFilter === "today" && Array.isArray(dash?.hourly) && dash!.hourly!.length > 0) {
      const activeHours = dash!.hourly!.filter((h) => h.netSales !== 0 || h.returns !== 0 || h.orders > 0).map((h) => h.hour);
      const minH = Math.min(7, ...activeHours);
      const maxH = Math.max(21, ...activeHours);
      const rows = dash!.hourly!
        .filter((h) => h.hour >= minH && h.hour <= maxH)
        .map((h) => ({
          label: `${String(h.hour).padStart(2, "0")}:00`,
          fullLabel: `เวลา ${String(h.hour).padStart(2, "0")}:00 – ${String(h.hour).padStart(2, "0")}:59 น.`,
          netSales: Number(h.netSales || 0),
          refunds: Number(h.returns || 0),
          orders: Number(h.orders || 0),
        }));
      const best = rows.reduce((acc, r) => (r.netSales > acc.netSales ? r : acc), rows[0] || { label: "-", netSales: 0 });
      return {
        isHourly: true,
        title: "กราฟยอดขายรายชั่วโมง (วันนี้)",
        badge: best.netSales > 0 ? `ขายดีสุด ${best.label} น. (${formatCurrency(best.netSales)})` : "ยังไม่มีรายการขายวันนี้",
        hasRefunds: rows.some((r) => r.refunds > 0),
        rows,
      };
    }

    const rows = (dash?.timeline || []).map((t) => ({
      label: bucketLabel(t.date),
      fullLabel: bucketLabel(t.date),
      netSales: Number(t.netSales || 0),
      refunds: Number(t.returns || 0) + Number(t.voided || 0),
      orders: Number(t.orders || 0),
    }));
    const activeCount = Math.max(1, rows.length);
    const avgPerBucket = kpi.netRevenue > 0 ? kpi.netRevenue / activeCount : 0;
    const isMonthly = dash?.period?.bucket === "month";
    return {
      isHourly: false,
      title: isMonthly ? "กราฟยอดขายรายเดือน" : "กราฟยอดขายรายวัน",
      badge: `เฉลี่ย ${formatCurrency(avgPerBucket)} / ${isMonthly ? "เดือน" : "วัน"}`,
      hasRefunds: rows.some((r) => r.refunds > 0),
      rows,
    };
  }, [dash, timeFilter, kpi.netRevenue]);

  const paymentRows = useMemo(() => {
    const items = [
      { name: "เงินสด", value: kpi.cashSales, color: "#10b981" },
      { name: "โอน / QR พร้อมเพย์", value: kpi.qrSales, color: "#0ea5e9" },
      { name: "ขายเชื่อ (ค้างชำระ)", value: kpi.creditSales, color: "#f59e0b" },
      { name: "บัตรเครดิต / เดบิต", value: kpi.cardSales, color: "#8b5cf6", optional: true },
      { name: "อื่นๆ / ใบลดหนี้", value: kpi.otherSales, color: "#64748b", optional: true },
    ].filter((i) => !i.optional || i.value > 0);
    return items;
  }, [kpi]);

  const paymentChartData = useMemo(() => {
    const positive = paymentRows.filter((i) => i.value > 0);
    return positive.length > 0 ? positive : [{ name: "ไม่มีรายการ", value: 1, color: "#e2e8f0" }];
  }, [paymentRows]);

  const topProductsData = useMemo(() => {
    return (dash?.topProducts || []).map((p) => ({
      name: p.name,
      sku: p.sku,
      quantity: Number(p.quantity || 0),
      revenue: Number(p.revenue || 0),
    }));
  }, [dash]);

  const recentOrders: DashboardOrder[] = useMemo(() => dash?.recentOrders || [], [dash]);

  return (
    <div className="page-shell">
      {/* ─── 1. CLEAN COMPACT HEADER & PERIOD TOOLBAR ─── */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="min-w-0">
          <h1 className="page-title">
            <PageTitleIcon href="/dashboard" />
            <span>แดชบอร์ดภาพรวมร้าน</span>
          </h1>
          <p className="page-subtitle">สรุปยอดขาย กำไร ช่องทางรับเงิน และรายการสำคัญที่ต้องติดตาม</p>
        </div>

        <div className="flex flex-wrap items-center gap-btn">
          <div className="flex flex-wrap items-center gap-btn rounded-xl border border-slate-200 bg-white p-1 shadow-2xs" role="group" aria-label="ช่วงเวลาแดชบอร์ด">
            {RANGE_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={timeFilter === tab.id}
                onClick={() => changeTimeFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  timeFilter === tab.id
                    ? "bg-indigo-600 text-white shadow-2xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => loadDashboardData()}
            className="gap-1.5 cursor-pointer"
            title="รีเฟรชข้อมูลแดชบอร์ด"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>รีเฟรช</span>
          </Button>
          <Link
            href="/m"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
            title="สรุปยอดขาย สต็อก ราคา และบิล สำหรับหน้าจอมือถือ"
          >
            <Smartphone className="h-3.5 w-3.5" />
            <span>มุมมองมือถือ</span>
          </Link>
        </div>
      </div>

      {/* ─── 2. HERO SUMMARY NUMBERS (3 BIG CLEAR CARDS) ─── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {/* Hero 1: Net Revenue */}
        <div className="rounded-2xl border border-indigo-200 bg-white p-4 shadow-2xs flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 border border-indigo-100">
                <TrendingUp className="h-4 w-4" />
              </span>
              <span>{kpi.netRevenue < 0 ? "ยอดคืนสุทธิเกินขาย" : "รายได้สุทธิ"}</span>
            </span>
            <DeltaPill current={kpi.netRevenue} previous={prevNetSales} compareLabel={activeMeta.compareLabel} />
          </div>
          <div
            data-testid="flow-amount"
            className={`text-2xl sm:text-[30px] font-bold tabular-nums tracking-tight leading-tight ${
              kpi.netRevenue < 0 ? "text-rose-600" : "text-indigo-700"
            }`}
          >
            {formatCurrency(Math.abs(kpi.netRevenue))}
          </div>
          <div className="text-xs text-slate-500 flex flex-wrap items-center justify-between gap-1 border-t border-slate-100 pt-2">
            <span>ขายรวมก่อนหัก {formatCurrency(Math.max(0, kpi.grossSales))}</span>
            <Link href="/reports/sales" className="font-semibold text-indigo-600 hover:underline">
              ดูรายงานขาย &gt;
            </Link>
          </div>
        </div>

        {/* Hero 2: Gross Profit (or Gross Sales when user lacks VIEW_COST) */}
        <div className="rounded-2xl border border-emerald-200/90 bg-white p-4 shadow-2xs flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-100">
                <Coins className="h-4 w-4" />
              </span>
              <span>{canSeeCost ? (kpi.grossProfit < 0 ? "ขาดทุนขั้นต้น" : "กำไรขั้นต้น") : "ยอดขายรวมก่อนหัก"}</span>
            </span>
            {canSeeCost ? (
              <DeltaPill current={kpi.grossProfit} previous={prevGrossProfit} compareLabel={activeMeta.compareLabel} />
            ) : (
              <StatusChip tone="info">{kpi.totalOrdersCount.toLocaleString()} บิลทั้งหมด</StatusChip>
            )}
          </div>
          <div
            data-testid="flow-amount"
            className={`text-2xl sm:text-[30px] font-bold tabular-nums tracking-tight leading-tight ${
              canSeeCost && kpi.grossProfit < 0 ? "text-rose-600" : "text-emerald-700"
            }`}
          >
            {formatCurrency(Math.abs(canSeeCost ? kpi.grossProfit : kpi.grossSales))}
          </div>
          <div className="text-xs text-slate-500 flex flex-wrap items-center justify-between gap-1 border-t border-slate-100 pt-2">
            {canSeeCost ? (
              <>
                <span>ต้นทุนขาย {formatCurrency(Math.max(0, kpi.cogs))}</span>
                <span className="font-semibold text-emerald-700 tabular-nums">อัตรากำไร {kpi.profitMargin}%</span>
              </>
            ) : (
              <span>ขายออกสุทธิ {kpi.totalUnitsSold.toLocaleString()} ชิ้น</span>
            )}
          </div>
        </div>

        {/* Hero 3: Refunds & Voids */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700">
              <span className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border ${
                kpi.totalRefunds > 0 ? "bg-rose-50 text-rose-600 border-rose-100" : "bg-slate-50 text-slate-500 border-slate-200"
              }`}>
                <RotateCcw className="h-4 w-4" />
              </span>
              <span>ยอดคืนเงินและยกเลิก</span>
            </span>
            <StatusChip tone={kpi.totalRefunds > 0 ? "danger" : "neutral"}>
              ยกเลิก {kpi.voidedOrdersCount} · คืนของ {kpi.returnCount}
            </StatusChip>
          </div>
          <div
            data-testid="flow-amount"
            className={`text-2xl sm:text-[30px] font-bold tabular-nums tracking-tight leading-tight ${
              kpi.totalRefunds > 0 ? "text-rose-600" : "text-slate-800"
            }`}
          >
            {formatCurrency(kpi.totalRefunds)}
          </div>
          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-slate-100 pt-2">
            <span>ยกเลิกบิล {formatCurrency(kpi.voidedAmount)}</span>
            <span>· รับคืน {formatCurrency(kpi.returnsAmount)}</span>
            {kpi.claimRefundAmount > 0 && <span className="text-rose-700">· เคลมคืนเงิน {formatCurrency(kpi.claimRefundAmount)}</span>}
          </div>
        </div>
      </div>

      {/* ─── 3. PRIMARY CHARTS SECTION (ABOVE THE FOLD!) ─── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Left: Sales BarChart (Hourly for Today, Daily/Monthly for Ranges) */}
        <section className="lg:col-span-8 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 mb-3">
            <div>
              <h2 className="section-title flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-indigo-600 shrink-0" />
                <span>{chartModel.title}</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {chartModel.isHourly ? "ดูช่วงเวลาขายดีของวันนี้ในแต่ละชั่วโมง (เวลาไทย)" : "เปรียบเทียบยอดขายสุทธิในแต่ละช่วงเวลา"}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-700">
                <span className="h-2.5 w-2.5 rounded-xs bg-indigo-600" /> ยอดขายสุทธิ
              </span>
              {chartModel.hasRefunds && (
                <span className="inline-flex items-center gap-1.5 font-semibold text-rose-600">
                  <span className="h-2.5 w-2.5 rounded-xs bg-rose-500" /> คืน/ยกเลิก
                </span>
              )}
              <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-semibold text-slate-700 tabular-nums">
                {chartModel.badge}
              </span>
            </div>
          </div>

          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartModel.rows} margin={{ top: 8, right: 12, left: 4, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis
                  dataKey="label"
                  stroke="#64748b"
                  fontSize={12.5}
                  tickLine={false}
                  axisLine={{ stroke: "#e2e8f0" }}
                />
                <YAxis
                  stroke="#64748b"
                  fontSize={12.5}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(val) => (val >= 1000 ? `${(val / 1000).toFixed(val >= 10000 ? 0 : 1)}k` : String(val))}
                />
                <Tooltip
                  cursor={{ fill: "#f1f5f9" }}
                  content={({ active, payload }) => {
                    if (active && payload && payload.length) {
                      const item = payload[0].payload as { fullLabel: string; netSales: number; refunds: number; orders: number };
                      return (
                        <div className="rounded-xl border border-slate-700 bg-slate-900 p-3 text-xs text-white shadow-xl space-y-1 min-w-[180px]">
                          <p className="font-semibold text-slate-200 border-b border-slate-700 pb-1">{item.fullLabel}</p>
                          <div className="flex justify-between gap-4 tabular-nums font-semibold text-sky-300">
                            <span>ยอดขายสุทธิ</span>
                            <span>{formatCurrency(item.netSales)}</span>
                          </div>
                          {item.refunds > 0 && (
                            <div className="flex justify-between gap-4 tabular-nums text-rose-300">
                              <span>คืน/ยกเลิก</span>
                              <span>{formatCurrency(item.refunds)}</span>
                            </div>
                          )}
                          <div className="flex justify-between gap-4 tabular-nums text-slate-300 pt-0.5 border-t border-slate-800">
                            <span>จำนวนบิลสำเร็จ</span>
                            <span>{item.orders.toLocaleString()} บิล</span>
                          </div>
                        </div>
                      );
                    }
                    return null;
                  }}
                />
                <Bar dataKey="netSales" name="ยอดขายสุทธิ" fill="#2563eb" radius={[5, 5, 0, 0]} maxBarSize={42} isAnimationActive={false} />
                {chartModel.hasRefunds && (
                  <Bar dataKey="refunds" name="คืน/ยกเลิก" fill="#f43f5e" radius={[5, 5, 0, 0]} maxBarSize={24} isAnimationActive={false} />
                )}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Right: Payment Channels Donut + Clear Breakdown */}
        <section className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs flex flex-col justify-between">
          <div className="border-b border-slate-100 pb-2.5 flex items-center justify-between gap-2">
            <h2 className="section-title flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-emerald-600 shrink-0" />
              <span>ช่องทางรับเงิน</span>
            </h2>
            <Link href="/reports/payments" className="text-xs font-semibold text-indigo-600 hover:underline">
              รายละเอียด &gt;
            </Link>
          </div>

          <div className="h-[164px] w-full flex items-center justify-center relative my-1">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={paymentChartData}
                  cx="50%"
                  cy="50%"
                  innerRadius={50}
                  outerRadius={74}
                  paddingAngle={3}
                  dataKey="value"
                  isAnimationActive={false}
                >
                  {paymentChartData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.color || COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(value) => [formatCurrency(Number(value)), "ยอดรับ"]}
                  contentStyle={{
                    backgroundColor: "#0f172a",
                    color: "#ffffff",
                    borderRadius: "10px",
                    fontSize: "12.5px",
                    border: "none",
                    padding: "6px 10px",
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center">
              <span className="text-xs text-slate-400 font-medium">{kpi.netRevenue < 0 ? "คืนสุทธิ" : "ยอดสุทธิ"}</span>
              <span className="text-sm font-bold text-slate-900 tabular-nums">{formatCurrency(Math.abs(kpi.netRevenue))}</span>
            </div>
          </div>

          <div className="space-y-2 border-t border-slate-100 pt-2.5">
            {paymentRows.map((p) => {
              const pct = kpi.netRevenue > 0 ? Math.max(0, Math.round((p.value / kpi.netRevenue) * 1000) / 10) : 0;
              return (
                <div key={p.name} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-2 font-medium text-slate-700">
                      <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: p.color }} />
                      <span>{p.name}</span>
                    </span>
                    <span className={`tabular-nums font-semibold ${p.value < 0 ? "text-rose-600" : "text-slate-900"}`}>
                      {p.value < 0 ? `คืนสุทธิ ${formatCurrency(Math.abs(p.value))}` : formatCurrency(p.value)}{" "}
                      <span className="font-normal text-slate-500">({pct}%)</span>
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full" style={{ width: `${Math.min(100, pct)}%`, backgroundColor: p.color }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* ─── 4. PRIMARY ACTION KPI CARDS (2 EQUAL CARDS: COMPLETED ORDERS & CREDIT DEBTORS) ─── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="kpi-cards">
        {/* Card 1: Completed Orders & Basket Size */}
        <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3.5 shadow-2xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-sky-50 text-sky-600 border border-sky-100 flex items-center justify-center shrink-0">
              <ShoppingCart className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-slate-500">ออเดอร์สำเร็จ</span>
                <DeltaPill current={kpi.completedOrdersCount} previous={prevOrders} compareLabel={activeMeta.compareLabel} />
              </div>
              <div className="text-xl sm:text-2xl font-bold text-slate-900 tabular-nums leading-tight mt-0.5">
                {kpi.completedOrdersCount.toLocaleString()} <span className="text-sm font-medium text-slate-500">บิล</span>
              </div>
            </div>
          </div>
          <div className="text-right shrink-0">
            <div className="text-xs text-slate-500">เฉลี่ยต่อบิล</div>
            <div className="text-base font-bold text-sky-700 tabular-nums">{formatCurrency(Math.max(0, kpi.averageBasket))}</div>
            <div className="text-xs text-slate-400 tabular-nums">{kpi.totalUnitsSold.toLocaleString()} ชิ้น</div>
          </div>
        </div>

        {/* Card 2: Credit Customers (opens CreditCustomersDialog on click / Enter) */}
        <button
          type="button"
          data-testid="credit-card"
          onClick={() => {
            setCreditOverdueOnly(false);
            setCreditOpen(true);
          }}
          className={`rounded-2xl border bg-white px-4 py-3.5 shadow-2xs flex items-center justify-between gap-3 text-left transition-colors group cursor-pointer outline-none focus-visible:ring-4 focus-visible:ring-amber-200 ${
            (credit?.overdueBillCount ?? 0) > 0 ? "border-rose-300 hover:border-rose-500" : "border-amber-200 hover:border-amber-400"
          }`}
          title="ดูรายชื่อลูกค้าที่ค้างชำระ"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-amber-50 text-amber-600 border border-amber-100 flex items-center justify-center shrink-0">
              <Users className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <span className="text-xs font-semibold text-slate-500 block group-hover:text-amber-800 whitespace-nowrap">
                ลูกค้าเงินเชื่อ
              </span>
              <span className="text-xl sm:text-2xl font-bold text-amber-700 tabular-nums leading-tight mt-0.5 block" data-testid="credit-total">
                {formatCurrency(credit?.totalOutstanding ?? 0)}
              </span>
            </div>
          </div>
          <div className="text-right text-xs text-slate-500 shrink-0 space-y-0.5">
            <div data-testid="credit-customers">
              <span className="font-semibold text-slate-800">{(credit?.customerCount ?? 0).toLocaleString()} ราย</span> · {(credit?.billCount ?? 0).toLocaleString()} บิล
            </div>
            {(credit?.overdueBillCount ?? 0) > 0 ? (
              <div className="font-semibold text-rose-600" data-testid="credit-overdue">
                เกินกำหนด {credit!.overdueCustomerCount} ราย {formatCurrency(credit!.overdueAmount)}
              </div>
            ) : (
              <div className="text-emerald-700 font-semibold">ไม่มีเกินกำหนด</div>
            )}
            <div className="font-semibold text-amber-800">ดูรายชื่อ &gt;</div>
          </div>
        </button>
      </div>

      {/* ─── 5. TOP 5 PRODUCTS & RECENT BILLS ─── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Top 5 Best Selling Products */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs flex flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3 mb-3">
            <div>
              <h2 className="section-title flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-amber-500 shrink-0" />
                <span>สินค้าขายดี 5 อันดับ</span>
              </h2>
              <p className="text-xs text-slate-500">เรียงตามยอดขายสุทธิในช่วงเวลาที่เลือก</p>
            </div>
            <Link href="/reports/bestsellers" className="text-xs font-semibold text-indigo-600 hover:underline flex items-center gap-0.5">
              <span>ดูอันดับทั้งหมด</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="space-y-3 flex-1">
            {topProductsData.length === 0 ? (
              <div className="py-10 text-center text-sm text-subtle bg-slate-50/70 rounded-xl">
                ยังไม่มีรายการขายสินค้าในช่วงเวลานี้
              </div>
            ) : (
              topProductsData.map((prod, idx) => {
                const maxRevenue = topProductsData[0]?.revenue || 1;
                const percent = Math.min(100, Math.round((prod.revenue / maxRevenue) * 100));
                return (
                  <div key={prod.sku || prod.name || idx} className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`h-6 w-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${
                            idx === 0
                              ? "bg-amber-100 text-amber-800"
                              : idx === 1
                                ? "bg-slate-200 text-slate-800"
                                : idx === 2
                                  ? "bg-orange-100 text-orange-800"
                                  : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <span className="truncate font-medium text-slate-900 text-sm" title={prod.name}>
                          {prod.name}
                        </span>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <span className="font-bold text-slate-900 text-sm">{formatCurrency(prod.revenue)}</span>
                        <span className="text-xs text-slate-500 ml-2">({prod.quantity.toLocaleString()} ชิ้น)</span>
                      </div>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-indigo-600" style={{ width: `${percent}%` }} />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Recent Bills (Customer -> Amount -> Date/Time first, matching bill-history-priority) */}
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs flex flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3 mb-3">
            <div>
              <h2 className="section-title flex items-center gap-2">
                <Clock className="h-4 w-4 text-sky-600 shrink-0" />
                <span>บิลขายล่าสุด</span>
              </h2>
              <p className="text-xs text-slate-500">รายการขายล่าสุดที่บันทึกเข้าระบบ</p>
            </div>
            <Link href="/orders" className="text-xs font-semibold text-indigo-600 hover:underline flex items-center gap-0.5">
              <span>ดูประวัติบิลทั้งหมด</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="space-y-2 flex-1">
            {recentOrders.length === 0 ? (
              <div className="py-10 text-center text-sm text-subtle bg-slate-50/70 rounded-xl">
                ยังไม่มีบิลขายในระบบ
              </div>
            ) : (
              recentOrders.map((ord, idx) => {
                const isVoid = ord.status === "VOIDED" || ord.status === "CANCELLED";
                const isCredit = Array.isArray(ord.payments) && ord.payments.some((p) => p.method === "CREDIT_DEBT");
                const custName = orderCustomerName(ord) || "ลูกค้าทั่วไป";
                return (
                  <div
                    key={ord.id || ord.orderNumber || idx}
                    className="px-3 py-2.5 rounded-xl border border-slate-100 bg-slate-50/60 hover:bg-slate-100/70 transition-colors flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-slate-900 text-sm truncate max-w-[240px]" title={custName}>
                          {custName}
                        </span>
                        <StatusChip tone={isVoid ? "danger" : isCredit ? "warning" : "success"}>
                          {isVoid ? "ยกเลิก" : isCredit ? "เงินเชื่อ" : "สำเร็จ"}
                        </StatusChip>
                      </div>
                      <div className="text-xs text-slate-500 flex items-center gap-2 flex-wrap">
                        <span>{formatListDateTime(ord.createdAt)} น.</span>
                        <span>·</span>
                        <span className="doc-no text-slate-400">{ord.orderNumber}</span>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className={`tabular-nums font-bold text-base block ${isVoid ? "text-slate-400 line-through" : "text-slate-900"}`}>
                        {formatCurrency(ord.totalAmount || ord.total || 0)}
                      </span>
                      <span className="text-xs text-slate-400">{ord.itemCount ?? ord.items?.length ?? 0} รายการ</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* ─── 6. STORE INVENTORY & MEMBER SNAPSHOT (4 CLEAN STAT TILES) ─── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
        <Link href="/products" className="stat-tile hover:border-slate-300 transition-colors">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <Package className="h-4 w-4" />
            </div>
            <span className="stat-tile-label">สินค้าที่เปิดขาย:</span>
          </div>
          <span className="stat-tile-value">
            {kpi.totalProductsCount.toLocaleString()} <span className="stat-tile-unit">รายการ</span>
          </span>
        </Link>

        <Link href="/reports/inventory" className="stat-tile hover:border-slate-300 transition-colors">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <Boxes className="h-4 w-4" />
            </div>
            <span className="stat-tile-label">{canSeeCost ? "มูลค่าสต็อก (ทุน):" : "มูลค่าสต็อก (ปลีก):"}</span>
          </div>
          <span className="stat-tile-value">
            {formatCurrency(canSeeCost ? kpi.totalInventoryValue : kpi.totalInventoryRetailValue)}
          </span>
        </Link>

        <Link href="/inventory" className="stat-tile hover:border-slate-300 transition-colors">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <span className="stat-tile-label">สต็อกใกล้หมด / หมด:</span>
          </div>
          <span className={`stat-tile-value ${kpi.lowStockCount + kpi.outOfStockCount > 0 ? "is-danger" : ""}`}>
            {(kpi.lowStockCount + kpi.outOfStockCount).toLocaleString()} <span className="stat-tile-unit">รายการ</span>
          </span>
        </Link>

        <Link href="/customers" className="stat-tile hover:border-slate-300 transition-colors">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <Users className="h-4 w-4" />
            </div>
            <span className="stat-tile-label">สมาชิกทั้งหมด:</span>
          </div>
          <span className="stat-tile-value">
            {kpi.totalCustomers.toLocaleString()} <span className="stat-tile-unit">คน</span>
          </span>
        </Link>
      </div>

      {/* ─── 7. FINANCIAL OBLIGATIONS TO FOLLOW UP (DEBTORS / CREDITORS / UPCOMING EXPENSES) ─── */}
      <ObligationPanels
        ob={obligations}
        debtors={overdueDebtors}
        onOpenDebtors={() => {
          setCreditOverdueOnly(true);
          setCreditOpen(true);
        }}
      />

      <CreditCustomersDialog
        open={creditOpen}
        onOpenChange={setCreditOpen}
        summary={credit}
        initialOverdueOnly={creditOverdueOnly}
      />
    </div>
  );
}
