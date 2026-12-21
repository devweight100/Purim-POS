'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Ban, ChevronLeft, FileText, Printer, Save, Send, Store, Truck, UserRound, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CustomerPicker } from '@/components/online-orders/OnlineOrderDetail';
import { searchProductPage } from '@/components/products/ProductSearchPicker';
import { askConfirm } from '@/lib/ask-dialog';
import { formatCurrency, formatDocDate, cn } from '@/lib/utils';
import { normalizeLevel, onlineOrderTotals, parseDeliveryFee } from '@shared/online-shop';
import { bangkokDayKey, DAY_MS } from '@shared/bangkok-date';
import { quotationsApi, QUOTATION_STATUS_LABELS, type OrderDocBody, type QuotationDetail } from '@/lib/quotations';
import { QuotationPrintDialog } from './QuotationPrint';
import { OrderDocGrid, type OrderDocGridHandle } from './OrderDocGrid';
import {
  docRowDiscount, docRowError, docRowLine, docRowsFromLines, duplicateOf, repriceDocRows, toDocApiItems, withBlankDocRow,
  type DocProduct, type DocRow,
} from './order-doc-grid';

/**
 * One full-page form for ใบเสนอราคา and บิลสั่งของ keyed in the back office (owner 2026-12-11 / 2026-12-14,
 * docs/quotations-and-picking-check.md), laid out like the PO screen: a header strip (customer, รับเอง / ร้านไปส่ง +
 * ค่าส่ง + ที่อยู่, ยืนราคาถึง, หมายเหตุ), the line grid (OrderDocGrid: typed like the PO grid, price at the customer's
 * level, line discount) filling the window, a slim footer with the totals and save.
 * Keys: F2 = new line, F3 = member, F4 = รับเอง / ร้านไปส่ง, Ctrl+S / Ctrl+Enter = save, Esc = back to the list.
 */
type Kind = 'quotation' | 'order';

interface Customer {
  id: string;
  name: string;
  phone: string | null;
  priceLevel: number;
  deliveryFee: number | null;
}

interface FormState {
  customer: Customer | null;
  contactName: string;
  contactPhone: string;
  address: string;
  fulfillment: 'PICKUP' | 'DELIVERY';
  fee: string;
  note: string;
  validUntil: string;
  rows: DocRow[];
}

const in7days = () => bangkokDayKey(Date.now() + 7 * DAY_MS);

function fromQuotation(q: QuotationDetail): FormState {
  return {
    customer: q.customer ? { id: q.customer.id, name: q.customer.name, phone: q.customer.phone, priceLevel: q.customer.priceLevel, deliveryFee: null } : null,
    contactName: q.contactName,
    contactPhone: q.contactPhone,
    address: q.address || '',
    fulfillment: q.fulfillment,
    fee: q.fulfillment === 'DELIVERY' ? String(q.deliveryFee) : '',
    note: q.note || '',
    validUntil: q.validUntil ? bangkokDayKey(q.validUntil) : '',
    rows: withBlankDocRow(docRowsFromLines(q.items)),
  };
}

const EMPTY = (kind: Kind): FormState => ({
  customer: null, contactName: '', contactPhone: '', address: '', fulfillment: 'PICKUP', fee: '', note: '',
  validUntil: kind === 'quotation' ? in7days() : '', rows: withBlankDocRow([]),
});

/** A dialog (search, member picker, confirm, print) is open: the page keys stay out of its way. */
const dialogOpen = () => !!document.querySelector('[role="dialog"], [role="alertdialog"]');

