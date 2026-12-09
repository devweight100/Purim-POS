'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, Save, Search, Smartphone } from 'lucide-react';
import { toast } from 'sonner';
import {
  CARD_COLUMNS,
  CARD_IMAGE_FITS,
  CARD_IMAGE_FIT_LABELS,
  CARD_IMAGE_SIZES,
  CARD_IMAGE_SIZE_LABELS,
  CARD_NAME_LINES,
  CARD_TEXT_SIZES,
  CARD_TEXT_SIZE_LABELS,
  DEFAULT_SHOP_CARD_LAYOUT,
  cardShowsQtyStepper,
  normalizeShopCardLayout,
  type ShopCardLayout,
} from '@shared/shop-card-layout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusChip } from '@/components/ui/status-chip';
import { ProductCard, SHOP_GRID_CLASS } from '@/components/shop/ProductCard';
import { apiFetch } from '@/lib/api';
import { askConfirm } from '@/lib/ask-dialog';
import type { ShopProduct } from '@/lib/shop/shop-api';
import { PageTitleIcon } from '@/components/layout/NavIcon';

type Layout = ShopCardLayout;
type BoolKey = { [K in keyof Layout]: Layout[K] extends boolean ? K : never }[keyof Layout];

const same = (a: Layout, b: Layout) => JSON.stringify(a) === JSON.stringify(b);

