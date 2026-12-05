'use client';

import type { KeyboardEvent } from 'react';
import { LayoutGrid, List } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { PosViewMode } from '@/lib/pos/pos-variant';

const MODES: { mode: PosViewMode; label: string; title: string; Icon: typeof List }[] = [
  { mode: 'touch_screen', label: 'ทัชสกรีน', title: 'หน้าจอแบบทัชสกรีน (ปุ่มสินค้า)', Icon: LayoutGrid },
  { mode: 'list_view', label: 'รายการ', title: 'หน้าจอแบบรายการ', Icon: List },
];

/**
 * Touch / list screen switch (owner 2026-12-05: the dropdown made the list screen's bottom bar two lines). Two
 * segments, the current one filled; click, Enter / Space, or ←/→ switch. `labelClassName` hides the words on
 * narrow windows (the icons and the tooltip stay).
 */
export function PosViewModeSwitch({
  value,
  onChange,
  className,
  labelClassName = '',
}: {
  value: PosViewMode;
  onChange: (mode: PosViewMode) => void;
  className?: string;
  labelClassName?: string;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = e.key === 'ArrowLeft' ? 'touch_screen' : 'list_view';
    if (next !== value) onChange(next);
    (e.currentTarget.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`))?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label="รูปแบบหน้าจอขาย"
      data-testid="pos-view-switch"
      onKeyDown={onKeyDown}
      className={cn('inline-flex shrink-0 items-center gap-2 rounded-xl border border-slate-300 bg-slate-100 p-1 shadow-2xs', className)}
    >
      {MODES.map(({ mode, label, title, Icon }) => {
        const on = value === mode;
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={title}
            title={title}
            data-mode={mode}
            data-testid={`pos-view-${mode === 'touch_screen' ? 'touch' : 'list'}`}
            tabIndex={on ? 0 : -1}
            onClick={() => !on && onChange(mode)}
            className={cn(
              'flex h-full min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-bold whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sky-400',
              on ? 'bg-white text-sky-700 shadow-sm ring-1 ring-sky-300' : 'text-slate-500 hover:bg-white/70 hover:text-slate-800',
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            <span className={labelClassName}>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