function OrderDocForm({
  kind, title, initial, readOnly, extraActions, onSave, onClose, saveLabel, header,
}: {
  kind: Kind;
  title: string;
  initial: FormState;
  readOnly?: boolean;
  extraActions?: (dirty: boolean) => React.ReactNode;
  onSave: (body: OrderDocBody) => Promise<void>;
  onClose: () => void;
  saveLabel: string;
  header?: React.ReactNode;
}) {
  const [f, setF] = useState<FormState>(initial);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  // why the last save did not go through, shown above the footer until the next save (owner 2026-12-21)
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pickCustomer, setPickCustomer] = useState(false);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const phoneRef = useRef<HTMLInputElement | null>(null);
  const feeRef = useRef<HTMLInputElement | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const memberRef = useRef<HTMLButtonElement | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const grid = useRef<OrderDocGridHandle | null>(null);
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setF(initial);
    setDirty(false);
  }

  const set = (patch: Partial<FormState>) => {
    setF((x) => ({ ...x, ...patch }));
    setDirty(true);
  };
  const setRows = useCallback((update: (prev: DocRow[]) => DocRow[]) => {
    setF((x) => ({ ...x, rows: update(x.rows) }));
    setDirty(true);
  }, []);
  const level = normalizeLevel(f.customer?.priceLevel ?? 1);
  const feeParsed = parseDeliveryFee(f.fee.trim() === '' ? 0 : f.fee);
  const fee = f.fulfillment === 'DELIVERY' ? (feeParsed.ok ? feeParsed.value ?? 0 : 0) : 0;
  const filled = f.rows.filter((r) => r.productId);
  const totals = useMemo(() => onlineOrderTotals(f.rows.filter((r) => r.productId).map(docRowLine), fee), [f.rows, fee]);
  const discountSum = filled.reduce((s, r) => s + docRowDiscount(r), 0);

  // stored lines: their products (units, level prices, stock) for the unit cell and a later member change
  useEffect(() => {
    const need = initial.rows.filter((r) => r.productId && !r.product);
    if (!need.length) return;
    let live = true;
    const bySku = new Map(need.map((r) => [r.productId!, r.sku]));
    void Promise.all([...bySku].map(([id, sku]) => searchProductPage<DocProduct>(sku, { exact: true, status: 'all', limit: 5 })
      .then((list) => list.find((p) => p.id === id) ?? null).catch(() => null)))
      .then((found) => {
        if (!live) return;
        const byId = new Map(found.filter((p): p is DocProduct => !!p).map((p) => [p.id, p]));
        // not a user change: dirty stays as it is
        setF((x) => ({ ...x, rows: x.rows.map((r) => (!r.product && r.productId && byId.has(r.productId) ? { ...r, product: byId.get(r.productId)! } : r)) }));
      });
    return () => { live = false; };
  }, [initial]);

  // where the cursor starts: the customer name of a new document, else the new line
  useEffect(() => {
    const t = setTimeout(() => {
      if (readOnly) backRef.current?.focus();
      else if (!initial.contactName && !initial.customer) nameRef.current?.focus();
      else grid.current?.focusNewRow();
    }, 0);
    return () => clearTimeout(t);
  }, [initial, readOnly]);

  const save = async () => {
    if (busy || readOnly) return;
    /** not saved: a clear red message at the top (stays 8 s) + the box above the footer, and the field to fix */
    const fail = (message: string) => {
      setSaveError(message);
      toast.error('บันทึกไม่สำเร็จ', { id: 'doc-save', description: message, richColors: true, position: 'top-center', duration: 8000 });
    };
    setSaveError(null);
    if (!f.contactName.trim() && !f.customer) {
      fail('กรุณาใส่ชื่อลูกค้า');
      nameRef.current?.focus();
      return;
    }
    if (!filled.length) {
      fail('ยังไม่มีสินค้า — พิมพ์รหัส / บาร์โค้ด / ชื่อสินค้าในแถวว่าง (F2)');
      grid.current?.focusNewRow();
      return;
    }
    for (let i = 0; i < f.rows.length; i++) {
      const r = f.rows[i];
      const err = docRowError(r);
      if (err) {
        fail(`แถว ${i + 1}: ${err.message}`);
        grid.current?.focusCell(i, err.col);
        return;
      }
      const dup = duplicateOf(f.rows, i);
      if (dup >= 0 && dup < i) {
        fail(`แถว ${i + 1}: สินค้าและหน่วยซ้ำกับแถว ${dup + 1} — รวมเป็นแถวเดียว`);
        grid.current?.focusCell(i, 'unit');
        return;
      }
    }
    if (f.fulfillment === 'DELIVERY' && !feeParsed.ok) {
      fail(feeParsed.error);
      feeRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await onSave({
        customerId: f.customer?.id ?? null,
        contactName: f.contactName.trim() || f.customer?.name || '',
        contactPhone: f.contactPhone.trim(),
        address: f.address.trim(),
        fulfillment: f.fulfillment,
        deliveryFee: fee,
        note: f.note.trim(),
        ...(kind === 'quotation' ? { validUntil: f.validUntil || null } : {}),
        items: toDocApiItems(f.rows),
      });
      setDirty(false);
    } catch (e) {
      fail(e instanceof Error && e.message ? e.message : 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ลองใหม่อีกครั้ง');
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    if (dirty && !readOnly && !(await askConfirm({ title: 'ยังไม่ได้บันทึก', description: 'กลับไปที่รายการและทิ้งการแก้ไข?', confirmLabel: 'ทิ้งการแก้ไข', danger: true }))) return;
    onClose();
  };

  const setFulfillment = (to: 'PICKUP' | 'DELIVERY') => {
    if (to === 'PICKUP') set({ fulfillment: 'PICKUP' });
    else set({ fulfillment: 'DELIVERY', fee: f.fee || (f.customer?.deliveryFee != null ? String(f.customer.deliveryFee) : '') });
  };

  // page keys (the grid's own Enter / Ctrl+Delete stay in its cells)
  const keysRef = useRef({ save, close, setFulfillment, f, readOnly });
  useEffect(() => { keysRef.current = { save, close, setFulfillment, f, readOnly }; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || dialogOpen()) return;
      const k = keysRef.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        void k.close();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'Enter' || e.code === 'KeyS')) {
        e.preventDefault();
        void k.save();
        return;
      }
      if (k.readOnly || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'F2') {
        e.preventDefault();
        grid.current?.focusNewRow();
      } else if (e.key === 'F3') {
        e.preventDefault();
        setPickCustomer(true);
      } else if (e.key === 'F4') {
        e.preventDefault();
        const to = k.f.fulfillment === 'PICKUP' ? 'DELIVERY' : 'PICKUP';
        k.setFulfillment(to);
        if (to === 'DELIVERY') setTimeout(() => feeRef.current?.focus(), 0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** Enter in a header field: the next field, or the grid's new line */
  const enterTo = (e: React.KeyboardEvent<HTMLInputElement>, next: () => void) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    next();
  };
  const toGrid = () => grid.current?.focusNewRow();

  const fieldCls = 'h-9 rounded-md border border-slate-300 bg-white px-2 text-body text-fg outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:bg-slate-50 disabled:text-slate-600';
  const labelCls = 'flex min-w-0 items-center gap-1.5 whitespace-nowrap text-sub text-muted-foreground';

  return (
    <div
      data-testid={kind === 'quotation' ? 'quotation-editor' : 'backoffice-order-editor'}
      className="flex h-[calc(100dvh-3.5rem)] w-full max-w-full flex-col overflow-hidden bg-slate-50 lg:h-dvh max-sm:h-auto max-sm:min-h-[calc(100dvh-3.5rem)] max-sm:overflow-visible"
    >
      {/* header strip */}
      <div className="shrink-0 border-b border-slate-200 bg-white px-edge py-2" data-testid="doc-header">
        <div className="flex min-w-0 flex-wrap items-center gap-btn">
          <Button ref={backRef} variant="outline" size="sm" onClick={() => void close()} title="กลับไปที่รายการ (Esc)" data-testid="doc-back">
            <ChevronLeft /> กลับ <span className="hidden text-sub opacity-70 xl:inline">Esc</span>
          </Button>
          <h1 className="flex min-w-0 items-center gap-2 text-section font-semibold text-fg">
            <FileText className="h-5 w-5 shrink-0 text-sky-600" /> <span className="truncate">{title}</span>
          </h1>
          {header}
          <div className="ml-auto flex flex-wrap items-center gap-btn">{extraActions?.(dirty)}</div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2" aria-label="ลูกค้าและการรับของ" role="group">
          {!readOnly && (
            <Button ref={memberRef} size="sm" variant="outline" onClick={() => setPickCustomer(true)} className="gap-1" data-testid="doc-pick-member">
              <UserRound className="h-4 w-4" /> {f.customer ? 'เปลี่ยนสมาชิก' : 'เลือกสมาชิก'} <span className="text-sub opacity-70">F3</span>
            </Button>
          )}
          {f.customer && (
            <span data-testid="doc-customer" className="flex min-w-0 items-center gap-1 rounded-lg bg-emerald-50 px-2 py-1 text-sub font-semibold text-emerald-900">
              <span className="truncate">สมาชิก: {f.customer.name} · ราคาระดับ {f.customer.priceLevel}</span>
              {!readOnly && (
                <button type="button" className="ml-1 rounded px-1 text-emerald-700 hover:bg-emerald-100" onClick={() => set({ customer: null })} title="ไม่ใช้สมาชิก" aria-label="ไม่ใช้สมาชิก">
                  <X className="h-4 w-4" />
                </button>
              )}
            </span>
          )}
          <label className={labelCls} htmlFor="doc-contact-name">ชื่อลูกค้า
            <input id="doc-contact-name" ref={nameRef} disabled={readOnly} value={f.contactName} autoComplete="off"
              onChange={(e) => set({ contactName: e.target.value })} onKeyDown={(e) => enterTo(e, () => phoneRef.current?.focus())}
              placeholder={f.customer?.name || 'ชื่อลูกค้า / ผู้ติดต่อ'} className={fieldCls + ' w-44 xl:w-56'} />
          </label>
          <label className={labelCls} htmlFor="doc-contact-phone">โทร
            <input id="doc-contact-phone" ref={phoneRef} disabled={readOnly} value={f.contactPhone} inputMode="tel" autoComplete="off"
              onChange={(e) => set({ contactPhone: e.target.value })} onKeyDown={(e) => enterTo(e, toGrid)} className={fieldCls + ' w-32'} />
          </label>
          <div className="flex items-center gap-2 rounded-lg bg-slate-100 p-0.5" role="group" aria-label="การรับของ (F4)" title="F4 สลับรับเอง / ร้านไปส่ง">
            {([['PICKUP', 'รับเองที่ร้าน', Store], ['DELIVERY', 'ร้านไปส่ง', Truck]] as const).map(([v, label, Icon]) => (
              <button key={v} type="button" disabled={readOnly} aria-pressed={f.fulfillment === v} onClick={() => setFulfillment(v)}
                className={cn('flex h-8 items-center gap-1 rounded-md px-2.5 text-sub', f.fulfillment === v ? 'bg-white font-semibold text-fg shadow-sm' : 'text-muted-foreground hover:text-fg')}>
                <Icon className="h-4 w-4" /> {label}
              </button>
            ))}
            {!readOnly && <span className="px-1 text-sub text-subtle">F4</span>}
          </div>
          {f.fulfillment === 'DELIVERY' && (
            <>
              <label className={labelCls} htmlFor="doc-fee">ค่าส่ง
                <input id="doc-fee" ref={feeRef} disabled={readOnly} inputMode="decimal" value={f.fee} autoComplete="off" aria-invalid={!feeParsed.ok}
                  onChange={(e) => set({ fee: e.target.value })} onKeyDown={(e) => enterTo(e, () => addressRef.current?.focus())}
                  className={fieldCls + ' w-20 text-right tabular-nums' + (feeParsed.ok ? '' : ' border-rose-400 bg-rose-50')} />
              </label>
              <label className={labelCls + ' flex-1 basis-64'} htmlFor="doc-address">ที่อยู่ส่ง
                <input id="doc-address" ref={addressRef} disabled={readOnly} value={f.address} autoComplete="off"
                  onChange={(e) => set({ address: e.target.value })} onKeyDown={(e) => enterTo(e, toGrid)} className={fieldCls + ' min-w-0 flex-1'} />
              </label>
            </>
          )}
          {kind === 'quotation' && (
            <label className={labelCls} htmlFor="doc-valid-until">ยืนราคาถึง
              <input id="doc-valid-until" type="date" disabled={readOnly} value={f.validUntil}
                onChange={(e) => set({ validUntil: e.target.value })} onKeyDown={(e) => enterTo(e, toGrid)} className={fieldCls} />
            </label>
          )}
          <label className={labelCls + ' flex-1 basis-56'} htmlFor="doc-note">หมายเหตุ
            <input id="doc-note" disabled={readOnly} value={f.note} maxLength={500} autoComplete="off"
              onChange={(e) => set({ note: e.target.value })} onKeyDown={(e) => enterTo(e, toGrid)} className={fieldCls + ' min-w-0 flex-1'} />
          </label>
        </div>
      </div>

      {/* the grid */}
      <div className="flex min-h-0 w-full flex-1 flex-col px-edge py-2">
        <OrderDocGrid ref={grid} rows={f.rows} setRows={setRows} level={level} readOnly={readOnly} />
      </div>

      {saveError && (
        <div role="alert" data-testid="doc-save-error" className="mx-edge mb-2 flex shrink-0 items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-800">
          <span aria-hidden>⚠</span>
          <span className="min-w-0 flex-1">ยังไม่ได้บันทึก: {saveError}</span>
          <button type="button" onClick={() => setSaveError(null)} className="shrink-0 rounded px-1 text-rose-700 hover:bg-rose-100" aria-label="ปิดข้อความ">✕</button>
        </div>
      )}

      {/* slim footer */}
      <div className="shrink-0 border-t border-slate-200 bg-white px-edge py-2" data-testid="doc-footer">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="whitespace-nowrap text-sub text-muted-foreground" data-testid="doc-line-count">{filled.length} รายการ</span>
          {!readOnly && (
            <span className="hidden whitespace-nowrap text-sub text-subtle xl:inline">
              Enter ช่องถัดไป · Shift+Enter ย้อน · Ctrl+Delete ลบแถว · ส่วนลด 5 = ลด 5 บาท/หน่วย, 5% = ลด 5%
            </span>
          )}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-2 text-sub" data-testid="doc-totals">
            <span className="whitespace-nowrap text-muted-foreground">รวมค่าสินค้า <b className="font-medium text-fg tabular-nums">{formatCurrency(totals.subtotal + discountSum)}</b></span>
            {discountSum > 0 && (
              <span className="whitespace-nowrap text-muted-foreground" data-testid="doc-discount-total">ส่วนลด <b className="font-medium text-emerald-700 tabular-nums">-{formatCurrency(discountSum)}</b></span>
            )}
            {f.fulfillment === 'DELIVERY' && (
              <span className="whitespace-nowrap text-muted-foreground">ค่าส่ง <b className="font-medium text-fg tabular-nums">{formatCurrency(fee)}</b></span>
            )}
            <span className="whitespace-nowrap text-muted-foreground">ยอดรวม <b className="text-lg font-semibold text-fg tabular-nums" data-testid="doc-total">{formatCurrency(totals.total)}</b></span>
            {!readOnly && (
              <Button data-testid="doc-save" disabled={busy} onClick={() => void save()} title="บันทึก (Ctrl+S หรือ Ctrl+Enter)">
                <Save /> {busy ? 'กำลังบันทึก…' : saveLabel} <span className="hidden text-sub opacity-80 xl:inline">Ctrl+S</span>
              </Button>
            )}
          </div>
        </div>
      </div>

      <CustomerPicker
        open={pickCustomer}
        onClose={() => setPickCustomer(false)}
        finalFocus={memberRef}
        defaultName={f.contactName}
        defaultPhone={f.contactPhone}
        onPick={(c) => {
          // a member: the lines follow the member's price level (typed prices stay)
          set({
            customer: c,
            contactName: f.contactName || c.name,
            contactPhone: f.contactPhone || c.phone || '',
            fee: f.fulfillment === 'DELIVERY' && !f.fee && c.deliveryFee != null ? String(c.deliveryFee) : f.fee,
            rows: repriceDocRows(f.rows, normalizeLevel(c.priceLevel)),
          });
        }}
      />
    </div>
  );
}

/** "สร้างบิลสั่งของ" on /customer-orders: the order is accepted at once and opens in the order window. */
export function BackofficeOrderEditor({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [initial] = useState(() => EMPTY('order'));
  return (
    <OrderDocForm
      kind="order"
      title="สร้างบิลสั่งของ"
      initial={initial}
      saveLabel="สร้างบิลสั่งของ"
      onClose={onClose}
      onSave={async (b) => {
        const o = await quotationsApi.createOrder(b);
        toast.success(`สร้างบิลสั่งของ ${o.orderNo} แล้ว`);
        onCreated(o.id);
      }}
    />
  );
}

/**
 * New / open quotation (id null = new). OPEN: editable, print, เปลี่ยนเป็นบิลสั่งของ, ยกเลิก; CONVERTED / CANCELLED:
 * read only (print stays).
 */
export function QuotationEditor({ id, onClose, onChanged, onConverted, onSaved }: {
  id: string | null;
  onClose: () => void;
  onChanged: () => void;
  onConverted: (orderId: string) => void;
  /** saved: the page goes back to the list with this quotation picked out (owner 2026-12-21) */
  onSaved: (q: QuotationDetail, created: boolean) => void;
}) {
  const [q, setQ] = useState<QuotationDetail | null>(null);
  const [initial, setInitial] = useState<FormState | null>(() => (id ? null : EMPTY('quotation')));
  const [printing, setPrinting] = useState<QuotationDetail | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    let live = true;
    quotationsApi.get(id).then(
      (x) => {
        if (!live) return;
        setQ(x);
        setInitial(fromQuotation(x));
      },
      (e) => toast.error(e instanceof Error ? e.message : 'โหลดไม่สำเร็จ'),
    );
    return () => {
      live = false;
    };
  }, [id]);

  if (!initial) return null;
  const open = !q || q.status === 'OPEN';

  const loaded = (x: QuotationDetail) => {
    setQ(x);
    setInitial(fromQuotation(x));
    onChanged();
  };

  const convert = async () => {
    if (!q) return;
    if (!(await askConfirm({ title: `เปลี่ยน ${q.quotationNo} เป็นบิลสั่งของ?`, description: 'ระบบจะสร้างบิลสั่งของตามราคาในใบเสนอราคานี้ แล้วใบเสนอราคาจะแก้ไขไม่ได้อีก', confirmLabel: 'เปลี่ยนเป็นบิลสั่งของ' }))) return;
    setBusy(true);
    try {
      const r = await quotationsApi.convert(q.id);
      toast.success(`สร้างบิลสั่งของ ${r.order.orderNo} จาก ${q.quotationNo} แล้ว`);
      loaded(r.quotation);
      onConverted(r.order.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'เปลี่ยนเป็นบิลสั่งของไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!q) return;
    if (!(await askConfirm({ title: `ยกเลิกใบเสนอราคา ${q.quotationNo}?`, confirmLabel: 'ยกเลิกใบเสนอราคา', danger: true }))) return;
    setBusy(true);
    try {
      loaded(await quotationsApi.cancel(q.id));
      toast.success(`ยกเลิก ${q.quotationNo} แล้ว`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'ยกเลิกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <OrderDocForm
        kind="quotation"
        title={q ? `ใบเสนอราคา ${q.quotationNo}` : 'สร้างใบเสนอราคา'}
        initial={initial}
        readOnly={!open}
        saveLabel={q ? 'บันทึก' : 'สร้างใบเสนอราคา'}
        onClose={onClose}
        header={q && (
          <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="quotation-status">
            <span className={cn('rounded-full border px-2 py-0.5 font-bold', q.status === 'OPEN' ? 'border-amber-300 bg-amber-50 text-amber-800' : q.status === 'CONVERTED' ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-slate-300 bg-slate-100 text-slate-600')}>
              {QUOTATION_STATUS_LABELS[q.status]}
            </span>
            {q.order && <span className="font-semibold text-emerald-800">บิลสั่งของ {q.order.orderNo}</span>}
            <span className="text-slate-500">ทำเมื่อ {formatDocDate(q.createdAt)}{q.createdBy ? ` โดย ${q.createdBy.name}` : ''}</span>
          </div>
        )}
        onSave={async (b) => {
          const x = q ? await quotationsApi.update(q.id, b) : await quotationsApi.create(b);
          onSaved(x, !q);
        }}
        extraActions={(dirty) => q && (
          <>
            <Button variant="outline" disabled={dirty} title={dirty ? 'บันทึกก่อนพิมพ์' : undefined} onClick={() => setPrinting(q)} className="gap-1" data-testid="quotation-print-open">
              <Printer className="h-4 w-4" /> พิมพ์ A4
            </Button>
            {open && (
              <>
                <Button data-testid="quotation-convert" disabled={busy || dirty} title={dirty ? 'บันทึกก่อน' : undefined} onClick={() => void convert()} className="gap-1 bg-emerald-600 hover:bg-emerald-700">
                  <Send className="h-4 w-4" /> เปลี่ยนเป็นบิลสั่งของ
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => void cancel()} className="gap-1 border-rose-300 text-rose-700">
                  <Ban className="h-4 w-4" /> ยกเลิกใบเสนอราคา
                </Button>
              </>
            )}
          </>
        )}
      />
      <QuotationPrintDialog q={printing} onClose={() => setPrinting(null)} />
    </>
  );
}
