'use client';

import { OrderDocTabs } from '@/components/quotations/OrderDocTabs';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useRouter, useSearchParams } from 'next/navigation';
import { Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageTitleIcon } from '@/components/layout/NavIcon';
import { QuotationEditor } from '@/components/quotations/OrderDocEditor';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { formatCurrency, formatDocDate, formatListDateTime, cn } from '@/lib/utils';
import { quotationsApi, QUOTATION_STATUS_LABELS, type QuotationDetail, type QuotationRow } from '@/lib/quotations';

const FILTERS: { value: string; label: string }[] = [
  { value: 'OPEN', label: 'รออนุมัติ' },
  { value: 'CONVERTED', label: 'เปลี่ยนเป็นบิลแล้ว' },
  { value: 'CANCELLED', label: 'ยกเลิก' },
  { value: 'all', label: 'ทั้งหมด' },
];

/**
 * ใบเสนอราคา (owner 2026-12-11, docs/quotations-and-picking-check.md): made in the back office, printed on A4, turned
 * into a บิลสั่งของ (/customer-orders) with one button when the customer agrees.
 */
function QuotationsInner() {
  const params = useSearchParams();
  const router = useRouter();
  const [filter, setFilter] = useState('OPEN');
  const [search, setSearch] = useState('');
  const q = useDebouncedValue(search, 300);
  const [rows, setRows] = useState<QuotationRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // undefined = closed, null = new quotation
  const [open, setOpen] = useState<string | null | undefined>(params.get('id') ?? undefined);
  const [last, setLast] = useState<string | null>(null);
  // a quotation just saved: focus its row once the reloaded list has it
  const focusAfterLoad = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ status: filter, limit: '100' });
      if (q.trim()) qs.set('search', q.trim());
      setRows((await quotationsApi.list(qs)).data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'โหลดไม่สำเร็จ');
    }
  }, [filter, q]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    const id = focusAfterLoad.current;
    if (!id || !rows?.some((r) => r.id === id)) return;
    focusAfterLoad.current = null;
    const el = document.querySelector<HTMLElement>(`[data-testid="quotation-row"][data-id="${id}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'nearest' });
  }, [rows]);

  /**
   * Saved (owner 2026-12-21: "กดบันทึกแล้วหน้าจอนิ่ง ... สำเร็จก็เด้งกลับไปหน้าหลักของใบเสนอราคา"): a clear green
   * message at the top, back to the list with the quotation picked out; "เปิดอีกครั้ง" opens it again (print / convert).
   */
  const saved = (x: QuotationDetail, created: boolean) => {
    toast.success(created ? `สร้างใบเสนอราคา ${x.quotationNo} แล้ว` : `บันทึกใบเสนอราคา ${x.quotationNo} แล้ว`, {
      id: 'quotation-saved',
      description: 'กลับมาที่รายการใบเสนอราคา · กด "เปิดอีกครั้ง" เพื่อพิมพ์หรือเปลี่ยนเป็นบิลสั่งของ',
      richColors: true,
      position: 'top-center',
      duration: 6000,
      action: { label: 'เปิดอีกครั้ง', onClick: () => { setLast(x.id); setOpen(x.id); } },
    });
    setLast(x.id);
    focusAfterLoad.current = x.id;
    setOpen(undefined);
    if (params.get('id')) router.replace('/quotations', { scroll: false });
    // the list shows it: an open quotation is under "รออนุมัติ" (or "ทั้งหมด"), the search must not hide it
    setSearch('');
    if (filter !== 'OPEN' && filter !== 'all') setFilter('OPEN');
    else void load();
  };

  const close = () => {
    const id = open;
    setOpen(undefined);
    if (params.get('id')) router.replace('/quotations', { scroll: false });
    setTimeout(() => (id ? document.querySelector<HTMLElement>(`[data-testid="quotation-row"][data-id="${id}"]`) : document.querySelector<HTMLElement>('[data-testid="new-quotation"]'))?.focus({ preventScroll: true }), 50);
  };
  const rowKeys = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="quotation-row"]'));
    if (!all.length) return;
    e.preventDefault();
    const i = all.indexOf(document.activeElement as HTMLElement);
    const next = i < 0 ? 0 : Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    all[next].focus();
    all[next].scrollIntoView({ block: 'nearest' });
  };

  // the editor takes the whole main area, like the PO screen (owner 2026-12-14); Esc / กลับ comes back to the list
  if (open !== undefined) {
    return (
      <QuotationEditor
        key={open ?? 'new'}
        id={open}
        onClose={close}
        onChanged={() => void load()}
        onSaved={saved}
        onConverted={(orderId) => router.push(`/customer-orders?id=${encodeURIComponent(orderId)}`)}
      />
    );
  }

  return (
    <div className="page-shell">
      <div className="flex flex-wrap items-center justify-between gap-btn">
        <div>
          <h1 className="page-title">
            <PageTitleIcon href="/quotations" /> ใบเสนอราคา
          </h1>
          <p className="page-subtitle">ทำใบเสนอราคาให้ลูกค้า พิมพ์ A4 — ลูกค้าตกลงแล้วกด “เปลี่ยนเป็นบิลสั่งของ” ได้ทันที (ไปจัดของต่อที่แท็บบิลสั่งของ)</p>
          <div className="mt-2"><OrderDocTabs /></div>
        </div>
        <Button data-testid="new-quotation" onClick={() => setOpen(null)} className="gap-2">
          <Plus className="h-4 w-4" /> สร้างใบเสนอราคา
        </Button>
      </div>

      <section aria-label="รายการใบเสนอราคา" className="space-y-3 min-w-0">
        <div className="flex flex-wrap items-center gap-btn">
          {FILTERS.map((f) => (
            <Button key={f.value} variant={filter === f.value ? 'default' : 'outline'} aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
              {f.label}
            </Button>
          ))}
          <div className="flex min-w-[260px] flex-1 gap-btn">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ค้นหาเลขที่ / ชื่อ / เบอร์" aria-label="ค้นหาใบเสนอราคา" />
            <Button variant="outline" onClick={() => void load()} aria-label="โหลดใหม่" title="โหลดใหม่">
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
        </div>
        {error && <p className="text-sm font-semibold text-rose-700">{error}</p>}
        {rows?.length === 0 && <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-slate-500">ไม่มีใบเสนอราคาในหัวข้อนี้</p>}
        {!!rows?.length && <p className="text-sub text-muted-foreground">↑ ↓ เลือก · Enter เปิด · ในหน้าใบเสนอราคา Esc = กลับมาที่รายการ</p>}
        <ul className="space-y-2" onKeyDown={rowKeys}>
          {rows?.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                data-testid="quotation-row"
                data-id={r.id}
                onClick={() => {
                  setLast(r.id);
                  setOpen(r.id);
                }}
                aria-current={last === r.id}
                className={cn(
                  'w-full rounded-xl border bg-white px-4 py-3 text-left shadow-xs transition hover:border-indigo-400 focus-visible:outline-2 focus-visible:outline-sky-500 focus-visible:bg-sky-50',
                  'grid gap-x-4 gap-y-1 grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[150px_minmax(0,1fr)_minmax(0,260px)_minmax(120px,auto)] lg:items-center',
                  last === r.id ? 'border-indigo-500 ring-2 ring-indigo-100' : 'border-slate-200',
                )}
              >
                <span className="min-w-0">
                  <span className="block font-semibold text-slate-900">{r.quotationNo}</span>
                  <span className="block text-xs text-slate-500">{formatListDateTime(r.createdAt)}</span>
                </span>
                <span className="min-w-0 order-3 col-span-2 lg:order-none lg:col-span-1 truncate text-slate-700">
                  {r.customer?.name || r.contactName} · {r.itemCount} รายการ{r.validUntil ? ` · ยืนราคาถึง ${formatDocDate(r.validUntil)}` : ''}
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-2 order-2 col-span-2 lg:order-none lg:col-span-1">
                  <span className={cn('rounded-full border px-2 py-0.5 text-xs font-bold whitespace-nowrap', r.status === 'OPEN' ? 'border-amber-300 bg-amber-50 text-amber-800' : r.status === 'CONVERTED' ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-slate-300 bg-slate-100 text-slate-600')}>
                    {QUOTATION_STATUS_LABELS[r.status]}
                  </span>
                  {r.order && <span className="text-sm font-semibold text-emerald-800 whitespace-nowrap">→ {r.order.orderNo}</span>}
                </span>
                <span className="text-right tabular-nums font-bold whitespace-nowrap order-1 lg:order-none">{formatCurrency(r.totalAmount)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

    </div>
  );
}

export default function QuotationsPage() {
  return (
    <Suspense fallback={null}>
      <QuotationsInner />
    </Suspense>
  );
}
