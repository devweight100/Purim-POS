'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Download, Search } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { formatCurrency, formatDocDate } from '@/lib/utils';
import { formatQty } from '@/lib/qty';
import {
  fetchSupplierProducts, filterSupplierProducts,
  type SupplierProductFilter, type SupplierProductRow, type SupplierProductsReport,
} from '@/lib/supplier-products';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { StatusChip } from '@/components/ui/status-chip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LoadErrorState, errorMessage } from '@/components/common/LoadErrorState';
import { PageTitleIcon } from '@/components/layout/NavIcon';
import { downloadReport, type ExportColumn } from './report-export';

interface SupplierOption { id: string; name: string; isActive?: boolean }

const lastText = (r: SupplierProductRow) =>
  r.lastBought ? `${formatDocDate(r.lastBought.date)} · ${r.lastBought.poNumber} · ${formatQty(r.lastBought.quantity)} ${r.lastBought.unitName}` : '';

/**
 * สินค้าตามผู้จำหน่าย (owner 2027-01-02, docs/supplier-products-report.md): pick a supplier, see every product it sells
 * (bound on the product or bought from it on a PO) with stock, the low-stock level, sales of the last 30 days, what is
 * still on order and the last purchase; low ones first. ?supplier=<id> keeps the choice in the address.
 */
