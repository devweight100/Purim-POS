'use client';

import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import { searchWords } from '@shared/product-names';
import { sortOptions } from '@shared/option-sort';

export interface SearchableOption {
  value: string;
  label: string;
  /** small text before the label (an emoji icon) */
  icon?: string;
  /** small grey text after the label (a balance, a phone, an account number); found by the search too */
  hint?: string;
  /** sorts the choices by date first (docs/searchable-pickers.md) */
  date?: string | number | Date | null;
  /** sorts the choices by document number after the date */
  docNo?: string | null;
  disabled?: boolean;
}

/** the list never opens narrower / shorter than this */
const MIN_LIST_PX = 160;
const LIST_MAX_PX = 288;
/** a long list (products) draws this many rows; typing narrows it */
const MAX_DRAWN = 300;

/**
 * A select you can type into (combobox, docs/po-grid-entry.md, docs/searchable-pickers.md): typing filters the options
 * (every typed word in the name or its hint, any case), ↑/↓ move, Enter picks, Esc closes the list (and puts the
 * chosen name back), click / Alt+↓ opens. Enter / Esc are kept by the list only while it is open, so a form's
 * "Enter = save" and a dialog's "Esc = close" work as before when it is closed. `emptyLabel` is the "none / all"
 * choice (value ''), always first. The choices are sorted by the shop's picker order (shared/src/option-sort.ts: date,
 * document number, then numbers, ก-ฮ, A-Z) unless `keepOrder`. The list floats above dialogs / tables (portal into
 * the dialog or the page) so it is never cut off, and opens upwards when there is no room below.
 */
