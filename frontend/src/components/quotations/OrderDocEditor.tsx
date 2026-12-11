'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Ban, FileText, Plus, Printer, Send, Store, Trash2, Truck, UserRound } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CustomerPicker, ProductPicker, type DetailItem } from '@/components/online-orders/OnlineOrderDetail';
import { useProductStore } from '@/lib/store/product-store';
import { unitPriceAt } from '@/lib/pos/price-level';
import { askConfirm } from '@/lib/ask-dialog';
import { formatCurrency, formatDocDate, cn } from '@/lib/utils';
import { normalizeLevel } from '@shared/price-level';
import { onlineLineTotal, onlineOrderTotals, parseDeliveryFee } from '@shared/online-shop';
import { bangkokDayKey, DAY_MS } from '@shared/bangkok-date';
import { quotationsApi, QUOTATION_STATUS_LABELS, type OrderDocBody, type QuotationDetail } from '@/lib/quotations';
import { QuotationPrintDialog } from './QuotationPrint';

/**
 * One form for ใบเสนอราคา and บิลสั่งของ keyed in the back office (owner 2026-12-11, docs/quotations-and-picking-check.md):
 * customer (member or a name), รับเอง / ร้านไปส่ง + ค่าส่ง, lines (price at the customer's level, editable), note, and for
 * a quotation the "ยืนราคาถึง" date. Keys: F2 = add product, Ctrl+S = save, Esc = close.
 */
type Kind = 'quotation' | 'order';

type Line = DetailItem;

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
  items: Line[];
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
    items: q.items.map((i) => ({ ...i, productId: i.productId || '' })),
  };
}

const EMPTY = (kind: Kind): FormState => ({
  customer: null, contactName: '', contactPhone: '', address: '', fulfillment: 'PICKUP', fee: '', note: '',
  validUntil: kind === 'quotation' ? in7days() : '', items: [],
});

