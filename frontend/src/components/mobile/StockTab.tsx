'use client';

import { SearchMatchHint } from '@/components/common/SearchMatchHint';
import { CameraSearchButton } from '@/components/camera/CameraSearchButton';
import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { LoadErrorState } from '@/components/common/LoadErrorState';
import { stockText } from '@/lib/mobile';
import { formatQty } from '@/lib/qty';
import { cn } from '@/lib/utils';
import type { LookupProduct, LookupResponse } from './types';
import { baht, Card, Chip, EmptyState, ListSkeleton } from './ui';
import { reloadMobileData, useMobileData } from './use-mobile-data';

type StockFilter = 'all' | 'low' | 'out';
const PAGE_SIZE = 20;

export const lookupUrl = (q: string, filter: StockFilter, page: number) =>
  `/products/lookup?q=${encodeURIComponent(q)}&filter=${filter}&page=${page}&limit=${PAGE_SIZE}`;

/** "สต็อก/ราคา": search products (name / SKU / barcode), stock with pack breakdown, price levels. */
export function StockTab({ onActiveUrl }: { onActiveUrl: (url: string) => void }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StockFilter>('all');
  const [pages, setPages] = useState(1);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const firstUrl = lookupUrl(query, filter, 1);
  const first = useMobileData<LookupResponse>(firstUrl);
  const counts = first.data?.meta.counts;

  // the refresh button reloads the first page of what is on screen
  useEffect(() => onActiveUrl(firstUrl), [firstUrl, onActiveUrl]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const onType = (v: string) => {
    setText(v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setQuery(v.trim());
      setPages(1);
    }, 300);
  };
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    setText('');
    setQuery('');
    setPages(1);
  };

  const filters: { key: StockFilter; label: string }[] = [
    { key: 'all', label: 'ทั้งหมด' },
    { key: 'low', label: 'ใกล้หมด' },
    { key: 'out', label: 'หมด' },
  ];

  return (
    <div className="space-y-3.5">
      <div className="sticky top-[calc(3.75rem+env(safe-area-inset-top))] z-10 -mx-4 sm:-mx-6 space-y-2.5 bg-slate-50/95 px-4 sm:px-6 pt-1 pb-2.5 backdrop-blur">
        <div className="flex flex-col md:flex-row md:items-center gap-2.5">
          <div className="flex flex-1 items-center gap-2">
            <label className="relative block min-w-0 flex-1">
              <span className="sr-only">ค้นหาสินค้า</span>
              <Search className="pointer-events-none absolute top-1/2 left-3.5 h-5 w-5 -translate-y-1/2 text-slate-400" aria-hidden />
              <input
                type="search"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                value={text}
                onChange={(e) => onType(e.target.value)}
                placeholder="ชื่อสินค้า / รหัส / บาร์โค้ด"
                data-testid="stock-search"
                className="h-12.5 w-full rounded-xl border border-slate-300 bg-white pr-12 pl-11 text-[17px] font-medium text-slate-900 outline-none placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 [&::-webkit-search-cancel-button]:hidden"
              />
              {text && (
                <button type="button" onClick={clear} aria-label="ล้างคำค้นหา" className="absolute top-0 right-0 flex h-12.5 w-12 items-center justify-center text-slate-400">
                  <X className="h-5 w-5" />
                </button>
              )}
            </label>
            <CameraSearchButton testId="stock-search-camera" className="inline-flex h-12.5 w-12.5 rounded-xl" onCode={(code) => onType(code)} />
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="กรองตามสต็อก">
            {filters.map((f) => (
              <Chip
                key={f.key}
                active={filter === f.key}
                onClick={() => {
                  setFilter(f.key);
                  setPages(1);
                }}
                testId={`stock-filter-${f.key}`}
              >
                {f.label}
                {counts ? <span className="ml-1 opacity-85">{counts[f.key].toLocaleString('th-TH')}</span> : null}
              </Chip>
            ))}
          </div>
        </div>
      </div>

      {first.error && !first.data ? (
        <LoadErrorState message={first.error} onRetry={() => reloadMobileData(firstUrl)} retrying={first.loading} />
      ) : !first.data ? (
        <ListSkeleton />
      ) : first.data.data.length === 0 ? (
        <EmptyState>{query ? `ไม่พบสินค้าที่ตรงกับ “${query}”` : filter === 'all' ? 'ยังไม่มีสินค้า' : filter === 'low' ? 'ไม่มีสินค้าใกล้หมด' : 'ไม่มีสินค้าที่หมด'}</EmptyState>
      ) : (
        <>
          <p className="px-1 text-[14px] font-medium text-slate-600">
            พบ {first.data.meta.total.toLocaleString('th-TH')} รายการ · ใกล้หมด = คงเหลือไม่เกิน {formatQty(first.data.meta.lowStockThreshold)} (หน่วยฐาน)
          </p>
          {Array.from({ length: pages }, (_, i) => (
            <ResultPage
              key={i}
              url={i === 0 ? firstUrl : lookupUrl(query, filter, i + 1)}
              query={query}
              isLast={i === pages - 1}
              onMore={() => setPages(pages + 1)}
            />
          ))}
        </>
      )}
    </div>
  );
}

