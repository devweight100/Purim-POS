'use client';

import { useEffect, useState } from 'react';
import { CalendarDays, Package, Receipt, ShoppingBag, TrendingUp, Wallet } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { fetchMemberPurchases, type MemberPurchasesReport, type ReportTabsParams } from '@/lib/reports-service';
import { paymentMethodLabel } from '@/lib/receipt-mapper';
import { formatCurrency, formatDate, formatListDateTime } from '@/lib/utils';

/**
 * One member's purchases for the period chosen on the Reports page (docs/member-purchase-report.md):
 * summary, products bought, bills and monthly totals. Opened from the customers tab (member name).
 * Keys: 1 / 2 / 3 switch the view, Esc closes.
 */
export type MemberPurchasesView = 'products' | 'bills' | 'monthly';

const VIEWS: { key: MemberPurchasesView; label: string; hotkey: string }[] = [
  { key: 'products', label: 'สินค้าที่ซื้อ', hotkey: '1' },
  { key: 'bills', label: 'รายการบิล', hotkey: '2' },
  { key: 'monthly', label: 'ยอดรายเดือน', hotkey: '3' },
];

const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
/** '2026-12' -> 'ธ.ค. 2569' */
export function thaiMonthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return ym;
  return `${TH_MONTHS[m - 1]} ${y + 543}`;
}

const qtyText = (n: number) => (Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 }));

interface Props {
  member: { id: string; name: string } | null;
  period: Pick<ReportTabsParams, 'range' | 'start' | 'end'>;
  periodLabel: string;
  onClose: () => void;
}

