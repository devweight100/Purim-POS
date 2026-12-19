'use client';

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, LayoutGrid, Search } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useProductStore } from '@/lib/store/product-store';
import { posCategoryFit, posCategoryMatches } from '@/lib/pos/category-bar';

type Category = { id: string; name: string };

const chip = 'inline-flex h-11 shrink-0 items-center rounded-xl border px-4 text-sm font-bold whitespace-nowrap transition-colors';
const chipOff = 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100';
const chipOn = 'border-primary bg-primary text-white hover:bg-primary/90';

/**
 * Categories of the touch POS on ONE row (owner 2026-12-19: the wrapped list of every category took two rows):
 * "ทั้งหมด" + the categories that fit, then "หมวดหมู่ทั้งหมด (N)" which opens a picker with every category as a
 * big tile (search, arrow keys, Enter). A chosen category that is not on the row shows on that button instead.
 * See docs/pos-touch-categories-cart.md.
 */
export function PosCategoryBar({ categories, active, onChange }: { categories: Category[]; active: string | null; onChange: (id: string | null) => void }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(categories.length);
  const [open, setOpen] = useState(false);

  // how many chips fit on the row next to "ทั้งหมด" and the picker button (measured from an invisible copy)
  useLayoutEffect(() => {
    const row = rowRef.current;
    const measure = measureRef.current;
    if (!row || !measure) return;
    const run = () => {
      const widths = Array.from(measure.children).map((el) => (el as HTMLElement).getBoundingClientRect().width);
      const [allW = 0, moreW = 0, ...catW] = widths;
      const gap = parseFloat(getComputedStyle(row).columnGap) || 8;
      setFit(posCategoryFit({ available: row.clientWidth, gap, fixed: [allW, moreW], items: catW }));
    };
    run();
    const ro = new ResizeObserver(run);
    ro.observe(row);
    return () => ro.disconnect();
  }, [categories]);

  const shown = categories.slice(0, fit);
  const activeHidden = !!active && !shown.some((c) => c.id === active);
  const activeName = categories.find((c) => c.id === active)?.name;

  return (
    <div className="relative shrink-0 border-b border-slate-200 bg-slate-50 px-edge py-3">
      <div ref={rowRef} data-testid="pos-category-bar" className="flex flex-nowrap items-center gap-btn overflow-hidden" role="toolbar" aria-label="หมวดหมู่สินค้า">
        <button type="button" aria-pressed={active === null} className={`${chip} ${active === null ? chipOn : chipOff}`} onClick={() => onChange(null)}>
          ทั้งหมด
        </button>
        {shown.map((c) => (
          <button
            key={c.id}
            type="button"
            data-testid="pos-category-chip"
            aria-pressed={active === c.id}
            className={`${chip} ${active === c.id ? chipOn : chipOff}`}
            onClick={() => onChange(c.id)}
            title={c.name}
          >
            {c.name}
          </button>
        ))}
        {(fit < categories.length || activeHidden) && (
          <button
            type="button"
            data-testid="pos-category-more"
            aria-haspopup="dialog"
            aria-pressed={activeHidden}
            className={`${chip} ml-auto gap-1.5 ${activeHidden ? chipOn : 'border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100'}`}
            onClick={() => setOpen(true)}
            title="เลือกจากหมวดหมู่ทั้งหมด"
          >
            <LayoutGrid className="h-4 w-4" />
            <span className="max-w-[12rem] truncate">{activeHidden ? activeName : `หมวดหมู่ทั้งหมด (${categories.length})`}</span>
            <ChevronDown className="h-4 w-4" />
          </button>
        )}
      </div>
      {/* invisible copy: the width of every chip, whatever is on the row now */}
      <div ref={measureRef} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 flex h-0 overflow-hidden" style={{ width: 0 }}>
        <span className={chip}>ทั้งหมด</span>
        <span className={`${chip} gap-1.5`}>
          <LayoutGrid className="h-4 w-4" />
          <span className="max-w-[12rem] truncate">{`หมวดหมู่ทั้งหมด (${categories.length})`}</span>
          <ChevronDown className="h-4 w-4" />
        </span>
        {categories.map((c) => (
          <span key={c.id} className={chip}>{c.name}</span>
        ))}
      </div>
      {/* remounted on every open: the search starts empty */}
      <PosCategoryPicker
        key={open ? 'open' : 'closed'}
        open={open}
        onOpenChange={setOpen}
        categories={categories}
        active={active}
        onPick={(id) => {
          onChange(id);
          setOpen(false);
        }}
      />
    </div>
  );
}

