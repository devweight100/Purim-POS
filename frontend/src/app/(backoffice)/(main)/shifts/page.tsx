'use client';

import { SearchableSelect } from '@/components/common/SearchableSelect';
import { useState, useEffect, useMemo } from 'react';
import { bangkokDayKey, DAY_MS } from '@shared/bangkok-date';
import Link from 'next/link';
import { History, Calendar, Search, Printer, Coins, CheckCircle2, AlertTriangle, RefreshCw, ShoppingCart, Eye, Radio } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { StatusChip } from '@/components/ui/status-chip';
import { formatCurrency } from '@/lib/utils';
import { useShiftStore } from '@/lib/store/shift-store';
import { ShiftSummaryData, ShiftSummaryPdfModal } from '@/components/pos/ShiftSummaryPdfModal';
import { ShiftDetailDialog } from '@/components/shifts/ShiftDetailDialog';
import { mapServerShiftToSummary } from '@/lib/shift-service';
import { LoadErrorState, errorMessage } from '@/components/common/LoadErrorState';
import { apiFetch } from '@/lib/api';
import { useAuthStore } from '@/lib/store/auth-store';
import { PageTitleIcon } from '@/components/layout/NavIcon';

function isShiftCurrentlyOpen(s: ShiftSummaryData): boolean {
  return !!s.isOpen || String(s.status || '').toUpperCase() === 'OPEN';
}