export function MemberPurchasesDialog({ member, period, periodLabel, onClose }: Props) {
  const [data, setData] = useState<MemberPurchasesReport | null>(null);
  const [error, setError] = useState('');
  const [view, setView] = useState<MemberPurchasesView>('products');
  const key = member ? JSON.stringify([member.id, period.range, period.start, period.end]) : '';
  const [keySeen, setKeySeen] = useState('');
  if (keySeen !== key) {
    setKeySeen(key);
    setData(null);
    setError('');
    setView('products');
  }

  useEffect(() => {
    if (!member) return;
    let alive = true;
    fetchMemberPurchases(member.id, period)
      .then((r) => { if (alive) setData(r); })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error && e.message ? e.message : 'โหลดข้อมูลไม่สำเร็จ'); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return;
    const v = VIEWS.find((x) => x.hotkey === e.key);
    if (v) {
      e.preventDefault();
      setView(v.key);
    }
  };

  const s = data?.summary;
  const c = data?.customer;
  return (
    <Dialog open={!!member} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent
        data-testid="member-purchases"
        onKeyDown={onKeyDown}
        className="flex flex-col bg-white p-0 text-slate-900 w-[96vw] sm:max-w-5xl max-h-[90vh] overflow-hidden gap-0 rounded-2xl shadow-2xl"
      >
        <DialogHeader className="border-b border-slate-200 px-5 py-4 pr-14 shrink-0 bg-slate-50/80 text-left">
          <DialogTitle className="flex items-center gap-2 text-base sm:text-lg font-semibold text-slate-900">
            <ShoppingBag className="h-5 w-5 text-indigo-600 shrink-0" />
            <span className="break-words">ยอดซื้อของสมาชิก: {c?.name || member?.name}</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-600">
            ช่วงเวลา: <span className="font-semibold text-slate-800">{periodLabel}</span>
            {c && (
              <>
                {' · '}รหัส <span className="doc-no">{c.code}</span>
                {' · '}โทร <span className="doc-no">{c.phone}</span>
                {' · '}แต้มสะสม {c.points.toLocaleString()} แต้ม
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          {error ? (
            <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {error}
            </div>
          ) : !data || !s || !c ? (
            <div className="py-10 text-center text-sm text-slate-500" aria-busy="true">กำลังโหลดยอดซื้อ…</div>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
                <div className="stat-tile">
                  <div className="flex items-center gap-2">
                    <div className="stat-tile-icon"><Receipt className="w-4 h-4" /></div>
                    <span className="stat-tile-label">จำนวนบิล:</span>
                  </div>
                  <span className="stat-tile-value" data-testid="member-bill-count">
                    {s.orderCount.toLocaleString()} <span className="stat-tile-unit">บิล</span>
                  </span>
                </div>
                <div className="stat-tile">
                  <div className="flex items-center gap-2">
                    <div className="stat-tile-icon"><Wallet className="w-4 h-4" /></div>
                    <span className="stat-tile-label">ยอดซื้อสุทธิ:</span>
                  </div>
                  <span className="stat-tile-value" data-testid="member-total-spent">{formatCurrency(s.totalSpent)}</span>
                </div>
                <div className="stat-tile">
                  <div className="flex items-center gap-2">
                    <div className="stat-tile-icon"><TrendingUp className="w-4 h-4" /></div>
                    <span className="stat-tile-label">เฉลี่ย/บิล:</span>
                  </div>
                  <span className="stat-tile-value">{formatCurrency(s.averageTicket)}</span>
                </div>
                <div className="stat-tile">
                  <div className="flex items-center gap-2">
                    <div className="stat-tile-icon"><CalendarDays className="w-4 h-4" /></div>
                    <span className="stat-tile-label">หนี้ค้างชำระ (ปัจจุบัน):</span>
                  </div>
                  <span className={`stat-tile-value ${c.outstandingDebt > 0 ? 'is-danger' : ''}`}>{formatCurrency(c.outstandingDebt)}</span>
                </div>
              </div>

              <p className="text-xs text-slate-600">
                ยอดขายก่อนคืน {formatCurrency(s.grossAmount)} · คืนสินค้า {formatCurrency(s.returnedAmount)}
                {s.firstOrderDate && <> · ซื้อครั้งแรกในช่วงนี้ {formatDate(s.firstOrderDate)}</>}
                {s.lastOrderDate && <> · ซื้อล่าสุด {formatDate(s.lastOrderDate)}</>}
              </p>

              <div className="flex flex-wrap items-center gap-btn" role="group" aria-label="มุมมองยอดซื้อ">
                {VIEWS.map((v) => (
                  <button
                    key={v.key}
                    type="button"
                    aria-pressed={view === v.key}
                    aria-keyshortcuts={v.hotkey}
                    onClick={() => setView(v.key)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      view === v.key ? 'bg-indigo-600 text-white shadow-2xs' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {v.label}
                    <kbd className="ml-1.5 hidden sm:inline text-[10px] opacity-70">{v.hotkey}</kbd>
                  </button>
                ))}
              </div>

              {view === 'products' && (
                <div className="rounded-xl border border-slate-200 overflow-hidden" data-testid="member-products">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="text-center w-10">ลำดับ</TableHead>
                        <TableHead className="text-left">สินค้า</TableHead>
                        <TableHead className="text-right">จำนวน</TableHead>
                        <TableHead className="text-center max-md:hidden">จำนวนบิล</TableHead>
                        <TableHead className="text-right">ยอดซื้อ</TableHead>
                        <TableHead className="text-center max-md:hidden">ซื้อล่าสุด</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="divide-y divide-slate-100">
                      {data.products.items.length === 0 ? (
                        <TableRow><TableCell colSpan={6} className="tbl-empty">ไม่มีการซื้อสินค้าในช่วงเวลานี้</TableCell></TableRow>
                      ) : (
                        data.products.items.map((p, i) => (
                          <tr key={`${p.productId}|${p.unitName}`} className="hover:bg-slate-50/70">
                            <td className="text-center text-muted-foreground tabular-nums">{i + 1}</td>
                            <td className="min-w-40">
                              <div className="font-medium text-fg break-words">{p.name}</div>
                              <div className="text-[11px] text-muted-foreground doc-no">{p.sku}</div>
                            </td>
                            <td className="text-right tabular-nums whitespace-nowrap">{qtyText(p.quantity)} {p.unitName}</td>
                            <td className="text-center tabular-nums max-md:hidden">{p.billCount.toLocaleString()}</td>
                            <td className="text-right tabular-nums whitespace-nowrap font-medium">{formatCurrency(p.amount)}</td>
                            <td className="text-center text-muted-foreground whitespace-nowrap max-md:hidden">{formatDate(p.lastOrderDate)}</td>
                          </tr>
                        ))
                      )}
                    </TableBody>
                  </Table>
                  {data.products.total > data.products.items.length && (
                    <p className="px-3 py-2 text-xs text-slate-500 border-t border-slate-100">
                      แสดง {data.products.items.length.toLocaleString()} รายการที่ยอดซื้อสูงสุด จากทั้งหมด {data.products.total.toLocaleString()} รายการ
                    </p>
                  )}
                </div>
              )}

              {view === 'bills' && (
                <div className="rounded-xl border border-slate-200 overflow-hidden" data-testid="member-bills">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="text-left">เลขที่บิล</TableHead>
                        <TableHead className="text-left">วันที่</TableHead>
                        <TableHead className="text-center max-md:hidden">รายการ</TableHead>
                        <TableHead className="text-left max-lg:hidden">ชำระโดย</TableHead>
                        <TableHead className="text-right max-md:hidden">ยอดบิล</TableHead>
                        <TableHead className="text-right max-md:hidden">คืนสินค้า</TableHead>
                        <TableHead className="text-right">ยอดสุทธิ</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="divide-y divide-slate-100">
                      {data.bills.items.length === 0 ? (
                        <TableRow><TableCell colSpan={7} className="tbl-empty">ไม่มีบิลในช่วงเวลานี้</TableCell></TableRow>
                      ) : (
                        data.bills.items.map((b) => (
                          <tr key={b.id} className="hover:bg-slate-50/70">
                            <td className="doc-no whitespace-nowrap font-medium">{b.orderNumber}</td>
                            <td className="whitespace-nowrap text-muted-foreground">{formatListDateTime(b.createdAt)}</td>
                            <td className="text-center tabular-nums max-md:hidden">{b.lineCount.toLocaleString()}</td>
                            <td className="max-lg:hidden text-xs">{b.paymentMethods.length ? b.paymentMethods.map(paymentMethodLabel).join(', ') : paymentMethodLabel('CASH')}</td>
                            <td className="text-right tabular-nums whitespace-nowrap max-md:hidden">{formatCurrency(b.totalAmount)}</td>
                            <td className="text-right tabular-nums whitespace-nowrap max-md:hidden">
                              {b.returnedAmount > 0 ? <span className="text-danger">-{formatCurrency(b.returnedAmount)}</span> : <span className="text-subtle">-</span>}
                            </td>
                            <td className="text-right tabular-nums whitespace-nowrap font-medium">{formatCurrency(b.netAmount)}</td>
                          </tr>
                        ))
                      )}
                    </TableBody>
                  </Table>
                  {data.bills.total > data.bills.items.length && (
                    <p className="px-3 py-2 text-xs text-slate-500 border-t border-slate-100">
                      แสดง {data.bills.items.length.toLocaleString()} บิลล่าสุด จากทั้งหมด {data.bills.total.toLocaleString()} บิล
                    </p>
                  )}
                </div>
              )}

              {view === 'monthly' && (
                <div className="rounded-xl border border-slate-200 overflow-hidden" data-testid="member-monthly">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="text-left">เดือน</TableHead>
                        <TableHead className="text-center">จำนวนบิล</TableHead>
                        <TableHead className="text-right">ยอดซื้อสุทธิ</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="divide-y divide-slate-100">
                      {data.monthly.length === 0 ? (
                        <TableRow><TableCell colSpan={3} className="tbl-empty">ไม่มีบิลในช่วงเวลานี้</TableCell></TableRow>
                      ) : (
                        data.monthly.map((m) => (
                          <tr key={m.month} className="hover:bg-slate-50/70">
                            <td className="font-medium">{thaiMonthLabel(m.month)}</td>
                            <td className="text-center tabular-nums">{m.orderCount.toLocaleString()} บิล</td>
                            <td className="text-right tabular-nums font-medium">{formatCurrency(m.totalSpent)}</td>
                          </tr>
                        ))
                      )}
                    </TableBody>
                    {data.monthly.length > 0 && (
                      <tfoot className="border-t-2 border-slate-200 bg-slate-50/90 font-semibold">
                        <tr>
                          <td>รวม</td>
                          <td className="text-center tabular-nums">{s.orderCount.toLocaleString()} บิล</td>
                          <td className="text-right tabular-nums">{formatCurrency(s.totalSpent)}</td>
                        </tr>
                      </tfoot>
                    )}
                  </Table>
                </div>
              )}

              <p className="flex items-start gap-1.5 text-[11px] text-slate-500">
                <Package className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                ยอดซื้อนับบิลที่ไม่ถูกยกเลิกในช่วงเวลาที่เลือก หักสินค้าที่ลูกค้าคืนแล้ว (ตรงกับคอลัมน์ &quot;ยอดซื้อสะสมรวม&quot; ในตารางลูกค้า) · ยอดสินค้ารวมส่วนลดท้ายบิลตามสัดส่วน
              </p>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