function ResultPage({ url, query, isLast, onMore }: { url: string; query: string; isLast: boolean; onMore: () => void }) {
  const { data, error, loading } = useMobileData<LookupResponse>(url);
  if (error && !data) return <LoadErrorState message={error} onRetry={() => reloadMobileData(url)} retrying={loading} />;
  if (!data) return <ListSkeleton rows={2} />;
  return (
    <>
      <ul className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
        {data.data.map((p) => (
          <li key={p.id} className="flex">
            <ProductCard p={p} canViewCost={data.canViewCost} query={query} />
          </li>
        ))}
      </ul>
      {isLast && data.meta.page < data.meta.totalPages && (
        <button
          type="button"
          onClick={onMore}
          className="min-h-12.5 w-full rounded-xl border border-slate-300 bg-white text-[16px] font-bold text-indigo-700 active:bg-slate-100"
        >
          โหลดเพิ่ม ({(data.meta.total - data.meta.page * data.meta.limit).toLocaleString('th-TH')} รายการ)
        </button>
      )}
    </>
  );
}

const price = (v: number | null | undefined) => (v === null || v === undefined ? '–' : Number(v).toLocaleString('th-TH', { maximumFractionDigits: 2 }));

function ProductCard({ p, canViewCost, query }: { p: LookupProduct; canViewCost: boolean; query: string }) {
  const units = [
    { name: p.unit, size: 1, prices: p.prices },
    ...p.packs.map((u) => ({ name: u.name, size: u.factor, prices: u.prices })),
  ];
  // price levels that have a value on any unit (level 1 always)
  const levels = [0, 1, 2, 3, 4].filter((i) => i === 0 || units.some((u) => u.prices[i] !== null && u.prices[i] !== undefined));
  const level = p.stockLevel;

  return (
    <Card className="w-full p-4 flex flex-col" data-testid="stock-card">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-[18px] leading-snug font-extrabold text-slate-900">{p.name}</h3>
          <SearchMatchHint product={p} query={query} className="text-[14px]" />
          <p className="mt-0.5 truncate text-[14px] text-slate-600">
            {p.sku}
            {p.category ? ` · ${p.category}` : ''}
            {p.barcodes[0] && p.barcodes[0] !== p.sku ? ` · ${p.barcodes[0]}` : ''}
          </p>
        </div>
        {level === 'out' && <span className="shrink-0 rounded-full bg-rose-100 px-3 py-1 text-[14px] font-bold text-rose-700">หมด</span>}
        {level === 'low' && <span className="shrink-0 rounded-full bg-amber-100 px-3 py-1 text-[14px] font-bold text-amber-800">ใกล้หมด</span>}
        {p.isBundle && <span className="shrink-0 rounded-full bg-violet-100 px-3 py-1 text-[14px] font-bold text-violet-700">ชุด</span>}
      </div>

      <div className={cn('mt-2.5 rounded-xl px-3.5 py-2.5', level === 'out' ? 'bg-rose-50' : level === 'low' ? 'bg-amber-50' : 'bg-slate-50')}>
        <p className="text-[13px] font-semibold text-slate-600">คงเหลือ{p.isBundle ? ' (จัดชุดได้)' : ''}</p>
        <p className="text-[20px] font-black text-slate-900 tabular-nums" data-testid="stock-text">
          {stockText(p.stock, p.unit, p.packs)}
        </p>
      </div>

      <table className="mt-2.5 w-full table-fixed text-[16px]">
        <thead>
          <tr className="text-[13px] text-slate-600">
            <th className="w-[30%] py-1 text-left font-semibold">หน่วย</th>
            {levels.map((i) => (
              <th key={i} className="py-1 text-right font-semibold">
                {levels.length === 1 ? 'ราคาขาย' : `ราคา ${i + 1}`}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {units.map((u) => (
            <tr key={u.name + u.size} className="border-t border-slate-100">
              <td className="py-1.5 pr-1 text-slate-800">
                <span className="font-bold">{u.name}</span>
                {u.size > 1 && <span className="block text-[13px] text-slate-500">= {formatQty(u.size, { grouping: true })} {p.unit}</span>}
              </td>
              {levels.map((i) => (
                <td key={i} className={cn('py-1.5 text-right tabular-nums', i === 0 ? 'text-[17px] font-extrabold text-slate-900' : 'font-semibold text-slate-700')}>
                  {price(u.prices[i])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      {p.wholesalePrices.length > 0 && (
        <p className="mt-2 text-[14px] text-slate-700">
          ราคาส่ง:{' '}
          {p.wholesalePrices.map((w) => `ตั้งแต่ ${formatQty(w.minQuantity)} ${p.unit} ${baht(w.unitPrice)}`).join(' · ')}
        </p>
      )}
      {canViewCost && p.costPrice !== undefined && (
        <p className="mt-2 text-[14px] font-medium text-slate-600" data-testid="stock-cost">
          ทุน {baht(p.costPrice)} / {p.unit}
        </p>
      )}
    </Card>
  );
}
