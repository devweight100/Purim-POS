'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Loader2, PackagePlus, Search } from 'lucide-react';
import { poUnitOptions } from '@shared/po-calc';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { searchProductPage } from '@/components/products/ProductSearchPicker';
import { SearchMatchHint } from '@/components/common/SearchMatchHint';
import { formatCurrency } from '@/lib/utils';
import { formatQty } from '@/lib/qty';

/** A search row as the grids read it (a GET /products/page row). */
export interface GridSearchProduct {
  id: string;
  name: string;
  sku: string;
  unit?: string | null;
  stock?: number | string | null;
  costPrice?: number | string | null;
  barcodes?: Array<string | { barcode?: string | null }>;
  packagingUnits?: Array<{ id?: string | null; name?: string | null; qtyPerPrev?: number | string | null; barcode?: string | null }>;
}

/** A pack chip of a row: picks the row in that unit. */
export interface GridSearchUnit { id: string | null; name: string; factor: number }

const barcodeText = (p: GridSearchProduct) =>
  (p.barcodes || []).map((b) => (typeof b === 'string' ? b : b?.barcode || '')).filter(Boolean).slice(0, 2).join(', ');

/**
 * Product search popup of the entry grids (PO grid, docs/po-grid-entry.md; ใบเสนอราคา / บิลสั่งของ,
 * docs/quotations-and-picking-check.md): opened by Enter in a code / name cell with the typed text already in the box;
 * server search (GET /products/page, active products, the same search as the products page). ↑/↓ move, Enter picks
 * (base unit), a pack chip picks that pack, Esc goes back to the cell.
 * Default (PO): every pack as a chip and the cost on the right. A sales grid passes `unitsOf` (the units it sells at
 * the customer's price level), `priceOf` (the selling price shown) and `blocked` (rows that cannot be sold).
 */
