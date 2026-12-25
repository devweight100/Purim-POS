'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, Boxes } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { addQty, formatQty, isValidQty, mulQty, qtyInputMode, qtyStep, subQty } from '@/lib/qty';

/** A bundle that still holds stock of its own (GET /inventory/bundle-leftovers, docs/bundle-stock.md). */
export interface BundleLeftover {
  productId: string;
  name: string;
  sku: string;
  unit: string;
  ownStock: number;
  fromPo: number;
  suggestedMove: number;
  parts: { productId: string; name: string; unit: string; perSet: number; stock: number }[];
}

export const fetchBundleLeftovers = () => apiFetch<BundleLeftover[]>('/inventory/bundle-leftovers');

function LeftoverForm({ row, allowDecimal, autoFocus, onDone }: { row: BundleLeftover; allowDecimal: boolean; autoFocus: boolean; onDone: () => Promise<void> }) {
  const [move, setMove] = useState(String(row.suggestedMove));
  const [saving, setSaving] = useState(false);
  const max = Math.max(0, row.ownStock);
  const n = Number(move);
  const valid = move.trim() !== '' && isValidQty(n, { allowDecimal, min: 'nonneg' }) && n <= max;
  const cleared = valid ? subQty(row.ownStock, n) : 0;

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    try {
      await apiFetch(`/inventory/bundle-leftovers/${row.productId}/resolve`, { method: 'POST', body: JSON.stringify({ moveSets: n, expectedStock: row.ownStock }) });
      toast.success(n > 0 ? `โอน ${row.name} ${formatQty(n)} ${row.unit} เข้าสินค้าในชุดแล้ว` : `ล้างสต็อกค้างของ ${row.name} แล้ว`);
    } catch (err) {
      toast.error(`ไม่สำเร็จ: ${(err as Error | undefined)?.message || 'เกิดข้อผิดพลาด'}`);
    }
    setSaving(false);
    await onDone();
  };

  return (
    <form
      data-testid="bundle-leftover"
      className="space-y-3 rounded-xl border border-slate-200 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div>
        <p className="font-semibold text-fg">{row.name}</p>
        <p className="text-sub text-muted-foreground">
          <span className="doc-no">{row.sku}</span> · ค้างในตัวชุด {formatQty(row.ownStock, { grouping: true })} {row.unit}
          {row.fromPo > 0 && ` (รับจากใบสั่งซื้อ ${formatQty(row.fromPo, { grouping: true })})`}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor={`move-${row.productId}`} className="font-medium text-fg">เป็นของจริงที่ต้องโอนเข้าสินค้าในชุด</label>
        <Input
          id={`move-${row.productId}`}
          type="number"
          min="0"
          max={max}
          step={qtyStep(allowDecimal)}
          inputMode={qtyInputMode(allowDecimal)}
          value={move}
          autoFocus={autoFocus}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setMove(e.target.value)}
          className="w-28 border-slate-300 text-right"
        />
        <span>{row.unit}</span>
      </div>
      {valid ? (
        <ul className="space-y-1 text-sm text-fg" data-testid="bundle-leftover-preview">
          {row.parts.map((p) => (
            <li key={p.productId} className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate" title={p.name}>{p.name}</span>
              <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                {formatQty(p.stock, { grouping: true })} <ArrowRight className="h-3.5 w-3.5 text-subtle" /> <b className="font-medium">{formatQty(addQty(p.stock, mulQty(p.perSet, n)), { grouping: true })}</b> {p.unit}
              </span>
            </li>
          ))}
          {cleared !== 0 && (
            <li className="text-warn">อีก {formatQty(cleared, { grouping: true })} {row.unit} ไม่นับเป็นของจริง จะถูกล้างออกจากตัวชุด</li>
          )}
        </ul>
      ) : (
        <p role="alert" className="text-sm text-danger">ใส่จำนวน 0 ถึง {formatQty(max, { grouping: true })}</p>
      )}
      <div className="flex justify-end">
        <Button type="submit" disabled={!valid || saving} className="bg-indigo-600 text-white hover:bg-indigo-700">
          {saving ? 'กำลังบันทึก...' : n > 0 ? 'โอนเข้าสินค้าในชุด' : 'ล้างสต็อกค้าง'}
        </Button>
      </div>
    </form>
  );
}

/**
 * Notice + dialog of the stock page: bundles with stock left on the bundle itself. The user says how many sets are
 * real goods (they may have corrected the parts by hand already), so nothing is moved by itself.
 */
export function BundleLeftovers({ reload, allowDecimal, openRequest, onChanged }: { reload: number; allowDecimal: boolean; openRequest: number; onChanged: () => Promise<void> }) {
  const [rows, setRows] = useState<BundleLeftover[]>([]);
  const [open, setOpen] = useState(false);
  const [openSeen, setOpenSeen] = useState(openRequest);
  if (openSeen !== openRequest) {
    setOpenSeen(openRequest);
    setOpen(true);
  }
  const alive = useRef(true);

  const load = async () => {
    try {
      const list = await fetchBundleLeftovers();
      if (!alive.current) return;
      const next = Array.isArray(list) ? list : [];
      setRows(next);
      if (next.length === 0) setOpen(false);
    } catch {
      // no permission / offline: the page shows its own load error; no notice without data
      if (alive.current) setRows([]);
    }
  };

  useEffect(() => {
    alive.current = true;
    const run = async () => { await load(); };
    void run();
    return () => { alive.current = false; };
  }, [reload]);

  if (rows.length === 0) return null;
  return (
    <>
      <div role="status" data-testid="bundle-leftover-notice" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-950">
        <span className="flex min-w-0 items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>มีสินค้าจัดชุด {rows.length} รายการที่สต็อกค้างอยู่ในตัวชุด ยังไม่เข้าสินค้าในชุด</span>
        </span>
        <Button size="sm" variant="outline" className="border-amber-400 bg-white text-amber-900 hover:bg-amber-100" onClick={() => setOpen(true)}>ตรวจสอบและแก้ไข</Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] w-[95vw] max-w-[640px] flex-col overflow-hidden rounded-2xl border-slate-200 bg-white p-0 sm:w-[640px]">
          <DialogHeader className="shrink-0 border-b border-slate-200 bg-slate-50 px-6 py-4">
            <DialogTitle className="flex items-center gap-2 pr-10 text-section font-semibold text-fg"><Boxes className="h-5 w-5 text-indigo-600" /> สต็อกค้างในสินค้าจัดชุด</DialogTitle>
          </DialogHeader>
          <div className="flex-1 space-y-3 overflow-y-auto px-6 py-4">
            <p className="text-sm text-muted-foreground">สินค้าจัดชุดใช้สต็อกของสินค้าในชุด ถ้าเคยปรับเพิ่มสินค้าในชุดเองแล้ว ให้ใส่ 0 เพื่อไม่ให้นับซ้ำ</p>
            {rows.map((r, i) => (
              <LeftoverForm
                key={`${r.productId}:${r.ownStock}:${r.parts.map((p) => p.stock).join()}`}
                row={r}
                allowDecimal={allowDecimal}
                autoFocus={i === 0}
                onDone={async () => {
                  await load();
                  await onChanged();
                }}
              />
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
