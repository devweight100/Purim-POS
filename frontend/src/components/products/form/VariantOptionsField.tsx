'use client';

/**
 * ตัวเลือกสี / ลาย of a product (docs/product-variant-options.md): one barcode and one stock, several colours or
 * patterns the cashier / LINE customer can pick per line. Owner 2026-12-22: one small box per option, 5 boxes to
 * start, "+ เพิ่มช่อง" adds one more up to 15. Enter goes to the next box (adds one at the end); text pasted with
 * commas / new lines fills the next boxes; × clears a box. Empty boxes and repeats are dropped (shared rule).
 */
import { useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { normalizeVariantOptions, VARIANT_OPTION_MAX_LENGTH, VARIANT_OPTION_SLOTS_START, VARIANT_OPTIONS_MAX } from '@shared/variant-picks';

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const slotsFor = (value: readonly string[]) => [...value, ...Array<string>(Math.max(0, VARIANT_OPTION_SLOTS_START - value.length)).fill('')];

export function VariantOptionsField({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  // the boxes as typed (empty ones too); the form keeps only the cleaned names
  const [slots, setSlots] = useState<string[]>(() => slotsFor(value));
  const [seen, setSeen] = useState(value);
  // a product loaded / reset from outside: show its options
  if (value !== seen) {
    setSeen(value);
    if (!same(value, normalizeVariantOptions(slots))) setSlots(slotsFor(value));
  }
  const listRef = useRef<HTMLDivElement>(null);
  const focusBox = (i: number) =>
    window.setTimeout(() => listRef.current?.querySelector<HTMLInputElement>(`[data-slot="${i}"]`)?.focus(), 0);

  const update = (next: string[]) => {
    setSlots(next);
    onChange(normalizeVariantOptions(next));
  };
  const setBox = (i: number, text: string) => {
    const parts = text.split(/[\n,]/);
    if (parts.length === 1) return update(slots.map((v, j) => (j === i ? text : v)));
    // several names at once: this box and the ones after it (more boxes when needed, up to the limit)
    const next = [...slots];
    parts.forEach((p, k) => {
      if (i + k < VARIANT_OPTIONS_MAX) next[i + k] = p.trim();
    });
    update(Array.from(next, (v) => v ?? ''));
    focusBox(Math.min(i + parts.length, next.length - 1));
  };
  const full = slots.length >= VARIANT_OPTIONS_MAX;
  const addBox = () => {
    if (full) return;
    update([...slots, '']);
    focusBox(slots.length);
  };
  const clearBox = (i: number) => {
    const next = slots.filter((_, j) => j !== i);
    update(next.length < VARIANT_OPTION_SLOTS_START ? [...next, ''] : next);
    focusBox(Math.min(i, next.length - 1));
  };
  const filled = normalizeVariantOptions(slots).length;

  return (
    <div className="space-y-1.5 sm:col-span-2" data-testid="product-variant-options">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span id="product-form-variant-label" className="text-sm font-medium text-slate-700">
          ตัวเลือกสี / ลาย <span className="font-normal text-slate-400">(ไม่บังคับ · บาร์โค้ดเดียวกัน สต็อกเดียวกัน)</span>
        </span>
        <span className="text-[11px] text-slate-500" data-testid="product-variant-count">ใส่แล้ว {filled}/{VARIANT_OPTIONS_MAX}</span>
      </div>
      <div ref={listRef} role="group" aria-labelledby="product-form-variant-label" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {slots.map((text, i) => (
          <div key={i} className="relative">
            <Input
              data-slot={i}
              data-testid="product-variant-slot"
              aria-label={`ตัวเลือกที่ ${i + 1}`}
              value={text}
              maxLength={VARIANT_OPTION_MAX_LENGTH * 4}
              placeholder={i === 0 ? 'เช่น แดง' : `ตัวเลือกที่ ${i + 1}`}
              onChange={(e) => setBox(i, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  // next box (one more at the end while under the limit); never submits the form
                  e.preventDefault();
                  e.stopPropagation();
                  if (i + 1 < slots.length) focusBox(i + 1);
                  else addBox();
                }
              }}
              className="h-9 border-slate-300 pr-8 text-sm"
            />
            {text && (
              <button
                type="button"
                tabIndex={-1}
                onClick={() => clearBox(i)}
                aria-label={`ลบตัวเลือก ${text}`}
                className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-slate-500 hover:bg-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-slate-500">
          หน้าขายและร้านออนไลน์จะให้เลือกสี/ลายพร้อมจำนวน ไม่เลือก = คละสีคละลาย · Enter ไปช่องถัดไป
        </p>
        <Button type="button" variant="outline" size="sm" data-testid="product-variant-add" disabled={full} onClick={addBox}>
          <Plus className="h-4 w-4" /> {full ? `ครบ ${VARIANT_OPTIONS_MAX} ช่องแล้ว` : 'เพิ่มช่อง'}
        </Button>
      </div>
    </div>
  );
}
