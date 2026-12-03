'use client';

import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { StatusChip, type ChipTone } from '@/components/ui/status-chip';
import { LoadErrorState, errorMessage } from '@/components/common/LoadErrorState';
import { formatListDateTime } from '@/lib/utils';
import { formatQty } from '@/lib/qty';
import { CLAIM_STOCK_KIND_LABEL, fetchClaimStockAdjustments, type ClaimStockAdjustRow } from '@/lib/claim-stock-service';

const PAGE = 20;
const KIND_SHORT: Record<string, string> = { ADD: 'ปรับเพิ่ม', SUB: 'ปรับลด', SET: 'ตั้งยอดนับจริง' };
const KIND_TONE: Record<string, ChipTone> = { ADD: 'success', SUB: 'warning', SET: 'info' };

/** ประวัติปรับสต๊อกของเสีย: who / when / type / quantity / reason of every defective-stock adjustment, newest first. */
export function ClaimStockAdjustHistory({ search, reloadKey }: { search: string; reloadKey: number }) {
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<ClaimStockAdjustRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  const [searchSeen, setSearchSeen] = useState(search);
  if (searchSeen !== search) {
    setSearchSeen(search);
    setPage(1);
  }

  useEffect(() => {
    let cancelled = false;
    fetchClaimStockAdjustments({ page, limit: PAGE, search })
      .then((res) => {
        if (cancelled) return;
        setRows(res.data);
        setTotal(res.meta.total);
        setError(null);
      })
      .catch((err) => !cancelled && setError(errorMessage(err, 'ไม่สามารถโหลดประวัติปรับสต๊อกของเสียได้')))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [page, search, reloadKey, retry]);

  const pages = Math.max(1, Math.ceil(total / PAGE));

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden" data-testid="claim-stock-adjust-history">
      {error && <LoadErrorState message={error} onRetry={() => setRetry((r) => r + 1)} retrying={loading} />}
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="text-left">เลขที่ / วันที่ / ผู้ทำ</TableHead>
              <TableHead className="text-left min-w-44">สินค้า</TableHead>
              <TableHead className="text-left">ผู้จำหน่าย</TableHead>
              <TableHead className="text-center">ประเภท</TableHead>
              <TableHead className="text-right">จำนวน (ก่อน ➔ หลัง)</TableHead>
              <TableHead className="text-left min-w-40">เหตุผล</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="divide-y divide-slate-100">
            {loading && rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-subtle">
                  <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-indigo-500" />
                  กำลังโหลดประวัติ...
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-subtle">ยังไม่มีประวัติการปรับสต๊อกของเสีย</TableCell>
              </TableRow>
            ) : (
              rows.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50/70">
                  <td className="whitespace-nowrap">
                    <span className="doc-no text-fg block">{r.adjustNumber}</span>
                    <span className="text-sub text-muted-foreground block">{formatListDateTime(r.createdAt)}</span>
                    <span className="text-sub text-muted-foreground block">โดย {r.userName}</span>
                  </td>
                  <td className="min-w-44">
                    <span className="font-medium text-fg line-clamp-2 break-words" title={r.productName}>{r.productName}</span>
                    <span className="text-sub text-muted-foreground doc-no">{r.sku || '-'}</span>
                  </td>
                  <td>
                    <span className="line-clamp-2 break-words" title={r.supplierName}>{r.supplierName}</span>
                  </td>
                  <td className="text-center whitespace-nowrap">
                    <StatusChip tone={KIND_TONE[r.kind] || 'neutral'}>{KIND_SHORT[r.kind] || CLAIM_STOCK_KIND_LABEL[r.kind] || r.kind}</StatusChip>
                    {r.deductedFromStock && <span className="block text-sub text-muted-foreground mt-0.5">หักจากสต๊อกปกติ</span>}
                  </td>
                  <td className={`text-right tabular-nums whitespace-nowrap font-medium ${r.quantity < 0 ? 'text-danger' : 'text-fg'}`}>
                    {r.quantity > 0 ? '+' : ''}{formatQty(r.quantity, { grouping: true })} <span className="text-sub text-muted-foreground">{r.baseUnitName}</span>
                    {r.unitFactor > 1 && (
                      <span className="block text-sub font-normal text-muted-foreground">
                        ({formatQty(r.enteredQuantity)} {r.unitName})
                      </span>
                    )}
                    <span className="block text-sub font-normal text-muted-foreground">
                      {formatQty(r.previousQuantity, { grouping: true })} ➔ {formatQty(r.newQuantity, { grouping: true })}
                    </span>
                  </td>
                  <td className="min-w-40">
                    <span className="line-clamp-2 break-words" title={r.reason}>{r.reason}</span>
                    {r.returnDocId && <span className="block text-sub text-muted-foreground">ส่งคืนใน {r.returnDocId}</span>}
                  </td>
                </tr>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      {total > PAGE && (
        <div className="flex items-center justify-between px-4 py-3 bg-slate-50/70 border-t border-slate-200 text-xs">
          <div className="text-slate-500 font-medium">หน้า {page} จาก {pages} (รวม {total} รายการ)</div>
          <div className="flex items-center gap-btn">
            <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} className="h-7 w-7 p-0" aria-label="หน้าก่อน">
              <ChevronLeft className="w-3.5 h-3.5" />
            </Button>
            <span className="px-2 tabular-nums font-bold text-slate-700">{page} / {pages}</span>
            <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages} className="h-7 w-7 p-0" aria-label="หน้าถัดไป">
              <ChevronRight className="w-3.5 h-3.5" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
