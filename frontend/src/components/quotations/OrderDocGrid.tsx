'use client';

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { PriceLevel } from '@shared/price-level';
import { formatCurrency, cn } from '@/lib/utils';
import { formatQty } from '@/lib/qty';
import { searchProductPage } from '@/components/products/ProductSearchPicker';
import { GridProductSearchDialog } from '@/components/products/GridProductSearchDialog';
import {
  chooseDocProduct, docProductBlock, docRowDiscount, docRowError, docRowTotal, docUnits, duplicateOf, exactDocUnit, docNum,
  rowDocUnits, stepDocCell, withBlankDocRow,
  type DocCol, type DocProduct, type DocRow, type DocUnit,
} from './order-doc-grid';

export interface OrderDocGridHandle {
  /** focus the code cell of the empty row at the bottom (F2) */
  focusNewRow: () => void;
  /** focus a row's cell (a save error) */
  focusCell: (rowIdx: number, col: DocCol) => void;
}

interface Props {
  rows: DocRow[];
  setRows: (update: (prev: DocRow[]) => DocRow[]) => void;
  level: PriceLevel;
  readOnly?: boolean;
}

const cellCls =
  'h-9 w-full min-w-0 rounded-md border border-transparent bg-transparent px-2 text-body text-fg outline-none hover:border-slate-200 focus:border-primary focus:bg-white focus:ring-2 focus:ring-primary/20 disabled:hover:border-transparent';
const errCls = ' border-rose-400 bg-rose-50/60';

/**
 * Lines of a ใบเสนอราคา / บิลสั่งของ (docs/quotations-and-picking-check.md), typed like the PO grid
 * (docs/po-grid-entry.md): one row per line + always an empty row at the bottom. Enter moves code -> (name while no
 * product) -> qty -> unit -> price -> discount -> next row's code; Shift+Enter goes back; Ctrl+Delete deletes the row;
 * ↑/↓ in the unit cell change the unit. Enter in a code cell: an exact SKU / barcode / pack barcode picks the product
 * (a pack barcode also its unit), anything else opens the search popup with that text. Prices are the customer's
 * level (shared shopUnits); the discount cell: "5" = 5 baht off each unit, "5%" = 5 percent.
 */