export function SearchableSelect({
  id, value, options, onChange, placeholder = 'พิมพ์เพื่อค้นหา', emptyLabel, noMatchText = 'ไม่พบรายการ', className = '', testId,
  ariaLabel, disabled = false, inputClassName = '', keepOrder = false, title, inputRef: outerRef,
}: {
  id?: string;
  value: string;
  options: SearchableOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  emptyLabel?: string;
  noMatchText?: string;
  className?: string;
  testId?: string;
  /** accessible name when there is no <label htmlFor> */
  ariaLabel?: string;
  disabled?: boolean;
  /** extra classes of the text box (height, text size) */
  inputClassName?: string;
  /** keep the given order (a list that has its own meaning, e.g. levels 1-5) */
  keepOrder?: boolean;
  title?: string;
  /** the text box (a dialog's initial focus) */
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [place, setPlace] = useState<{ host: HTMLElement; style: CSSProperties } | null>(null);
  const selected = options.find((o) => o.value === value) || null;
  const sorted = useMemo(() => (keepOrder ? options : sortOptions(options)), [options, keepOrder]);
  const all = useMemo(() => (emptyLabel !== undefined ? [{ value: '', label: emptyLabel }, ...sorted] : sorted), [sorted, emptyLabel]);
  const shown = useMemo(() => {
    const q = (typed ?? '').trim().toLowerCase();
    if (!q) return all;
    const words = searchWords(q);
    return all.filter((o) => {
      if (o.value === '') return false;
      const text = `${o.label} ${o.hint ?? ''}`.toLowerCase();
      return text.includes(q) || words.every((w) => text.includes(w));
    });
  }, [all, typed]);
  const text = typed ?? (selected ? `${selected.icon ? selected.icon + ' ' : ''}${selected.label}` : '');

  // where the list goes: inside the open dialog (its focus trap and outside-click stay happy) or the page, placed
  // under the box (or above it when there is no room), as wide as the box
  useLayoutEffect(() => {
    if (!open) return;
    const input = inputRef.current;
    if (!input) return;
    const host = (input.closest('[data-slot="dialog-content"], [role="dialog"]') as HTMLElement | null) ?? document.body;
    const update = () => {
      const r = input.getBoundingClientRect();
      const inPage = host === document.body;
      // the room the list may use: the dialog's box, or the window
      const frame = inPage ? { top: 0, bottom: window.innerHeight } : host.getBoundingClientRect();
      const roomBelow = Math.min(window.innerHeight, frame.bottom) - r.bottom - 8;
      const roomAbove = r.top - Math.max(0, frame.top) - 8;
      const up = roomBelow < MIN_LIST_PX && roomAbove > roomBelow;
      const maxHeight = Math.max(MIN_LIST_PX, Math.min(LIST_MAX_PX, up ? roomAbove : roomBelow));
      // absolute inside the host: page coordinates, or the dialog's content coordinates (its scroll included)
      const hb = inPage ? { left: -window.scrollX, top: -window.scrollY } : host.getBoundingClientRect();
      const sx = inPage ? 0 : host.scrollLeft - host.clientLeft;
      const sy = inPage ? 0 : host.scrollTop - host.clientTop;
      const left = r.left - hb.left + sx;
      // upwards: the list's bottom sits just above the box, whatever its height
      const top = up ? r.top - hb.top + sy - 4 : r.bottom - hb.top + sy + 4;
      setPlace({ host, style: { position: 'absolute', left, top, width: Math.max(r.width, MIN_LIST_PX), maxHeight, transform: up ? 'translateY(-100%)' : undefined } });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  const openList = () => {
    if (disabled) return;
    const i = shown.findIndex((o) => o.value === value);
    setActive(i >= 0 ? i : 0);
    setOpen(true);
  };
  const close = () => { setOpen(false); setTyped(null); };
  const pick = (o: SearchableOption) => {
    if (o.disabled) return;
    onChange(o.value);
    close();
  };
  const move = (dir: 1 | -1) => {
    if (!open) { openList(); return; }
    const n = Math.min(shown.length, MAX_DRAWN);
    if (!n) return;
    const i = (active + dir + n) % n;
    setActive(i);
    listRef.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter' && open) {
      e.preventDefault();
      e.stopPropagation();
      const o = shown[active];
      if (o) pick(o);
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab' && open) {
      close();
    }
  };

  const list = open && place && (
    <ul
      id={listId}
      ref={listRef}
      role="listbox"
      data-testid={testId ? `${testId}-list` : undefined}
      style={place.style}
      className="z-[200] overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 text-left shadow-lg"
    >
      {shown.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">{noMatchText}</li>}
      {shown.slice(0, MAX_DRAWN).map((o, i) => (
        <li
          key={o.value || '__none'}
          id={`${listId}-${i}`}
          data-index={i}
          role="option"
          aria-selected={o.value === value}
          aria-disabled={o.disabled || undefined}
          data-active={i === active || undefined}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => setActive(i)}
          onClick={() => pick(o)}
          className={`flex cursor-pointer items-baseline justify-between gap-3 rounded-md px-3 py-1.5 text-sm ${i === active ? 'bg-sky-50 text-fg ring-1 ring-sky-300' : 'text-fg hover:bg-slate-50'} ${o.value === value ? 'font-medium' : ''} ${o.value === '' ? 'text-muted-foreground' : ''} ${o.disabled ? 'cursor-not-allowed opacity-50' : ''}`}
        >
          <span className="min-w-0">{o.icon ? `${o.icon} ` : ''}{o.label}</span>
          {o.hint && <span className="shrink-0 text-xs text-muted-foreground">{o.hint}</span>}
        </li>
      ))}
      {shown.length > MAX_DRAWN && (
        <li className="px-3 py-2 text-xs text-muted-foreground" aria-hidden>
          แสดง {MAX_DRAWN.toLocaleString()} จาก {shown.length.toLocaleString()} รายการ · พิมพ์เพื่อค้นหาเพิ่ม
        </li>
      )}
    </ul>
  );

  return (
    <div className={`relative ${className}`} data-testid={testId}>
      <input
        ref={(el) => {
          inputRef.current = el;
          if (outerRef) outerRef.current = el;
        }}
        id={id}
        type="text"
        role="combobox"
        autoComplete="off"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && shown[active] ? `${listId}-${active}` : undefined}
        title={title ?? (selected ? selected.label : undefined)}
        disabled={disabled}
        value={text}
        placeholder={selected ? '' : emptyLabel || placeholder}
        onChange={(e) => { setTyped(e.target.value); setActive(0); setOpen(true); }}
        onFocus={(e) => e.currentTarget.select()}
        onClick={() => (open ? undefined : openList())}
        onBlur={() => setTimeout(close, 120)}
        onKeyDown={onKeyDown}
        className={`h-10 w-full rounded-lg border border-slate-300 bg-white pl-3 pr-9 text-sm text-fg outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500 ${inputClassName}`}
      />
      <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      {list && createPortal(list, place!.host)}
    </div>
  );
}