export function GridProductSearchDialog<P extends GridSearchProduct>({ initialQuery, supplierId = null, supplierName, onPick, onClose, unitsOf, priceOf, blocked, hint, onCreateNew }: {
  initialQuery: string;
  supplierId?: string | null;
  supplierName?: string | null;
  onPick: (p: P, unit: GridSearchUnit | null) => void;
  onClose: () => void;
  /** units of a row (base first); the chips are the units after the first */
  unitsOf?: (p: P) => GridSearchUnit[];
  /** price text on the right of a row (instead of the cost) */
  priceOf?: (p: P) => string | null;
  /** why a row cannot be picked (shown on the row), or null */
  blocked?: (p: P) => string | null;
  hint?: string;
  /** PO grid: "เพิ่มสินค้าใหม่" (Alt+N) opens the product window with the typed text (docs/po-new-product.md) */
  onCreateNew?: (query: string) => void;
}) {
  const listId = useId();
  const [q, setQ] = useState(initialQuery);
  const [onlySupplier, setOnlySupplier] = useState(false);
  const [rows, setRows] = useState<P[]>([]);
  const [loading, setLoading] = useState(!!initialQuery.trim());
  const [active, setActive] = useState(0);
  const seq = useRef(0);
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const text = q.trim();
    if (!text) return;
    const my = ++seq.current;
    const t = setTimeout(() => {
      searchProductPage<P>(text, { limit: 30, status: 'active', supplierId: onlySupplier ? supplierId : null })
        .then((data) => { if (my === seq.current) { setRows(data); setActive(0); } })
        .catch(() => { if (my === seq.current) setRows([]); })
        .finally(() => { if (my === seq.current) setLoading(false); });
    }, 180);
    return () => clearTimeout(t);
  }, [q, onlySupplier, supplierId]);

  const restart = () => {
    // rows of the previous text are never picked by an Enter typed before the new rows arrive
    setRows([]);
    setActive(0);
  };
  const change = (v: string) => {
    setQ(v);
    restart();
    if (v.trim()) setLoading(true);
    else { seq.current++; setLoading(false); }
  };
  const toggleScope = () => {
    setOnlySupplier((v) => !v);
    restart();
    if (q.trim()) setLoading(true);
    inputRef.current?.focus();
  };

  const move = (dir: 1 | -1) => {
    if (!rows.length) return;
    const i = (active + dir + rows.length) % rows.length;
    setActive(i);
    listRef.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const p = rows[active];
      if (p && !loading && !blocked?.(p)) onPick(p, null);
    } else if (e.altKey && (e.key === 's' || e.key === 'S' || e.key === 'ห')) {
      e.preventDefault();
      toggleScope();
    } else if (onCreateNew && e.altKey && (e.key === 'n' || e.key === 'N' || e.key === 'ื' || e.code === 'KeyN')) {
      e.preventDefault();
      onCreateNew(q);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent
        data-testid="po-search-dialog"
        className="flex max-h-[calc(100dvh-2rem)] w-[min(820px,calc(100vw-2rem))] max-w-none flex-col gap-3 bg-white p-4 sm:max-w-none"
        initialFocus={() => inputRef.current || true}
        finalFocus={false}
      >
        <DialogHeader className="pr-10">
          <DialogTitle>ค้นหาสินค้า</DialogTitle>
          <DialogDescription className="text-sub">{hint ?? '↑/↓ เลือก · Enter ใส่ในแถว · คลิกหน่วยบรรจุเพื่อสั่งเป็นหน่วยนั้น · Esc กลับไปที่ช่อง'}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              ref={inputRef}
              autoFocus
              type="text"
              role="combobox"
              aria-label="ค้นหาสินค้า"
              aria-expanded
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={rows[active] ? `${listId}-${active}` : undefined}
              data-testid="po-search-input"
              value={q}
              placeholder="พิมพ์ชื่อ / รหัส / บาร์โค้ด / ชื่อหรือรหัสของผู้ขาย"
              onChange={(e) => change(e.target.value)}
              onKeyDown={onKeyDown}
              className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-9 text-sm text-fg outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            />
            {loading && <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-slate-400" />}
          </div>
          {supplierId && (
            <label className="flex h-10 min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 text-sub text-muted-foreground" title={supplierName || undefined}>
              <input type="checkbox" checked={onlySupplier} onChange={toggleScope} className="h-4 w-4 accent-primary" />
              เฉพาะสินค้าของผู้จำหน่ายนี้ (Alt+S)
            </label>
          )}
        </div>
        <ul
          id={listId}
          ref={listRef}
          role="listbox"
          aria-label="ผลการค้นหาสินค้า"
          className="min-h-40 flex-1 overflow-y-auto rounded-xl border border-slate-200 p-1"
        >
          {!q.trim() && <li className="px-3 py-6 text-center text-muted-foreground">พิมพ์ชื่อ รหัส หรือบาร์โค้ดเพื่อค้นหา</li>}
          {q.trim() && loading && rows.length === 0 && <li className="px-3 py-6 text-center text-muted-foreground">กำลังค้นหา...</li>}
          {q.trim() && !loading && rows.length === 0 && (
            <li className="px-3 py-6 text-center text-muted-foreground">
              ไม่พบสินค้า &quot;{q.trim()}&quot;{onlySupplier ? ' ของผู้จำหน่ายนี้ (Alt+S ค้นหาทั้งหมด)' : ''}
              {onCreateNew && <span className="mt-1 block">ยังไม่มีในระบบ? กด &quot;เพิ่มสินค้าใหม่&quot; ด้านล่าง (Alt+N)</span>}
            </li>
          )}
          {rows.map((p, i) => {
            const packs: GridSearchUnit[] = (unitsOf ? unitsOf(p) : poUnitOptions(p.unit, p.packagingUnits)).slice(1);
            const bc = barcodeText(p);
            const cost = Number(p.costPrice);
            const why = blocked?.(p) ?? null;
            const price = priceOf ? priceOf(p) : null;
            return (
              <li
                key={p.id}
                id={`${listId}-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === active}
                aria-disabled={why ? true : undefined}
                data-testid="po-search-option"
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => { if (!why) onPick(p, null); }}
                className={`flex items-start justify-between gap-3 rounded-lg px-3 py-2 ${why ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} ${i === active ? 'bg-sky-50 ring-1 ring-sky-300' : 'hover:bg-slate-50'}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-medium text-fg">{p.name}</span>
                  <SearchMatchHint product={p} query={q} />
                  <span className="block truncate text-sub text-muted-foreground">
                    {p.sku}{bc ? ` · ${bc}` : ''}
                  </span>
                  {why && <span className="block text-sub font-medium text-danger">{why}</span>}
                  {!why && packs.length > 0 && (
                    <span className="mt-1 flex flex-wrap gap-1.5">
                      {packs.map((u) => (
                        <button
                          key={`${u.id}-${u.name}-${u.factor}`}
                          type="button"
                          tabIndex={-1}
                          data-testid="po-search-pack"
                          onClick={(e) => { e.stopPropagation(); onPick(p, u); }}
                          className="rounded-md border border-slate-300 bg-white px-2 py-0.5 text-sub text-fg hover:border-primary hover:text-primary"
                          title={`เลือกเป็น${u.name} (${u.factor} ${p.unit || 'ชิ้น'})`}
                        >
                          {u.name} ×{u.factor}
                        </button>
                      ))}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-right text-sub">
                  <span className="block text-fg">คงเหลือ {formatQty(Number(p.stock ?? 0))} {p.unit || 'ชิ้น'}</span>
                  {priceOf
                    ? price && <span className="block font-medium text-fg" data-testid="search-sell-price">{price}</span>
                    : Number.isFinite(cost) && cost > 0 && <span className="block text-muted-foreground">ทุน {formatCurrency(cost)}</span>}
                </span>
              </li>
            );
          })}
        </ul>
        {onCreateNew && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 text-sub text-muted-foreground">ไม่เจอสินค้าที่ต้องการ? สร้างใหม่ได้เลย แล้วเลือกเพิ่มลงแถวนี้</span>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onCreateNew(q)}
              data-testid="po-search-create"
              className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg border border-primary bg-white px-3 text-sm font-medium text-primary hover:bg-primary/5"
              title="เพิ่มสินค้าใหม่ (Alt+N)"
            >
              <PackagePlus className="h-4 w-4" /> เพิ่มสินค้าใหม่{q.trim() ? ` "${q.trim().slice(0, 30)}"` : ''} <span className="text-sub opacity-70">Alt+N</span>
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