/** A row of choices: native radios (arrow keys move between them) drawn as one segmented control. */
function Choice<T extends string | number>({ name, label, value, options, labels, onChange, disabled }: {
  name: string;
  label: string;
  value: T;
  options: readonly T[];
  labels?: Readonly<Record<string, string>>;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className={`min-w-0 space-y-1.5 ${disabled ? 'opacity-50' : ''}`} disabled={disabled}>
      <legend className="text-sm font-medium text-slate-700">{label}</legend>
      <div className="flex flex-wrap gap-2" data-testid={`card-${name}`}>
        {options.map((o) => {
          const on = o === value;
          return (
            <label
              key={String(o)}
              className={`inline-flex h-9 min-w-14 cursor-pointer items-center justify-center rounded-lg border px-3 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-sky-500 has-[:focus-visible]:ring-offset-1 ${
                on ? 'border-sky-600 bg-sky-600 text-white' : 'border-slate-300 bg-white text-slate-800 hover:border-sky-400'
              }`}
            >
              <input type="radio" name={name} className="sr-only" checked={on} onChange={() => onChange(o)} />
              {labels?.[String(o)] ?? String(o)}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function Toggle({ label, hint, checked, onChange, testId }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; testId: string }) {
  return (
    <label className="flex min-h-9 cursor-pointer items-start gap-2.5 py-1">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} className="mt-0.5 h-[18px] w-[18px] shrink-0 cursor-pointer accent-sky-600" />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-slate-800">{label}</span>
        {hint && <span className="block text-[12.5px] leading-snug text-slate-500">{hint}</span>}
      </span>
    </label>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <h2 className="section-title">{title}</h2>
      {children}
    </section>
  );
}

/** Stand-in cards when the shop has no products yet (the preview always shows something). */
const PLACEHOLDER: ShopProduct[] = [
  { id: 'ex-1', name: 'ตัวอย่างสินค้า ชื่อยาวสองบรรทัดเพื่อดูการตัดคำ', sku: 'SKU-0001', categoryId: 'none', imageUrl: null, inStock: true, units: [{ id: null, name: 'ชิ้น', price: 129, inStock: true }, { id: 'p', name: 'แพ็ค', price: 1290, inStock: true }] },
  { id: 'ex-2', name: 'ตัวอย่างสินค้าหมด', sku: 'SKU-0002', categoryId: 'none', imageUrl: null, inStock: false, units: [{ id: null, name: 'ชิ้น', price: 45, inStock: false }] },
];

/**
 * การ์ดสินค้าร้านออนไลน์ (owner 2026-12-05, docs/online-shop-card-layout.md): the owner chooses what the LINE shop's
 * product cards show (photo, name, SKU, price, badges, buttons) and how big; a phone-sized preview with real products
 * follows every change; saved on the server for every customer.
 */
export default function OnlineShopCardsPage() {
  const [saved, setSaved] = useState<Layout | null>(null);
  const [layout, setLayout] = useState<Layout>(DEFAULT_SHOP_CARD_LAYOUT);
  const [items, setItems] = useState<ShopProduct[] | null>(null);
  const [q, setQ] = useState('');
  const [saving, setSaving] = useState(false);
  const editor = useRef<HTMLDivElement>(null);

  useEffect(() => {
    apiFetch<{ layout: Layout }>('/online-shop/card-layout').then(
      (r) => {
        const l = normalizeShopCardLayout(r.layout);
        setSaved(l);
        setLayout(l);
      },
      (e) => toast.error(e instanceof Error ? e.message : 'โหลดไม่สำเร็จ'),
    );
  }, []);

  const loadSample = useCallback((text: string) => {
    apiFetch<{ items: ShopProduct[] }>(`/online-shop/card-layout/sample${text ? `?q=${encodeURIComponent(text)}` : ''}`).then(
      (r) => setItems(r.items),
      () => setItems([]),
    );
  }, []);
  useEffect(() => {
    const t = setTimeout(() => loadSample(''), 0);
    return () => clearTimeout(t);
  }, [loadSample]);

  const dirty = !!saved && !same(saved, layout);
  const set = <K extends keyof Layout>(k: K, v: Layout[K]) => setLayout((l) => ({ ...l, [k]: v }));
  const flag = (k: BoolKey) => ({ checked: layout[k], onChange: (v: boolean) => set(k, v), testId: `card-${k}` });

  const save = useCallback(async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      const r = await apiFetch<{ layout: Layout }>('/online-shop/card-layout', { method: 'PUT', body: JSON.stringify({ layout }) });
      const l = normalizeShopCardLayout(r.layout);
      setSaved(l);
      setLayout(l);
      toast.success('บันทึกรูปแบบการ์ดแล้ว ลูกค้าจะเห็นแบบใหม่เมื่อเปิดร้านครั้งถัดไป');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setSaving(false);
    }
  }, [dirty, saving, layout]);

  const reset = async () => {
    if (!(await askConfirm({ title: 'คืนค่าเริ่มต้น?', description: 'ตั้งการ์ดกลับเป็นแบบเดิมของร้าน (ยังไม่บันทึกจนกว่าจะกด "บันทึก")', confirmLabel: 'คืนค่าเริ่มต้น' }))) return;
    setLayout({ ...DEFAULT_SHOP_CARD_LAYOUT });
  };

  // Ctrl+S = บันทึก
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S' || e.code === 'KeyS')) {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  // keep unsaved work: ask before leaving the browser tab
  useEffect(() => {
    if (!dirty) return;
    const onLeave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [dirty]);

  /** Enter moves to the next setting (Shift+Enter back); it never saves by accident. */
  const onEditorKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    const t = e.target as HTMLElement;
    if (t.tagName === 'BUTTON') return;
    e.preventDefault();
    const all = Array.from(editor.current?.querySelectorAll<HTMLInputElement>('input:not([disabled])') ?? []);
    // one stop per radio group: the checked radio
    const stops = all.filter((el) => el.type !== 'radio' || el.checked);
    const here = t instanceof HTMLInputElement && t.type === 'radio' ? stops.findIndex((el) => el.name === t.name) : stops.indexOf(t as HTMLInputElement);
    const next = stops[here + (e.shiftKey ? -1 : 1)];
    next?.focus();
  };

  const preview = (items && items.length ? items : PLACEHOLDER).map((p, i) => (i === 0 ? { ...p, boughtCount: 3 } : p));
  const narrow = layout.columns === 3;

  return (
    <div className="page-shell">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h1 className="page-title">
            <PageTitleIcon href="/online-shop-cards" /> การ์ดสินค้าร้านออนไลน์
          </h1>
          <p className="page-subtitle">เลือกว่าการ์ดสินค้าในร้าน LINE จะแสดงอะไรบ้าง และขนาดเท่าไร ดูตัวอย่างได้ทันทีทางขวา</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {saved && (dirty ? <StatusChip tone="warning">ยังไม่ได้บันทึก</StatusChip> : <StatusChip tone="success">บันทึกแล้ว</StatusChip>)}
          <Button variant="outline" onClick={() => void reset()} disabled={!saved || same(layout, DEFAULT_SHOP_CARD_LAYOUT)}>
            <RotateCcw className="mr-1.5 h-4 w-4" /> คืนค่าเริ่มต้น
          </Button>
          <Button variant="outline" onClick={() => saved && setLayout(saved)} disabled={!dirty}>
            ยกเลิกที่แก้
          </Button>
          <Button onClick={() => void save()} disabled={!dirty || saving} title="บันทึก (Ctrl+S)" data-testid="card-save">
            <Save className="mr-1.5 h-4 w-4" /> {saving ? 'กำลังบันทึก…' : 'บันทึก'}
          </Button>
        </div>
      </div>

      {!saved ? (
        <p className="text-sm text-slate-500">กำลังโหลด…</p>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_376px]">
          <div ref={editor} onKeyDown={onEditorKey} className="grid min-w-0 gap-4 xl:grid-cols-2" data-testid="card-editor">
            <Section title="การจัดวาง">
              <Choice name="columns" label="จำนวนการ์ดต่อแถว (บนมือถือ)" value={layout.columns} options={CARD_COLUMNS} labels={{ 1: '1 ใบ', 2: '2 ใบ', 3: '3 ใบ' }} onChange={(v) => set('columns', v)} />
              <p className="text-[12.5px] leading-snug text-slate-500">จอใหญ่ (แท็บเล็ต / คอมพิวเตอร์) จะเพิ่มจำนวนต่อแถวให้เองตามความกว้าง</p>
            </Section>

            <Section title="รูปสินค้า">
              <Toggle label="แสดงรูปสินค้า" {...flag('showImage')} />
              <Choice name="imageSize" label="ขนาดรูป" value={layout.imageSize} options={CARD_IMAGE_SIZES} labels={CARD_IMAGE_SIZE_LABELS} onChange={(v) => set('imageSize', v)} disabled={!layout.showImage} />
              <Choice name="imageFit" label="การวางรูปในกรอบ" value={layout.imageFit} options={CARD_IMAGE_FITS} labels={CARD_IMAGE_FIT_LABELS} onChange={(v) => set('imageFit', v)} disabled={!layout.showImage} />
            </Section>

            <Section title="ชื่อสินค้า">
              <Choice name="nameSize" label="ขนาดตัวอักษร" value={layout.nameSize} options={CARD_TEXT_SIZES} labels={CARD_TEXT_SIZE_LABELS} onChange={(v) => set('nameSize', v)} />
              <Choice name="nameLines" label="แสดงชื่อได้สูงสุด" value={layout.nameLines} options={CARD_NAME_LINES} labels={{ 1: '1 บรรทัด', 2: '2 บรรทัด', 3: '3 บรรทัด' }} onChange={(v) => set('nameLines', v)} />
            </Section>

            <Section title="รหัสสินค้า (SKU)">
              <Toggle label="แสดงรหัสสินค้า" hint="ลูกค้าจะเห็นรหัสสินค้าใต้ชื่อ (ค้นหาด้วยรหัสได้อยู่แล้ว)" {...flag('showSku')} />
              <Choice name="skuSize" label="ขนาดตัวอักษร" value={layout.skuSize} options={CARD_TEXT_SIZES} labels={CARD_TEXT_SIZE_LABELS} onChange={(v) => set('skuSize', v)} disabled={!layout.showSku} />
            </Section>

            <Section title="ราคา">
              <Toggle label="แสดงราคา" hint="ปิดแล้วลูกค้ายังเห็นราคาในตะกร้าก่อนสั่ง" {...flag('showPrice')} />
              <Choice name="priceSize" label="ขนาดตัวอักษร" value={layout.priceSize} options={CARD_TEXT_SIZES} labels={CARD_TEXT_SIZE_LABELS} onChange={(v) => set('priceSize', v)} disabled={!layout.showPrice} />
              <Toggle label='แสดงหน่วยหลังราคา (เช่น "/ ชิ้น")' {...flag('showUnitName')} />
            </Section>

            <Section title="ส่วนอื่นบนการ์ด">
              <Toggle label="ป้าย มีของ / หมด" {...flag('showStockBadge')} />
              <Toggle label="ปุ่ม ♥ สินค้าโปรด" {...flag('showFavorite')} />
              <Toggle label='"สั่งแล้ว N ครั้ง" (ในหน้าสั่งบ่อย)' {...flag('showBoughtCount')} />
              <Toggle label="ปุ่มเลือกหน่วย (ชิ้น / แพ็ค / ลัง)" hint="ปิดแล้วใช้หน่วยแรกที่มีของ" {...flag('showUnitChoice')} />
              <Toggle
                label="ช่องจำนวน − 1 +"
                hint={narrow ? 'แสดงไม่ได้เมื่อ 3 ใบต่อแถว (การ์ดแคบเกินไป) กด "ใส่ตะกร้า" ได้ครั้งละ 1 แล้วแก้จำนวนในตะกร้า' : 'ปิดแล้วกด "ใส่ตะกร้า" ได้ครั้งละ 1 แก้จำนวนในตะกร้าได้'}
                {...flag('showQtyStepper')}
              />
              <p className="text-[12.5px] leading-snug text-slate-500">ปุ่ม “+ ใส่ตะกร้า” แสดงเสมอ</p>
            </Section>
          </div>

          <aside className="min-w-0 space-y-2 lg:sticky lg:top-4" aria-label="ตัวอย่างการ์ด">
            <div className="flex items-center justify-between gap-2">
              <h2 className="section-title flex items-center gap-1.5">
                <Smartphone className="h-4 w-4 text-slate-500" /> ตัวอย่างบนมือถือ
              </h2>
              {!cardShowsQtyStepper(layout) && layout.showQtyStepper && <span className="text-[12.5px] text-amber-700">ไม่มีช่องจำนวน</span>}
            </div>
            <form
              role="search"
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                loadSample(q.trim());
              }}
            >
              <div className="relative min-w-0 flex-1">
                <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="ค้นหาสินค้าที่จะดูตัวอย่าง" className="pl-8" aria-label="ค้นหาสินค้าที่จะดูตัวอย่าง" />
              </div>
              <Button type="submit" variant="outline">ค้นหา</Button>
            </form>
            {/* the shop column on a 376 px phone: 16 px side padding like ShopShell */}
            <div className="max-h-[calc(100dvh-170px)] min-h-64 overflow-y-auto overflow-x-hidden rounded-[22px] border-[6px] border-slate-800 bg-slate-50 px-4 py-3 text-slate-900" data-testid="card-preview">
              {items === null ? (
                <p className="py-8 text-center text-sm text-slate-500">กำลังโหลดตัวอย่าง…</p>
              ) : (
                <>
                  {!items.length && <p className="mb-2 text-sm text-slate-500">{q ? 'ไม่พบสินค้าที่ค้นหา' : 'ยังไม่มีสินค้า'} แสดงการ์ดตัวอย่างแทน</p>}
                  <div className={`grid ${narrow ? 'gap-2' : 'gap-3'} ${SHOP_GRID_CLASS[layout.columns].split(' ')[0]}`}>
                    {preview.map((p) => (
                      <ProductCard key={p.id} product={p} layout={layout} preview />
                    ))}
                  </div>
                </>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