/** Price of a picked unit at the customer's level (the catalogue in memory), else the picker's retail price. */
function priceAtLevel(it: Line, level: number): number {
  const p = useProductStore.getState().products.find((x) => x.id === it.productId);
  if (!p) return it.unitPrice;
  return unitPriceAt(p, { id: it.unitId, unitName: it.unitName, factor: it.factor }, normalizeLevel(level))?.price ?? it.unitPrice;
}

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
  const [pick, setPick] = useState<'product' | 'customer' | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  // focus goes back into this window after a picker (it went to the page behind; F2 / Ctrl+S stopped working)
  const addRef = useRef<HTMLButtonElement | null>(null);
  const memberRef = useRef<HTMLButtonElement | null>(null);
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
  const level = f.customer?.priceLevel ?? 1;
  const feeParsed = parseDeliveryFee(f.fee.trim() === '' ? 0 : f.fee);
  const fee = f.fulfillment === 'DELIVERY' ? (feeParsed.ok ? feeParsed.value ?? 0 : 0) : 0;
  const totals = useMemo(() => onlineOrderTotals(f.items, fee), [f.items, fee]);

  const change = (idx: number, patch: Partial<Line>) => {
    set({
      items: f.items.map((it, i) => (i === idx ? { ...it, ...patch, total: onlineLineTotal({ quantity: patch.quantity ?? it.quantity, unitPrice: patch.unitPrice ?? it.unitPrice }) } : it)),
    });
  };

  const save = async () => {
    if (busy || readOnly) return;
    if (!f.contactName.trim() && !f.customer) {
      toast.error('กรุณาใส่ชื่อลูกค้า');
      nameRef.current?.focus();
      return;
    }
    if (!f.items.length) return void toast.error('ยังไม่มีสินค้า — กด "เพิ่มสินค้า (F2)"');
    if (f.fulfillment === 'DELIVERY' && !feeParsed.ok) return void toast.error(feeParsed.error);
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
        items: f.items.map((i) => ({ productId: i.productId, unitId: i.unitId, quantity: i.quantity, unitPrice: i.unitPrice })),
      });
      setDirty(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    if (dirty && !(await askConfirm({ title: 'ยังไม่ได้บันทึก', description: 'ปิดหน้าต่างและทิ้งการแก้ไข?', confirmLabel: 'ทิ้งการแก้ไข', danger: true }))) return;
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (pick) return;
    if (e.key === 'F2' && !readOnly) {
      e.preventDefault();
      setPick('product');
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && void close()}>
      <DialogContent
        showCloseButton={false}
        initialFocus={nameRef}
        onKeyDown={onKeyDown}
        data-testid={kind === 'quotation' ? 'quotation-editor' : 'backoffice-order-editor'}
        className="flex flex-col gap-0 p-0 w-[calc(100vw-2rem)] sm:max-w-[1100px] h-[calc(100dvh-2rem)] bg-white text-slate-900"
      >
        <DialogHeader className="flex flex-row flex-wrap items-start justify-between gap-btn border-b border-slate-200 bg-slate-50 px-edge py-3">
          <div className="min-w-0">
            <DialogTitle className="flex items-center gap-2 text-xl font-semibold">
              <FileText className="h-5 w-5 text-sky-600" /> {title}
            </DialogTitle>
            <DialogDescription className="text-sub text-muted-foreground">
              {readOnly ? 'ดูอย่างเดียว' : 'F2 เพิ่มสินค้า · Ctrl+S บันทึก · Esc ปิด'} · ราคาตามระดับราคาของลูกค้า (แก้ราคาได้)
            </DialogDescription>
          </div>
          {header}
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-edge py-3 space-y-4">
          <section className="grid gap-3 md:grid-cols-2" aria-label="ลูกค้า">
            <div className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-btn">
                <span className="font-semibold text-slate-700">ลูกค้า</span>
                {!readOnly && (
                  <div className="flex flex-wrap gap-btn">
                    <Button ref={memberRef} size="sm" variant="outline" onClick={() => setPick('customer')} className="gap-1">
                      <UserRound className="h-4 w-4" /> {f.customer ? 'เปลี่ยนสมาชิก' : 'เลือกสมาชิก'}
                    </Button>
                    {f.customer && <Button size="sm" variant="outline" onClick={() => set({ customer: null })}>ไม่ใช้สมาชิก</Button>}
                  </div>
                )}
              </div>
              {f.customer && (
                <p data-testid="doc-customer" className="rounded-lg bg-emerald-50 px-2 py-1 text-sm font-semibold text-emerald-900">
                  สมาชิก: {f.customer.name} · ราคาระดับ {f.customer.priceLevel}
                </p>
              )}
              <label className="block text-sm text-slate-600" htmlFor="doc-contact-name">ชื่อลูกค้า / ผู้ติดต่อ</label>
              <Input id="doc-contact-name" ref={nameRef} disabled={readOnly} value={f.contactName} onChange={(e) => set({ contactName: e.target.value })} placeholder={f.customer?.name || 'ชื่อลูกค้า'} />
              <label className="block text-sm text-slate-600" htmlFor="doc-contact-phone">เบอร์โทร</label>
              <Input id="doc-contact-phone" disabled={readOnly} value={f.contactPhone} onChange={(e) => set({ contactPhone: e.target.value })} inputMode="tel" />
            </div>
            <div className="space-y-2 rounded-xl border border-slate-200 p-3">
              <span className="font-semibold text-slate-700">การรับของ</span>
              <div className="flex flex-wrap gap-btn" role="group" aria-label="การรับของ">
                <Button type="button" disabled={readOnly} variant={f.fulfillment === 'PICKUP' ? 'default' : 'outline'} aria-pressed={f.fulfillment === 'PICKUP'} onClick={() => set({ fulfillment: 'PICKUP' })} className="gap-1">
                  <Store className="h-4 w-4" /> รับเองที่ร้าน
                </Button>
                <Button
                  type="button"
                  disabled={readOnly}
                  variant={f.fulfillment === 'DELIVERY' ? 'default' : 'outline'}
                  aria-pressed={f.fulfillment === 'DELIVERY'}
                  onClick={() => set({ fulfillment: 'DELIVERY', fee: f.fee || (f.customer?.deliveryFee != null ? String(f.customer.deliveryFee) : '') })}
                  className="gap-1"
                >
                  <Truck className="h-4 w-4" /> ร้านไปส่ง
                </Button>
              </div>
              {f.fulfillment === 'DELIVERY' && (
                <>
                  <label className="block text-sm text-slate-600" htmlFor="doc-fee">ค่าส่ง (บาท)</label>
                  <Input id="doc-fee" disabled={readOnly} type="number" min={0} value={f.fee} onChange={(e) => set({ fee: e.target.value })} aria-invalid={!feeParsed.ok} />
                  <label className="block text-sm text-slate-600" htmlFor="doc-address">ที่อยู่จัดส่ง</label>
                  <textarea id="doc-address" disabled={readOnly} value={f.address} onChange={(e) => set({ address: e.target.value })} rows={2} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
                </>
              )}
              {kind === 'quotation' && (
                <>
                  <label className="block text-sm text-slate-600" htmlFor="doc-valid-until">ยืนราคาถึงวันที่</label>
                  <Input id="doc-valid-until" disabled={readOnly} type="date" value={f.validUntil} onChange={(e) => set({ validUntil: e.target.value })} />
                </>
              )}
            </div>
          </section>

          <section aria-label="รายการสินค้า" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-btn">
              <h3 className="font-semibold text-slate-700">รายการสินค้า ({f.items.length})</h3>
              {!readOnly && (
                <Button ref={addRef} data-testid="doc-add-product" variant="outline" onClick={() => setPick('product')} className="gap-1">
                  <Plus className="h-4 w-4" /> เพิ่มสินค้า (F2)
                </Button>
              )}
            </div>
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-slate-100 text-slate-600">
                  <tr>
                    <th className="w-10 px-2 py-2 text-center">#</th>
                    <th className="px-2 py-2 text-left">สินค้า</th>
                    <th className="w-24 px-2 py-2 text-right">จำนวน</th>
                    <th className="w-20 px-2 py-2 text-left">หน่วย</th>
                    <th className="w-32 px-2 py-2 text-right">ราคา/หน่วย</th>
                    <th className="w-28 px-2 py-2 text-right">รวม</th>
                    {!readOnly && <th className="w-12 px-2 py-2" aria-label="ลบ" />}
                  </tr>
                </thead>
                <tbody>
                  {f.items.length === 0 && (
                    <tr><td colSpan={7} className="px-2 py-6 text-center text-slate-500">ยังไม่มีสินค้า — กด “เพิ่มสินค้า (F2)”</td></tr>
                  )}
                  {f.items.map((it, i) => (
                    <tr key={`${it.productId}|${it.unitId}`} data-testid="doc-line" className={cn('border-t border-slate-100', it.active === false && 'bg-rose-50')}>
                      <td className="px-2 py-1.5 text-center text-slate-500">{i + 1}</td>
                      <td className="px-2 py-1.5">
                        <span className="font-semibold">{it.name}</span> <span className="text-xs text-slate-500">{it.sku}</span>
                        {it.active === false && <span className="block text-xs font-bold text-rose-700">ปิดขาย/ถูกลบแล้ว — ลบออกก่อนเปลี่ยนเป็นบิล</span>}
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        {readOnly ? it.quantity : (
                          <Input aria-label={`จำนวน ${it.name}`} type="number" min={1} step={1} value={it.quantity} className="h-9 text-right"
                            onChange={(e) => change(i, { quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} />
                        )}
                      </td>
                      <td className="px-2 py-1.5">{it.unitName}</td>
                      <td className="px-2 py-1.5 text-right">
                        {readOnly ? formatCurrency(it.unitPrice) : (
                          <Input aria-label={`ราคา ${it.name}`} type="number" min={0} step="0.01" value={it.unitPrice} className="h-9 text-right"
                            onChange={(e) => change(i, { unitPrice: Math.max(0, Math.round((Number(e.target.value) || 0) * 100) / 100) })} />
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{formatCurrency(it.total)}</td>
                      {!readOnly && (
                        <td className="px-2 py-1.5 text-center">
                          <Button size="icon" variant="ghost" aria-label={`ลบ ${it.name}`} onClick={() => set({ items: f.items.filter((_, k) => k !== i) })}>
                            <Trash2 className="h-4 w-4 text-rose-600" />
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="grid gap-3 md:grid-cols-[minmax(0,1fr)_320px]">
            <div className="space-y-1">
              <label className="block text-sm text-slate-600" htmlFor="doc-note">หมายเหตุ</label>
              <textarea id="doc-note" disabled={readOnly} value={f.note} onChange={(e) => set({ note: e.target.value })} rows={2} className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div className="space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm" data-testid="doc-totals">
              <div className="flex justify-between"><span>รวมค่าสินค้า</span><span className="tabular-nums">{formatCurrency(totals.subtotal)}</span></div>
              {f.fulfillment === 'DELIVERY' && <div className="flex justify-between"><span>ค่าส่ง</span><span className="tabular-nums">{formatCurrency(fee)}</span></div>}
              <div className="flex justify-between border-t border-slate-300 pt-1 text-lg font-bold"><span>ยอดรวม</span><span className="tabular-nums">{formatCurrency(totals.total)}</span></div>
            </div>
          </section>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-btn border-t border-slate-200 bg-white px-edge py-3">
          <div className="flex flex-wrap gap-btn">{extraActions?.(dirty)}</div>
          <div className="flex flex-wrap gap-btn">
            <Button variant="outline" onClick={() => void close()}>ปิด (Esc)</Button>
            {!readOnly && (
              <Button data-testid="doc-save" disabled={busy} onClick={() => void save()}>{saveLabel} (Ctrl+S)</Button>
            )}
          </div>
        </footer>

        <ProductPicker
          open={pick === 'product'}
          onClose={() => setPick(null)}
          finalFocus={addRef}
          onPick={(it) => {
            const priced = { ...it, unitPrice: priceAtLevel(it, level) };
            priced.total = onlineLineTotal(priced);
            const k = f.items.findIndex((p) => p.productId === it.productId && p.unitId === it.unitId);
            set({
              items: k >= 0
                ? f.items.map((p, i) => (i === k ? { ...p, quantity: p.quantity + 1, total: onlineLineTotal({ quantity: p.quantity + 1, unitPrice: p.unitPrice }) } : p))
                : [...f.items, priced],
            });
          }}
        />
        <CustomerPicker
          open={pick === 'customer'}
          onClose={() => setPick(null)}
          finalFocus={memberRef}
          defaultName={f.contactName}
          defaultPhone={f.contactPhone}
          onPick={(c) => {
            // a member: the lines follow the member's price level
            set({
              customer: c,
              contactName: f.contactName || c.name,
              contactPhone: f.contactPhone || c.phone || '',
              fee: f.fulfillment === 'DELIVERY' && !f.fee && c.deliveryFee != null ? String(c.deliveryFee) : f.fee,
              items: f.items.map((it) => {
                const unitPrice = priceAtLevel(it, c.priceLevel);
                return { ...it, unitPrice, total: onlineLineTotal({ quantity: it.quantity, unitPrice }) };
              }),
            });
          }}
        />
      </DialogContent>
    </Dialog>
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
export function QuotationEditor({ id, onClose, onChanged, onConverted }: {
  id: string | null;
  onClose: () => void;
  onChanged: () => void;
  onConverted: (orderId: string) => void;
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
          toast.success(q ? `บันทึก ${x.quotationNo} แล้ว` : `สร้างใบเสนอราคา ${x.quotationNo} แล้ว`);
          loaded(x);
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