export function SupplierProductsReportView() {
  const params = useSearchParams();
  const router = useRouter();
  const supplierId = params.get('supplier') || '';
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [data, setData] = useState<SupplierProductsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<SupplierProductFilter>('all');
  const [q, setQ] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    apiFetch<SupplierOption[]>('/suppliers')
      .then((rows) => setSuppliers(Array.isArray(rows) ? rows.filter((s) => s.isActive !== false || s.id === supplierId) : []))
      .catch((e) => setError(errorMessage(e, 'โหลดรายชื่อผู้จำหน่ายไม่ได้')));
    // the list once; the chosen supplier stays even when disabled
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!supplierId) return;
    let live = true;
    const t = setTimeout(() => {
      setLoading(true);
      setError(null);
      fetchSupplierProducts(supplierId)
        .then((r) => live && setData(r))
        .catch((e) => live && setError(errorMessage(e, 'โหลดรายงานไม่ได้')))
        .finally(() => live && setLoading(false));
    }, 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [supplierId, reload]);

  const report = supplierId && data?.supplier.id === supplierId ? data : null;
  const shown = useMemo(() => (report ? filterSupplierProducts(report.items, filter, q) : []), [report, filter, q]);
  const seeCost = !!report?.items.some((r) => r.lastBought?.unitCost !== null && r.lastBought?.unitCost !== undefined);

  const exportShown = async (format: 'xlsx' | 'csv') => {
    if (!report) return;
    const cols: ExportColumn<SupplierProductRow>[] = [
      { header: 'ลำดับ', value: (_r, i) => i + 1 },
      { header: 'รหัสสินค้า', value: (r) => r.sku },
      { header: 'ชื่อสินค้า', value: (r) => r.name },
      { header: 'รหัสของผู้จำหน่าย', value: (r) => r.supplierSku },
      { header: 'หน่วย', value: (r) => r.unit },
      { header: 'คงเหลือ', value: (r) => r.stock },
      { header: 'จุดสั่งซื้อ (เตือนเมื่อเหลือ)', value: (r) => r.threshold },
      { header: 'ถึงจุดสั่งซื้อ', value: (r) => (r.low ? 'ใช่' : '') },
      { header: `ขาย ${report.soldDays} วัน`, value: (r) => r.sold30 },
      { header: 'ค้างรับ (สั่งแล้ว)', value: (r) => r.onOrder },
      { header: 'ซื้อล่าสุด', value: (r) => lastText(r) },
      ...(seeCost ? [{ header: 'ทุนล่าสุด/หน่วยที่ซื้อ', value: (r: SupplierProductRow) => r.lastBought?.unitCost ?? null }] : []),
    ];
    await downloadReport(format, `สินค้าตามผู้จำหน่าย_${report.supplier.name}`, 'สินค้าตามผู้จำหน่าย', shown, cols);
  };

  return (
    <div className="page-shell" data-testid="supplier-products-report">
      <div>
        <h1 className="page-title">
          <PageTitleIcon href="/reports/suppliers" /> สินค้าตามผู้จำหน่าย
        </h1>
        <p className="page-subtitle">สินค้าทั้งหมดของผู้จำหน่ายแต่ละราย พร้อมคงเหลือ จุดสั่งซื้อ ยอดขาย 30 วัน และการซื้อครั้งล่าสุด ใช้ดูว่าต้องสั่งอะไร</p>
      </div>
      {error && <LoadErrorState message={error} onRetry={() => setReload((n) => n + 1)} retrying={loading} />}

      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="p-3.5 border-b border-slate-100 bg-slate-50/50 flex flex-wrap items-center gap-2">
          <select
            aria-label="เลือกผู้จำหน่าย"
            data-testid="supplier-products-supplier"
            className="h-9 w-full sm:w-72 max-w-full rounded-md border border-slate-300 bg-white px-2 text-sm"
            value={supplierId}
            onChange={(e) => router.replace(e.target.value ? `/reports/suppliers?supplier=${encodeURIComponent(e.target.value)}` : '/reports/suppliers')}
          >
            <option value="">— เลือกผู้จำหน่าย —</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>{s.name}{s.isActive === false ? ' (ปิดใช้งาน)' : ''}</option>
            ))}
          </select>
          {report && (
            <>
              <div className="flex gap-1" role="group" aria-label="แสดง">
                <Button size="sm" variant={filter === 'all' ? 'default' : 'outline'} aria-pressed={filter === 'all'} onClick={() => setFilter('all')} data-testid="supplier-products-all">
                  ทั้งหมด ({report.counts.all})
                </Button>
                <Button size="sm" variant={filter === 'low' ? 'default' : 'outline'} aria-pressed={filter === 'low'} onClick={() => setFilter('low')} data-testid="supplier-products-low">
                  ถึงจุดสั่งซื้อ ({report.counts.low})
                </Button>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <Input className="pl-9 h-9" placeholder="ค้นหาชื่อ / รหัสสินค้า" aria-label="ค้นหาสินค้า" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <div className="flex gap-1 sm:ml-auto">
                <Button size="sm" variant="outline" onClick={() => void exportShown('xlsx')} className="gap-1"><Download className="w-4 h-4" /> Excel</Button>
                <Button size="sm" variant="outline" onClick={() => void exportShown('csv')}>CSV</Button>
              </div>
            </>
          )}
        </div>

        {!supplierId ? (
          <p className="p-8 text-center text-slate-500">เลือกผู้จำหน่ายเพื่อดูสินค้าทั้งหมดของผู้จำหน่ายรายนั้น</p>
        ) : !report ? (
          <p className="p-8 text-center text-slate-500">{loading ? 'กำลังโหลด...' : ''}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">#</TableHead>
                <TableHead>สินค้า</TableHead>
                <TableHead className="text-right">คงเหลือ</TableHead>
                <TableHead className="text-right">จุดสั่งซื้อ</TableHead>
                <TableHead className="text-right">ขาย {report.soldDays} วัน</TableHead>
                <TableHead className="text-right">ค้างรับ</TableHead>
                <TableHead>ซื้อล่าสุด</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-slate-500">
                    {report.counts.all === 0 ? `ยังไม่มีสินค้าของ "${report.supplier.name}" (ผูกผู้จำหน่ายในหน้าสินค้า หรือสั่งซื้อผ่านใบสั่งซื้อ)` : 'ไม่พบสินค้าตามที่ค้นหา'}
                  </TableCell>
                </TableRow>
              )}
              {shown.map((r, i) => (
                <TableRow key={r.id} data-testid="supplier-product-row" data-low={r.low ? '1' : '0'} className={r.low ? 'bg-amber-50/60' : undefined}>
                  <TableCell className="tabular-nums text-slate-500">{i + 1}</TableCell>
                  <TableCell>
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900 flex flex-wrap items-center gap-1.5">
                        <span className="break-words">{r.name}</span>
                        {r.low && <StatusChip tone="warning">ถึงจุดสั่งซื้อ</StatusChip>}
                        {r.uncounted && <StatusChip tone="neutral" title="สต็อกยังไม่ได้นับจริง">ยังไม่ได้นับ</StatusChip>}
                        {!r.linked && <StatusChip tone="neutral" title="ยังไม่ได้ผูกผู้จำหน่ายนี้ในหน้าสินค้า (เคยสั่งซื้อจากใบสั่งซื้อ)">เคยสั่งซื้อ</StatusChip>}
                      </div>
                      <div className="text-xs text-slate-500 tabular-nums">
                        {r.sku}{r.supplierSku ? ` · รหัสผู้จำหน่าย ${r.supplierSku}` : ''}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className={`text-right tabular-nums ${r.stock <= 0 ? 'text-rose-700 font-semibold' : ''}`} data-testid="supplier-product-stock">
                    {formatQty(r.stock)} {r.unit}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatQty(r.threshold)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatQty(r.sold30)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.onOrder ? formatQty(r.onOrder) : '-'}</TableCell>
                  <TableCell className="text-sm">
                    {r.lastBought ? (
                      <>
                        <div className="tabular-nums">{formatDocDate(r.lastBought.date)} · {r.lastBought.poNumber}</div>
                        <div className="text-xs text-slate-500 tabular-nums">
                          {formatQty(r.lastBought.quantity)} {r.lastBought.unitName}
                          {r.lastBought.unitCost !== null ? ` @ ${formatCurrency(r.lastBought.unitCost)}` : ''}
                        </div>
                      </>
                    ) : (
                      <span className="text-slate-400">-</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  );
}
