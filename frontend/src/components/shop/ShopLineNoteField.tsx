'use client';

import { useId } from 'react';
import { ONLINE_LIMITS } from '@shared/online-shop';
import { shop } from './shop-theme';

/**
 * LINE shop: the customer's note on one item (owner 2026-12-22, docs/online-shop-line-note.md), e.g. "ขอสีเข้ม",
 * "ตัดยาว 2 เมตร". One line of text, at most ONLINE_LIMITS.lineNoteMax characters; empty = no note.
 */
export function ShopLineNoteField({ value, onChange, testId = 'shop-line-note' }: { value: string; onChange: (v: string) => void; testId?: string }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-base font-semibold text-slate-700">
        โน้ตถึงร้าน <span className="font-normal text-slate-500">(ถ้ามี เช่น ขอสีเข้ม, ตัดยาว 2 เมตร)</span>
      </label>
      <input
        id={id}
        type="text"
        enterKeyHint="done"
        data-testid={testId}
        value={value}
        maxLength={ONLINE_LIMITS.lineNoteMax}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        placeholder="พิมพ์โน้ตสำหรับรายการนี้"
        className={`min-h-12 w-full rounded-xl border-2 border-slate-300 bg-white px-3 text-lg text-slate-900 placeholder:text-slate-400 ${shop.focus}`}
      />
    </div>
  );
}