export default function ShiftsHistoryPage() {
  const [shifts, setShifts] = useState<ShiftSummaryData[]>([]);
  const [usersList, setUsersList] = useState<Array<{ id?: string; username?: string; fullName?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [userFilter, setUserFilter] = useState('ALL');
  const [dateFilter, setDateFilter] = useState<'ALL' | 'TODAY' | 'YESTERDAY' | '7DAYS' | '30DAYS' | 'CUSTOM'>('TODAY');
  const [customDate, setCustomDate] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'CLOSED' | 'BALANCED' | 'SHORT' | 'OVER'>('ALL');

  // Modal state for shift detail & reprinting shift summary slip
  const [selectedShiftDetail, setSelectedShiftDetail] = useState<ShiftSummaryData | null>(null);
  const [selectedShiftForSlip, setSelectedShiftForSlip] = useState<ShiftSummaryData | null>(null);
  const [isSlipModalOpen, setIsSlipModalOpen] = useState(false);

  const { currentShift, isShiftOpen } = useShiftStore();
  const [loadedAt, setLoadedAt] = useState(() => Date.now());

  const loadShifts = async () => {
    try {
      const res = await apiFetch('/shifts/history');
      const list = res?.data || (Array.isArray(res) ? res : []);
      setShifts(Array.isArray(list) ? list.map(mapServerShiftToSummary) : []);
      setLoadError(null);
    } catch (err) {
      setShifts([]);
      setLoadError(errorMessage(err, 'ติดต่อเซิร์ฟเวอร์ไม่ได้'));
    } finally {
      setLoadedAt(Date.now());
      setLoading(false);
    }
  };

  const fetchShifts = async () => {
    setLoading(true);
    await loadShifts();
  };

  useEffect(() => {
    const run = async () => {
      await loadShifts();
    };
    void run();
    useShiftStore.getState().fetchCurrentShift();
    const role = useAuthStore.getState().user?.role;
    if (role === 'ADMIN' || role === 'MANAGER') {
      apiFetch('/auth/users')
        .then((data) => {
          if (Array.isArray(data)) setUsersList(data);
        })
        .catch(() => {});
    }
  }, []);

  const uniqueCashiers = useMemo(() => {
    const list: Array<{ id: string; name: string; aliases: string[] }> = [];
    const seenNames = new Set<string>();

    usersList.forEach((u) => {
      const displayName = u.fullName || u.username;
      const aliases = [u.id, u.username, u.fullName].filter(Boolean).map((s) => String(s).toLowerCase());
      if (displayName && !seenNames.has(displayName.toLowerCase())) {
        seenNames.add(displayName.toLowerCase());
        list.push({ id: u.id || displayName, name: displayName, aliases });
      }
    });

    shifts.forEach((s) => {
      if (s.userName && !seenNames.has(s.userName.toLowerCase())) {
        seenNames.add(s.userName.toLowerCase());
        list.push({
          id: s.userId || s.userName,
          name: s.userName,
          aliases: [s.userId, s.userName].filter(Boolean).map((x) => String(x).toLowerCase()),
        });
      }
    });

    return list;
  }, [usersList, shifts]);

  const filteredShifts = useMemo(() => {
    const now = loadedAt;
    const today = bangkokDayKey(now);
    const yesterday = bangkokDayKey(now - DAY_MS);
    const sevenDaysAgo = bangkokDayKey(now - 6 * DAY_MS);
    const thirtyDaysAgo = bangkokDayKey(now - 29 * DAY_MS);

    return shifts.filter((s) => {
      if (userFilter !== 'ALL') {
        const selectedCashier = uniqueCashiers.find((c) => c.id === userFilter || c.name === userFilter);
        const shiftUserId = String(s.userId || '').toLowerCase();
        const shiftUserName = String(s.userName || '').toLowerCase();

        let isMatch = false;
        if (selectedCashier) {
          isMatch = selectedCashier.aliases.some(
            (alias) =>
              (shiftUserId && shiftUserId === alias) ||
              (shiftUserName && (shiftUserName === alias || shiftUserName.includes(alias) || alias.includes(shiftUserName))),
          );
        } else {
          const target = userFilter.toLowerCase();
          isMatch = shiftUserId === target || shiftUserName === target || shiftUserName.includes(target);
        }

        if (!isMatch) return false;
      }

      const openNow = isShiftCurrentlyOpen(s);
      const shiftDate = bangkokDayKey(openNow ? s.openedAt : s.closedAt || s.openedAt);

      if (dateFilter === 'TODAY' && shiftDate !== today && !openNow) return false;
      if (dateFilter === 'YESTERDAY' && shiftDate !== yesterday) return false;
      if (dateFilter === '7DAYS' && shiftDate < sevenDaysAgo) return false;
      if (dateFilter === '30DAYS' && shiftDate < thirtyDaysAgo) return false;
      if (dateFilter === 'CUSTOM' && customDate && shiftDate !== customDate) return false;

      const diff = s.actualCash - s.expectedCash;
      if (statusFilter === 'OPEN' && !openNow) return false;
      if (statusFilter === 'CLOSED' && openNow) return false;
      if (statusFilter === 'BALANCED' && (openNow || Math.abs(diff) >= 0.005)) return false;
      if (statusFilter === 'SHORT' && (openNow || diff >= -0.005)) return false;
      if (statusFilter === 'OVER' && (openNow || diff <= 0.005)) return false;

      if (search.trim()) {
        const q = search.toLowerCase().trim();
        const matchId = s.shiftId.toLowerCase().includes(q);
        const matchUser = s.userName.toLowerCase().includes(q);
        if (!matchId && !matchUser) return false;
      }

      return true;
    });
  }, [shifts, uniqueCashiers, userFilter, dateFilter, customDate, statusFilter, search, loadedAt]);

  const groupedByDay = useMemo(() => {
    const map = new Map<string, ShiftSummaryData[]>();

    filteredShifts.forEach((s) => {
      const openNow = isShiftCurrentlyOpen(s);
      const dateKey = bangkokDayKey(openNow ? s.openedAt : s.closedAt || s.openedAt);
      if (!map.has(dateKey)) {
        map.set(dateKey, []);
      }
      map.get(dateKey)!.push(s);
    });

    const sortedDays = Array.from(map.entries()).sort(([dayA], [dayB]) => new Date(dayB).getTime() - new Date(dayA).getTime());

    return sortedDays.map(([dateKey, dayShifts]) => {
      const sortedShifts = [...dayShifts].sort((a, b) => new Date(a.openedAt).getTime() - new Date(b.openedAt).getTime());
      const closedDayShifts = sortedShifts.filter((s) => !isShiftCurrentlyOpen(s));
      const openDayCount = sortedShifts.length - closedDayShifts.length;
      const totalSalesDay = sortedShifts.reduce((sum, s) => sum + (s.totalSales || 0), 0);
      const totalDiffDay = closedDayShifts.reduce((sum, s) => sum + (s.actualCash - s.expectedCash), 0);

      return {
        dateKey,
        shifts: sortedShifts,
        roundsCount: sortedShifts.length,
        openDayCount,
        closedDayCount: closedDayShifts.length,
        totalSalesDay,
        totalDiffDay,
      };
    });
  }, [filteredShifts]);

  // KPI Metrics (discrepancy counts closed shifts only, never uncounted open shifts)
  const totalRoundsCount = filteredShifts.length;
  const openShiftsInList = useMemo(() => filteredShifts.filter((s) => isShiftCurrentlyOpen(s)), [filteredShifts]);
  const closedShiftsInList = useMemo(() => filteredShifts.filter((s) => !isShiftCurrentlyOpen(s)), [filteredShifts]);
  const totalSalesOverall = filteredShifts.reduce((sum, s) => sum + (s.totalSales || 0), 0);
  const totalDiffOverall = closedShiftsInList.reduce((sum, s) => sum + (s.actualCash - s.expectedCash), 0);
  const balancedCount = closedShiftsInList.filter((s) => Math.abs(s.actualCash - s.expectedCash) < 0.005).length;
  const shortCount = closedShiftsInList.filter((s) => s.actualCash - s.expectedCash <= -0.005).length;
  const overCount = closedShiftsInList.filter((s) => s.actualCash - s.expectedCash >= 0.005).length;

  const handlePrintSlip = (shift: ShiftSummaryData) => {
    setSelectedShiftForSlip(shift);
    setIsSlipModalOpen(true);
  };

  const formatThaiDate = (dateStr: string) => {
    try {
      const d = new Date(dateStr);
      return d.toLocaleDateString('th-TH', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'Asia/Bangkok',
      });
    } catch {
      return dateStr;
    }
  };

  const formatTimeRange = (openStr: string, closeStr: string, openNow: boolean) => {
    try {
      const openD = new Date(openStr);
      const endD = openNow ? new Date(loadedAt) : new Date(closeStr);
      const openTime = openD.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });
      const closeTime = openNow
        ? 'เปิดอยู่'
        : endD.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });

      const diffMinutes = Math.max(0, Math.round((endD.getTime() - openD.getTime()) / (1000 * 60)));
      const hours = Math.floor(diffMinutes / 60);
      const mins = diffMinutes % 60;
      const duration = hours > 0 ? `${hours} ชม. ${mins} นาที` : `${mins} นาที`;

      return { openTime, closeTime, duration };
    } catch {
      return { openTime: openStr, closeTime: openNow ? 'เปิดอยู่' : closeStr, duration: '' };
    }
  };

  return (
    <div className="page-shell">
      {/* ─── HEADER ─── */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="page-title">
            <PageTitleIcon href="/shifts" />
            กะการขาย (Sales Shifts)
          </h1>
          <p className="page-subtitle">
            ตรวจสอบกะที่กำลังเปิดขายอยู่และดูรายละเอียดกะที่ปิดแล้ว (เงินเปิดกะ เงินปิดกะ ช่องทางชำระเงิน และเงินเข้า-ออกลิ้นชัก)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-btn">
          {isShiftOpen() && (
            <div className="bg-emerald-50 border border-emerald-200 px-3.5 py-1.5 rounded-2xl flex items-center gap-2 text-xs text-emerald-800 font-bold">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
              <span>กะเครื่องนี้: {currentShift?.userName} (เปิดอยู่)</span>
              <Link href="/pos" className="underline text-emerald-900 ml-1 hover:text-emerald-700">
                ไปที่หน้าขาย
              </Link>
            </div>
          )}

          <Button
            variant="outline"
            onClick={fetchShifts}
            className="border-slate-200 text-slate-700 hover:bg-slate-50 gap-1.5"
            title="รีเฟรชข้อมูล"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรช</span>
          </Button>

          <Link href="/pos">
            <Button className="bg-sky-500 hover:bg-sky-600 text-white gap-1.5">
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>เปิดหน้าขาย (Purim POS)</span>
            </Button>
          </Link>
        </div>
      </div>

      {/* ─── TOP KPI STATS ─── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
        <div className="stat-tile">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <History className="w-4 h-4" />
            </div>
            <span className="stat-tile-label">กะการขายทั้งหมด:</span>
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums flex-wrap">
            <span className="stat-tile-value">{totalRoundsCount}</span>
            <span className="stat-tile-unit">กะ</span>
            {openShiftsInList.length > 0 && (
              <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-2 py-0.5 ml-1">
                เปิดอยู่ {openShiftsInList.length}
              </span>
            )}
          </div>
        </div>

        <div className="stat-tile">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <Coins className="w-4 h-4" />
            </div>
            <span className="stat-tile-label">ยอดขายรวม:</span>
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className="stat-tile-value">{formatCurrency(totalSalesOverall)}</span>
          </div>
        </div>

        <div className="stat-tile">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <CheckCircle2 className="w-4 h-4" />
            </div>
            <span className="stat-tile-label">กะที่ปิดแล้ว:</span>
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums flex-wrap">
            <span className="stat-tile-value">{closedShiftsInList.length}</span>
            <span className="stat-tile-unit">กะ (ตรง {balancedCount})</span>
            {(shortCount > 0 || overCount > 0) && (
              <span className="text-xs font-bold text-rose-600 font-sans ml-1">
                ({shortCount > 0 && `ขาด ${shortCount}`}{overCount > 0 && ` เกิน ${overCount}`})
              </span>
            )}
          </div>
        </div>

        <div className="stat-tile">
          <div className="flex items-center gap-2">
            <div className="stat-tile-icon">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <span className="stat-tile-label">ผลต่างเงินสดสุทธิ:</span>
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className={`stat-tile-value${totalDiffOverall < -0.005 ? ' is-danger' : ''}`}>
              {totalDiffOverall > 0.005 ? `+${formatCurrency(totalDiffOverall)}` : formatCurrency(totalDiffOverall)}
            </span>
          </div>
        </div>
      </div>

      {/* ─── CURRENTLY OPEN SHIFTS HIGHLIGHT ─── */}
      {openShiftsInList.length > 0 && (
        <div
          data-testid="open-shifts-banner"
          className="rounded-3xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-sm font-bold text-emerald-900">
              <Radio className="w-4 h-4 text-emerald-600 animate-pulse" />
              <span>กะที่กำลังเปิดอยู่ตอนนี้ ({openShiftsInList.length} กะ)</span>
            </div>
            <span className="text-xs text-emerald-700 font-medium">กด &ldquo;ดูรายละเอียด&rdquo; เพื่อตรวจยอดสดและเงินเข้า-ออกระหว่างกะ</span>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            {openShiftsInList.map((os) => {
              const { openTime, duration } = formatTimeRange(os.openedAt, os.closedAt, true);
              return (
                <div
                  key={os.id || os.shiftId}
                  className="rounded-2xl border border-emerald-200 bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-2xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold text-sm text-slate-900">{os.shiftId}</span>
                      <StatusChip tone="success">กำลังเปิดอยู่</StatusChip>
                      <span className="text-xs text-slate-600 font-medium">{os.userName}</span>
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      เปิดเมื่อ {openTime} น. ({duration}) · ขายแล้ว {os.orderCount} บิล · ยอดขาย {formatCurrency(os.totalSales)} · เงินควรมีในลิ้นชัก{' '}
                      <span className="font-semibold text-slate-800">{formatCurrency(os.expectedCash)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-btn shrink-0">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setSelectedShiftDetail(os)}
                      className="border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>ดูรายละเอียด</span>
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => handlePrintSlip(os)}>
                      <Printer className="w-3.5 h-3.5" />
                      <span>สลิประหว่างกะ</span>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ─── FILTERS BAR ─── */}
      <div className="bg-white p-4 rounded-3xl border border-slate-200 shadow-2xs flex flex-col md:flex-row items-center justify-between gap-3">
        <div className="relative flex-1 w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <Input
            type="text"
            placeholder="ค้นหาชื่อพนักงานแคชเชียร์ หรือรหัสกะ (SH...)..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-10 bg-slate-50 border-slate-200"
          />
        </div>

        <div className="flex flex-wrap items-center gap-btn w-full md:w-auto">
          <SearchableSelect
            ariaLabel="แคชเชียร์"
            testId="shifts-cashier"
            className="w-52"
            value={userFilter === 'ALL' ? '' : userFilter}
            onChange={(v) => setUserFilter(v || 'ALL')}
            emptyLabel={`แคชเชียร์ทุกคน ${uniqueCashiers.length > 0 ? `(${uniqueCashiers.length})` : ''}`}
            options={uniqueCashiers.map((c) => ({ value: c.id, label: c.name }))}
          />

          <select
            value={dateFilter}
            aria-label="ช่วงวันที่"
            onChange={(e) => setDateFilter(e.target.value as typeof dateFilter)}
            className="h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg font-medium text-slate-700 outline-none focus:border-indigo-500"
          >
            <option value="ALL">ทุกช่วงวันที่</option>
            <option value="TODAY">วันนี้</option>
            <option value="YESTERDAY">เมื่อวาน</option>
            <option value="7DAYS">7 วันล่าสุด</option>
            <option value="30DAYS">30 วันล่าสุด</option>
            <option value="CUSTOM">เลือกวันที่เฉพาะ...</option>
          </select>

          {dateFilter === 'CUSTOM' && (
            <Input
              type="date"
              value={customDate}
              onChange={(e) => setCustomDate(e.target.value)}
              className="h-10 bg-slate-50 border-slate-200 w-40"
            />
          )}

          <select
            value={statusFilter}
            aria-label="สถานะกะ"
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            className="h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg font-medium text-slate-700 outline-none focus:border-indigo-500"
          >
            <option value="ALL">ทุกสถานะกะ</option>
            <option value="OPEN">กำลังเปิดอยู่</option>
            <option value="CLOSED">ปิดแล้ว (ทั้งหมด)</option>
            <option value="BALANCED">✓ ปิดแล้ว · เงินตรงพอดี</option>
            <option value="SHORT">ปิดแล้ว · เงินขาด</option>
            <option value="OVER">ปิดแล้ว · เงินเกิน</option>
          </select>
        </div>
      </div>

      {/* ─── DAILY SHIFTS LIST ─── */}
      {loadError ? (
        <LoadErrorState message={loadError} onRetry={() => void fetchShifts()} retrying={loading} />
      ) : groupedByDay.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center text-slate-400 space-y-3 shadow-2xs">
          <History className="w-12 h-12 text-slate-300 mx-auto" />
          <p className="text-base font-bold text-slate-700">ไม่พบข้อมูลกะการขายตามเงื่อนไขที่เลือก</p>
          <p className="text-xs text-slate-400">ลองปรับเปลี่ยนคำค้นหา สถานะกะ หรือช่วงวันที่เพื่อดูข้อมูลกะการขาย</p>
        </div>
      ) : (
        <div className="space-y-6">
          {groupedByDay.map((dayGroup) => (
            <div
              key={dayGroup.dateKey}
              className="bg-white rounded-3xl border border-slate-200 shadow-2xs overflow-hidden"
            >
              <div className="bg-slate-50/80 px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row justify-between sm:items-center gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
                    <Calendar className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-bold text-sm text-slate-900">{formatThaiDate(dayGroup.dateKey)}</h3>
                    <p className="text-[11px] text-slate-500 tabular-nums">วันที่ {dayGroup.dateKey}</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 self-start sm:self-auto">
                  {dayGroup.openDayCount > 0 && (
                    <Badge className="bg-emerald-600 text-white font-bold px-2.5 py-1 text-xs">
                      เปิดอยู่ {dayGroup.openDayCount} กะ
                    </Badge>
                  )}
                  <Badge variant="outline" className="bg-white border-slate-300 text-slate-700 font-bold px-2.5 py-1 text-xs">
                    ปิดแล้ว {dayGroup.closedDayCount} กะ
                  </Badge>

                  <div className="text-right">
                    <span className="text-[11px] text-slate-500 block">ยอดขายรวมประจำวัน</span>
                    <span className="tabular-nums text-sm font-semibold text-emerald-700">
                      {formatCurrency(dayGroup.totalSalesDay)}
                    </span>
                  </div>

                  {dayGroup.closedDayCount > 0 && (
                    <div className="text-right pl-3 border-l border-slate-200">
                      <span className="text-[11px] text-slate-500 block">ผลเงินสดสุทธิ</span>
                      <span
                        className={`tabular-nums text-xs font-bold ${
                          Math.abs(dayGroup.totalDiffDay) < 0.005
                            ? 'text-emerald-600'
                            : dayGroup.totalDiffDay > 0
                              ? 'text-sky-600'
                              : 'text-rose-600'
                        }`}
                      >
                        {Math.abs(dayGroup.totalDiffDay) < 0.005
                          ? '✓ เงินตรง'
                          : dayGroup.totalDiffDay > 0
                            ? `+${formatCurrency(dayGroup.totalDiffDay)}`
                            : formatCurrency(dayGroup.totalDiffDay)}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="tbl-wrap overflow-x-auto">
                <table className="tbl w-full text-sm">
                  <thead>
                    <tr>
                      <th data-narrow="hide" className="text-center w-10">รอบ</th>
                      <th className="text-left">รหัสกะ / พนักงาน</th>
                      <th className="text-left">เวลาเปิด - ปิด</th>
                      <th data-narrow="hide" className="text-right">เงินเปิดกะ</th>
                      <th className="text-right">ยอดขาย</th>
                      <th data-narrow="hide" className="text-right">เข้า / ออก</th>
                      <th className="text-right" title="เงินควรมี (Expected)">เงินควรมี</th>
                      <th className="text-right" title="เงินปิดกะ (นับได้จริง)">เงินปิดกะ</th>
                      <th className="text-center">สถานะกะ</th>
                      <th className="text-right"><span className="sr-only">จัดการกะ</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {dayGroup.shifts.map((shift, idx) => {
                      const roundNumber = idx + 1;
                      const openNow = isShiftCurrentlyOpen(shift);
                      const { openTime, closeTime, duration } = formatTimeRange(shift.openedAt, shift.closedAt, openNow);
                      const diff = shift.actualCash - shift.expectedCash;

                      return (
                        <tr
                          key={shift.id || shift.shiftId}
                          tabIndex={0}
                          onClick={() => setSelectedShiftDetail(shift)}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedShiftDetail(shift);
                            }
                          }}
                          className={`hover:bg-slate-50/80 transition-colors cursor-pointer outline-none focus-visible:bg-sky-50/60 ${
                            openNow ? 'bg-emerald-50/25' : ''
                          }`}
                        >
                          <td data-narrow="hide" className="text-center">
                            <span className="tabular-nums text-muted-foreground">{roundNumber}</span>
                          </td>

                          <td>
                            <span className="doc-no font-medium text-fg block whitespace-nowrap">{shift.shiftId}</span>
                            <span className="text-sub text-muted-foreground flex items-center gap-1 mt-0.5">
                              <span>{shift.userName}</span>
                            </span>
                          </td>

                          <td>
                            <div data-narrow="wrap" className="text-fg tabular-nums whitespace-nowrap">
                              {openNow ? `${openTime} น. - เปิดอยู่` : `${openTime} - ${closeTime} น.`}
                            </div>
                            <span className="text-sub text-muted-foreground block mt-0.5">
                              {duration} (ขาย {shift.orderCount || 0} บิล)
                            </span>
                          </td>

                          <td data-narrow="hide" className="text-right tabular-nums whitespace-nowrap text-fg">
                            {formatCurrency(shift.openingCash)}
                          </td>

                          <td className="text-right tabular-nums whitespace-nowrap">
                            <span className="font-medium text-fg block">{formatCurrency(shift.totalSales)}</span>
                            <span className="text-sub text-muted-foreground block">สด {formatCurrency(shift.cashSales)}</span>
                            <span className="text-sub text-muted-foreground block">
                              อื่นๆ {formatCurrency(shift.totalSales - shift.cashSales)}
                            </span>
                          </td>

                          <td data-narrow="hide" className="text-right tabular-nums whitespace-nowrap">
                            {shift.cashIn > 0 && <span className="text-ok block">+{formatCurrency(shift.cashIn)}</span>}
                            {shift.cashOut > 0 && <span className="text-danger block">-{formatCurrency(shift.cashOut)}</span>}
                            {shift.cashIn === 0 && shift.cashOut === 0 && <span className="text-subtle">-</span>}
                          </td>

                          <td className="text-right tabular-nums whitespace-nowrap text-fg">
                            {formatCurrency(shift.expectedCash)}
                          </td>

                          <td className="text-right tabular-nums whitespace-nowrap font-medium text-fg">
                            {openNow ? (
                              <span className="text-subtle font-normal text-xs">ยังไม่ปิดกะ</span>
                            ) : (
                              formatCurrency(shift.actualCash)
                            )}
                          </td>

                          <td className="text-center whitespace-nowrap">
                            {openNow ? (
                              <StatusChip tone="info">
                                <span>กำลังเปิดอยู่</span>
                              </StatusChip>
                            ) : Math.abs(diff) < 0.005 ? (
                              <StatusChip tone="success">
                                <span>ปิดแล้ว · ตรง</span>
                              </StatusChip>
                            ) : diff < 0 ? (
                              <StatusChip tone="danger">
                                <span>ปิดแล้ว · ขาด {formatCurrency(Math.abs(diff))}</span>
                              </StatusChip>
                            ) : (
                              <StatusChip tone="warning">
                                <span>ปิดแล้ว · เกิน +{formatCurrency(diff)}</span>
                              </StatusChip>
                            )}
                          </td>

                          <td
                            className="w-px whitespace-nowrap text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center justify-end gap-btn">
                              <Button
                                size="sm"
                                variant="outline"
                                data-testid="shift-detail-btn"
                                onClick={() => setSelectedShiftDetail(shift)}
                                title="ดูรายละเอียดกะการขาย"
                                aria-label="ดูรายละเอียดกะ"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span className="hidden 2xl:inline" data-act-label>รายละเอียด</span>
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handlePrintSlip(shift)}
                                title="พิมพ์ใบสรุปปิดกะ (Slip 80mm)"
                                aria-label="พิมพ์สลิปซ้ำ"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                <span className="hidden 2xl:inline" data-act-label>พิมพ์สลิป</span>
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ─── SHIFT DETAIL DIALOG ─── */}
      <ShiftDetailDialog
        open={selectedShiftDetail !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedShiftDetail(null);
        }}
        shift={selectedShiftDetail}
        onPrintSlip={handlePrintSlip}
      />

      {/* ─── PRINT SLIP MODAL (ShiftSummaryPdfModal) ─── */}
      <ShiftSummaryPdfModal
        open={isSlipModalOpen}
        onOpenChange={setIsSlipModalOpen}
        data={selectedShiftForSlip}
      />
    </div>
  );
}
