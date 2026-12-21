'use client';

/**
 * ตัวเลือกสี / ลาย of a product (docs/product-variant-options.md): one barcode and one stock, several colours or
 * patterns the cashier / LINE customer can pick per line. Type a name + Enter (or comma) to add; × or Backspace on
 * an empty box removes. Cleaned by the shared rule (no repeats, at most 40).
 */
import { useState } from 'react';
import { X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { normalizeVariantOptions, VARIANT_OPTION_MAX_LENGTH, VARIANT_OPTIONS_MAX } from '@shared/variant-picks';

export function VariantOptionsField({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const [text, setText] = useState('');
  const add = (raw: string) => {
    const next = normalizeVariantOptions([...value, ...raw.split(/[\n,]/)]);
    onChange(next);
    setText('');
  };
  const remove = (i: number) => onChange(value.filter((_, j) => j !== i));
  const full = value.length >= VARIANT_OPTIONS_MAX;

  return (
    <div className="space-y-1.5 sm:col-span-2" data-testid="product-variant-options">
      <label htmlFor="product-form-variant" className="text-sm font-medium text-slate-700">
        ตัวเลือกสี / ลาย <span className="font-normal text-slate-400">(ไม่บังคับ · บาร์โค้ดเดียวกัน สต็อกเดียวกัน)</span>
      </label>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {value.map((name, i) => (
            <span key={name} data-testid="product-variant-chip" className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 py-1 pl-3 pr-1 text-sm font-medium text-sky-900">
              {name}
              <button
                type="button"
                onClick={() => remove(i)}
                aria-label={`ลบตัวเลือก ${name}`}
                className="flex h-6 w-6 items-center justify-center rounded-full text-sky-700 hover:bg-sky-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}
      <Input
        id="product-form-variant"
        data-testid="product-variant-input"
        value={text}
        disabled={full}
        maxLength={VARIANT_OPTION_MAX_LENGTH * 4}
        placeholder={full ? `ครบ ${VARIANT_OPTIONS_MAX} ตัวเลือกแล้ว` : 'พิมพ์ชื่อสีหรือลาย เช่น แดง แล้วกด Enter'}
        onChange={(e) => {
          const v = e.target.value;
          if (v.includes(',')) add(v);
          else setText(v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            if (text.trim()) add(text);
          } else if (e.key === 'Backspace' && !text && value.length) {
            remove(value.length - 1);
          }
        }}
        onBlur={() => { if (text.trim()) add(text); }}
        className="border-slate-300"
      />
      <p className="text-[11px] text-slate-500">
        หน้าขายและร้านออนไลน์จะให้เลือกสี/ลายพร้อมจำนวน ไม่เลือก = คละสีคละลาย · คั่นหลายชื่อด้วยจุลภาค (,) ได้
      </p>
    </div>
  );
}