export const OrderDocGrid = forwardRef<OrderDocGridHandle, Props>(function OrderDocGrid({ rows, setRows, level, readOnly }, handle) {
  const cells = useRef(new Map<string, HTMLElement>());
  const pendingFocus = useRef<{ key: string; col: DocCol } | null>(null);
  const [search, setSearch] = useState<{ rowKey: string; col: DocCol; q: string } | null>(null);
  const [errors, setErrors] = useState<Record<string, DocCol | undefined>>({});
  const busy = useRef(false);
  const rowsRef = useRef(rows);
  useEffect(() => { rowsRef.current = rows; });

  const ref = (key: string, col: DocCol) => (el: HTMLElement | null) => {
    const k = `${key}:${col}`;
    if (el) cells.current.set(k, el);
    else cells.current.delete(k);
  };
  const focusCell = useCallback((key: string, col: DocCol) => {
    const el = cells.current.get(`${key}:${col}`);
    if (!el || (el as HTMLInputElement).disabled) return false;
    el.focus();
    if (el instanceof HTMLInputElement) el.select();
    el.scrollIntoView({ block: 'nearest' });
    return document.activeElement === el;
  }, []);
  useLayoutEffect(() => {
    const f = pendingFocus.current;
    if (f && focusCell(f.key, f.col)) pendingFocus.current = null;
  });
  const focusLater = (key: string, col: DocCol) => {
    pendingFocus.current = { key, col };
    let tries = 0;
    const retry = () => {
      const f = pendingFocus.current;
      if (!f) return;
      if (focusCell(f.key, f.col)) pendingFocus.current = null;
      else if (++tries < 10) requestAnimationFrame(retry);
      else pendingFocus.current = null;
    };
    requestAnimationFrame(retry);
  };

  useImperativeHandle(handle, () => ({
    focusNewRow: () => {
      const list = rowsRef.current;
      const last = list[list.length - 1];
      if (last) focusLater(last.key, 'code');
    },
    focusCell: (rowIdx, col) => {
      const r = rowsRef.current[rowIdx];
      if (!r) return;
      setErrors((x) => ({ ...x, [r.key]: col }));
      focusLater(r.key, col);
    },
  }));

  const patchRow = (key: string, patch: Partial<DocRow>) =>
    setRows((prev) => withBlankDocRow(prev.map((r) => (r.key === key ? { ...r, ...patch } : r))));

  /** a picked product: the row takes it, or an existing row of the same product + unit gets one more */
  const choose = (key: string, product: DocProduct, unit: DocUnit | null) => {
    const why = docProductBlock(product, level);
    if (why) {
      toast.error(`${product.name}: ${why}`);
      focusLater(key, 'code');
      return;
    }
    const units = docUnits(product, level);
    const u = (unit && units.find((x) => x.id === unit.id)) || units[0];
    const list = rowsRef.current;
    const same = list.find((r) => r.key !== key && r.productId === product.id && r.unitId === u.id);
    if (same) {
      setRows((prev) => withBlankDocRow(prev
        .map((r) => (r.key === same.key ? { ...r, qty: String((docNum(r.qty) || 0) + 1) } : r))
        .filter((r) => r.key !== key || r.productId)
        .map((r) => (r.key === key ? { ...r, code: r.sku, name: '' } : r))));
      toast.info(`"${product.name}" มีอยู่แล้ว — เพิ่มจำนวนในแถวเดิม`);
      focusLater(same.key, 'qty');
      return;
    }
    setRows((prev) => withBlankDocRow(prev.map((r) => (r.key === key ? chooseDocProduct(r, product, u) : r))));
    setErrors((e) => ({ ...e, [key]: undefined }));
    focusLater(key, 'qty');
  };

  const move = (rowIdx: number, col: DocCol, dir: 1 | -1) => {
    const list = rowsRef.current;
    const to = stepDocCell(list, { row: rowIdx, col }, dir);
    if (to) focusCell(list[to.row].key, to.col);
  };

  const deleteRow = (rowIdx: number) => {
    const list = rowsRef.current;
    if (!list[rowIdx]) return;
    const next = withBlankDocRow(list.filter((_, i) => i !== rowIdx));
    setRows(() => next);
    focusLater(next[Math.min(rowIdx, next.length - 1)].key, 'code');
  };

  const codeEnter = async (rowIdx: number) => {
    const r = rowsRef.current[rowIdx];
    const text = r.code.trim();
    if (r.productId && (text === r.sku || !text)) {
      if (!text) patchRow(r.key, { code: r.sku });
      return move(rowIdx, 'code', 1);
    }
    if (!text) {
      if (r.name.trim()) setSearch({ rowKey: r.key, col: 'code', q: r.name.trim() });
      return;
    }
    if (busy.current) return;
    busy.current = true;
    try {
      const exact = await searchProductPage<DocProduct>(text, { exact: true, status: 'active', limit: 5 }).catch(() => [] as DocProduct[]);
      const hits = exact.map((p) => ({ p, unit: exactDocUnit(p, text, level) })).filter((h) => h.unit);
      if (hits.length === 1) choose(r.key, hits[0].p, hits[0].unit);
      else setSearch({ rowKey: r.key, col: 'code', q: text });
    } finally {
      busy.current = false;
    }
  };

  const setUnit = (r: DocRow, u: DocUnit) => {
    patchRow(r.key, { unitId: u.id, unitName: u.name, factor: u.factor, ...(u.price !== null ? { price: String(u.price), priceEdited: false } : {}) });
  };

  const onCellKey = (rowIdx: number, col: DocCol) => (e: KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing) return;
    const r = rowsRef.current[rowIdx];
    if (e.key === 'Delete' && e.ctrlKey) {
      e.preventDefault();
      deleteRow(rowIdx);
      return;
    }
    if (col === 'unit' && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey) {
      e.preventDefault();
      const opts = rowDocUnits(r, level);
      if (!r.productId || opts.length < 2) return;
      const at = Math.max(0, opts.findIndex((u) => u.id === r.unitId));
      setUnit(r, opts[(at + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length]);
      return;
    }
    if (e.key !== 'Enter' || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (e.shiftKey) return move(rowIdx, col, -1);
    if (col === 'code') return void codeEnter(rowIdx);
    if (col === 'name') {
      if (!r.productId && r.name.trim()) setSearch({ rowKey: r.key, col: 'name', q: r.name.trim() });
      else if (r.productId) move(rowIdx, col, 1);
      return;
    }
    if (!r.productId) return void focusCell(r.key, 'code');
    const err = docRowError(r);
    if (err && err.col === col) {
      setErrors((x) => ({ ...x, [r.key]: col }));
      toast.error(`แถว ${rowIdx + 1}: ${err.message}`);
      return;
    }
    setErrors((x) => ({ ...x, [r.key]: undefined }));
    move(rowIdx, col, 1);
  };

  const searchRow = search ? rows.find((r) => r.key === search.rowKey) : null;
  const filled = rows.filter((r) => r.productId).length;

  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-slate-200 bg-white" data-testid="doc-grid">
      <table className="entry-grid w-full table-fixed border-collapse text-body">
        <colgroup>
          <col className="w-12" />
          <col className="w-[13%]" />
          <col />
          <col className="w-[8%]" />
          <col className="w-[11%]" />
          <col className="w-[10%]" />
          <col className="w-[9%]" />
          <col className="w-[11%]" />
          <col className="w-10" />
        </colgroup>
        <thead className="sticky top-0 z-10 bg-slate-100 text-th font-medium text-slate-600">
          <tr className="h-10 border-b border-slate-200">
            <th className="px-2 text-center font-medium">ลำดับ</th>
            <th className="px-2 text-left font-medium whitespace-nowrap" title="รหัสสินค้า / บาร์โค้ด">รหัส/บาร์โค้ด</th>
            <th className="px-2 text-left font-medium">สินค้า</th>
            <th className="px-2 text-right font-medium">จำนวน</th>
            <th className="px-2 text-left font-medium">หน่วย</th>
            <th className="px-2 text-right font-medium whitespace-nowrap">ราคา/หน่วย</th>
            <th className="px-2 text-right font-medium whitespace-nowrap" title="ส่วนลด: 5 = ลด 5 บาทต่อหน่วย, 5% = ลด 5% ของรายการ">ส่วนลด</th>
            <th className="px-2 text-right font-medium">รวม</th>
            <th className="px-1"><span className="sr-only">ลบ</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            if (readOnly && !r.productId) return null;
            const has = !!r.productId;
            const err = has ? docRowError(r) : null;
            const marked = errors[r.key];
            const bad = (c: DocCol) => (marked === c || (err && err.col === c && (c !== 'qty' || r.qty !== '')) ? errCls : '');
            const units = rowDocUnits(r, level);
            const dup = has ? duplicateOf(rows, i) : -1;
            const disc = docRowDiscount(r);
            const label = r.productName || `แถว ${i + 1}`;
            return (
              <tr
                key={r.key}
                data-testid={has ? 'doc-line' : 'doc-line-new'}
                data-empty={has ? undefined : 'true'}
                className={cn('h-12 border-b border-slate-100 align-middle hover:bg-slate-50/60', !r.active && 'bg-rose-50')}
              >
                <td className="px-2 text-center text-slate-500 tabular-nums" data-cell="no">{has ? i + 1 : ''}</td>
                <td className="px-1" data-cell="code" data-label="รหัส/บาร์โค้ด">
                  <input
                    ref={ref(r.key, 'code')}
                    data-testid={`doc-cell-code-${i}`}
                    aria-label={`รหัสสินค้า/บาร์โค้ด แถว ${i + 1}`}
                    autoComplete="off"
                    disabled={readOnly}
                    className={cellCls + ' tabular-nums' + bad('code')}
                    value={r.code}
                    placeholder={has || readOnly ? '' : 'รหัส / บาร์โค้ด'}
                    onChange={(e) => patchRow(r.key, { code: e.target.value })}
                    onKeyDown={onCellKey(i, 'code')}
                    onBlur={() => { const now = rowsRef.current.find((x) => x.key === r.key); if (now?.productId && !now.code.trim()) patchRow(r.key, { code: now.sku }); }}
                  />
                </td>
                <td className="min-w-0 px-1" data-cell="name">
                  {has ? (
                    <div className="flex min-w-0 items-center gap-2 px-2" title={r.productName}>
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 font-semibold leading-tight text-fg">{r.productName}</span>
                        {!r.active && <span className="block text-xs font-bold text-rose-700">ปิดขาย/ถูกลบแล้ว — ลบออกก่อนเปลี่ยนเป็นบิล</span>}
                      </span>
                      {dup >= 0 && <span className="shrink-0 text-sub text-warn">ซ้ำแถว {dup + 1}</span>}
                      {r.product && (
                        <span className="shrink-0 text-sub text-muted-foreground tabular-nums" title={`คงเหลือ ${formatQty(Number(r.product.stock ?? 0))} ${r.product.unit || 'ชิ้น'}`}>
                          <span className="hidden xl:inline">คงเหลือ </span>{formatQty(Number(r.product.stock ?? 0))}
                        </span>
                      )}
                    </div>
                  ) : (
                    <input
                      ref={ref(r.key, 'name')}
                      data-testid={`doc-cell-name-${i}`}
                      aria-label={`ชื่อสินค้า แถว ${i + 1}`}
                      autoComplete="off"
                      disabled={readOnly}
                      className={cellCls + bad('name')}
                      value={r.name}
                      placeholder={readOnly ? '' : 'หรือพิมพ์ชื่อสินค้าแล้วกด Enter เพื่อค้นหา'}
                      onChange={(e) => patchRow(r.key, { name: e.target.value })}
                      onKeyDown={onCellKey(i, 'name')}
                    />
                  )}
                </td>
                <td className="px-1" data-cell="qty" data-label="จำนวน">
                  <input
                    ref={ref(r.key, 'qty')}
                    data-testid={`doc-cell-qty-${i}`}
                    aria-label={`จำนวน ${label}`}
                    inputMode="numeric"
                    autoComplete="off"
                    disabled={!has || readOnly}
                    className={cellCls + ' text-right tabular-nums' + (has ? '' : ' opacity-0') + bad('qty')}
                    value={r.qty}
                    onChange={(e) => patchRow(r.key, { qty: e.target.value })}
                    onKeyDown={onCellKey(i, 'qty')}
                  />
                </td>
                <td className="px-1" data-cell="unit" data-label="หน่วย">
                  <select
                    ref={ref(r.key, 'unit')}
                    data-testid={`doc-cell-unit-${i}`}
                    aria-label={`หน่วย ${label}`}
                    disabled={!has || readOnly}
                    title={r.factor > 1 ? `${r.unitName} ละ ${r.factor} ${r.product?.unit || 'ชิ้น'}` : undefined}
                    className={cellCls + ' cursor-pointer pr-1 disabled:cursor-default' + (has ? '' : ' opacity-0')}
                    value={String(Math.max(0, units.findIndex((u) => u.id === r.unitId)))}
                    onChange={(e) => setUnit(r, units[Number(e.target.value)])}
                    onKeyDown={onCellKey(i, 'unit')}
                  >
                    {units.map((u, k) => (
                      <option key={`${u.id}-${u.factor}`} value={String(k)}>
                        {u.factor > 1 ? `${u.name} ×${u.factor}` : u.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-1" data-cell="price" data-label="ราคา/หน่วย">
                  <input
                    ref={ref(r.key, 'price')}
                    data-testid={`doc-cell-price-${i}`}
                    aria-label={`ราคา ${label}`}
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={!has || readOnly}
                    className={cellCls + ' text-right tabular-nums' + (has ? '' : ' opacity-0') + bad('price')}
                    value={r.price}
                    onChange={(e) => patchRow(r.key, { price: e.target.value, priceEdited: true })}
                    onKeyDown={onCellKey(i, 'price')}
                  />
                </td>
                <td className="px-1" data-cell="disc" data-label="ส่วนลด">
                  <input
                    ref={ref(r.key, 'discount')}
                    data-testid={`doc-cell-discount-${i}`}
                    aria-label={`ส่วนลด ${label}`}
                    autoComplete="off"
                    disabled={!has || readOnly}
                    title="5 = ลด 5 บาทต่อหน่วย, 5% = ลด 5%"
                    placeholder={has && !readOnly ? '0' : ''}
                    className={cellCls + ' text-right tabular-nums placeholder:text-slate-300' + (has ? '' : ' opacity-0') + bad('discount')}
                    value={r.discount}
                    onChange={(e) => patchRow(r.key, { discount: e.target.value })}
                    onKeyDown={onCellKey(i, 'discount')}
                  />
                </td>
                <td className="px-2 text-right tabular-nums" data-cell="total" data-label="รวม" data-testid={`doc-cell-total-${i}`}>
                  {has && (
                    <>
                      <span className="block font-semibold">{formatCurrency(docRowTotal(r))}</span>
                      {disc > 0 && <span className="block text-xs text-emerald-700">ลด {formatCurrency(disc)}</span>}
                    </>
                  )}
                </td>
                <td className="px-1 text-center" data-cell="del">
                  {!readOnly && (has || r.code || r.name) && (
                    <button
                      type="button"
                      tabIndex={-1}
                      data-testid={`doc-row-delete-${i}`}
                      onClick={() => deleteRow(i)}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-rose-50 hover:text-danger"
                      title="ลบแถว (Ctrl+Delete)"
                      aria-label={`ลบ ${label}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
          {readOnly && filled === 0 && (
            <tr><td colSpan={9} className="px-2 py-6 text-center text-slate-500">ไม่มีสินค้า</td></tr>
          )}
        </tbody>
      </table>
      {search && searchRow && (
        <GridProductSearchDialog<DocProduct>
          initialQuery={search.q}
          hint="↑/↓ เลือก · Enter ใส่ในแถว · คลิกหน่วยบรรจุเพื่อเลือกหน่วยนั้น · Esc กลับไปที่ช่อง · ราคาตามระดับราคาของลูกค้า"
          unitsOf={(p) => docUnits(p, level)}
          priceOf={(p) => {
            const u = docUnits(p, level)[0];
            return u && u.price !== null ? `${formatCurrency(u.price)} / ${u.name}` : null;
          }}
          blocked={(p) => docProductBlock(p, level)}
          onPick={(p, unit) => {
            const key = search.rowKey;
            setSearch(null);
            choose(key, p, unit ? { ...unit, price: null } : null);
          }}
          onClose={() => {
            const { rowKey, col } = search;
            setSearch(null);
            focusLater(rowKey, col);
          }}
        />
      )}
    </div>
  );
});