/** Every category as a big tile: type to search, arrows move, Enter / tap picks, Esc closes. */
function PosCategoryPicker({ open, onOpenChange, categories, active, onPick }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categories: Category[];
  active: string | null;
  onPick: (id: string | null) => void;
}) {
  const [q, setQ] = useState('');
  const gridRef = useRef<HTMLDivElement>(null);
  const products = useProductStore((s) => s.products);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of products || []) if (p.categoryId) m.set(p.categoryId, (m.get(p.categoryId) || 0) + 1);
    return m;
  }, [products]);
  const list = categories.filter((c) => posCategoryMatches(c.name, q));
  const showAll = posCategoryMatches('ทั้งหมด', q);

  const tiles = () => Array.from(gridRef.current?.querySelectorAll<HTMLButtonElement>('button') || []);
  const moveFocus = (from: HTMLElement, key: string) => {
    const all = tiles();
    const i = all.indexOf(from as HTMLButtonElement);
    if (i < 0) return;
    const cols = Math.max(1, Math.round((gridRef.current?.clientWidth || 1) / (all[0]?.getBoundingClientRect().width || 1)));
    const step = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : key === 'ArrowDown' ? cols : -cols;
    const next = all[i + step];
    if (next) next.focus();
    else if (key === 'ArrowUp') document.getElementById('pos-category-search')?.focus();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] w-[95vw] max-w-3xl flex-col gap-4 p-6" data-testid="pos-category-picker">
        <DialogHeader>
          <DialogTitle className="text-lg font-bold">เลือกหมวดหมู่สินค้า</DialogTitle>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            id="pos-category-search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); tiles()[0]?.focus(); }
              else if (e.key === 'Enter') { e.preventDefault(); tiles()[0]?.click(); }
            }}
            placeholder="พิมพ์ชื่อหมวดหมู่..."
            aria-label="ค้นหาหมวดหมู่"
            className="h-11 pl-9"
          />
        </div>
        <div
          ref={gridRef}
          className="grid min-h-0 flex-1 grid-cols-2 content-start gap-btn overflow-y-auto sm:grid-cols-3 lg:grid-cols-4"
          onKeyDown={(e) => {
            if (['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key) && e.target instanceof HTMLElement) {
              e.preventDefault();
              moveFocus(e.target, e.key);
            }
          }}
        >
          {showAll && (
            <button
              type="button"
              data-testid="pos-category-tile"
              aria-pressed={active === null}
              className={`flex min-h-14 flex-col items-start justify-center rounded-xl border px-3 py-2 text-left text-sm font-bold ${active === null ? chipOn : chipOff}`}
              onClick={() => onPick(null)}
            >
              ทั้งหมด
              <span className={`text-xs font-normal ${active === null ? 'text-white/80' : 'text-slate-500'}`}>{(products || []).length} รายการ</span>
            </button>
          )}
          {list.map((c) => (
            <button
              key={c.id}
              type="button"
              data-testid="pos-category-tile"
              aria-pressed={active === c.id}
              className={`flex min-h-14 flex-col items-start justify-center rounded-xl border px-3 py-2 text-left text-sm font-bold ${active === c.id ? chipOn : chipOff}`}
              onClick={() => onPick(c.id)}
            >
              <span className="line-clamp-2 break-words">{c.name}</span>
              <span className={`text-xs font-normal ${active === c.id ? 'text-white/80' : 'text-slate-500'}`}>{counts.get(c.id) || 0} รายการ</span>
            </button>
          ))}
          {!list.length && !showAll && <p className="col-span-full py-6 text-center text-sm text-slate-500">ไม่พบหมวดหมู่ &quot;{q}&quot;</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
