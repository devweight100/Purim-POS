'use client';

import * as React from 'react';
import { Input } from '@/components/ui/input';
import {
  canCommitWhileTyping,
  commitDraft,
  formatDraftValue,
  sanitizeDraft,
  stepDraft,
  type DraftNumberRules,
} from '@/lib/draft-number';

type InputProps = Omit<React.ComponentProps<'input'>, 'value' | 'defaultValue' | 'onChange' | 'type' | 'min' | 'max' | 'step'>;

export interface DraftNumberInputProps extends InputProps {
  value: number;
  /** called with the validated, clamped number — only on commit, never on every keystroke */
  onCommit: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  decimals?: number;
  /** a typing pause this long commits a draft that already is a valid value (default 500 ms) */
  idleMs?: number;
  /** Enter moves focus to the next field (default true; keyboard-first rule) */
  enterMovesNext?: boolean;
}

const FOCUSABLE = 'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])';

/** The next enabled, visible input/select after `el` in document order. */
function focusNextField(el: HTMLElement) {
  const all = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (n) => n.offsetParent !== null && n.tabIndex >= 0,
  );
  const next = all[all.indexOf(el) + 1];
  if (next) {
    next.focus();
    if (next instanceof HTMLInputElement) next.select();
  }
}

/**
 * Number field that lets the user type freely (docs/barcode-label-printing.md, "number fields"):
 * the raw text stays as typed while editing ("", "2.", "4" on the way to "45"); the number is
 * validated, rounded and clamped only when committed — on blur, Enter (which also moves to the
 * next field) or after a short typing pause when the text already is a valid value. Esc puts the
 * last committed value back. ArrowUp / ArrowDown step by `step`. The text is selected on focus.
 */
export function DraftNumberInput({
  value,
  onCommit,
  min,
  max,
  step = 1,
  integer = false,
  decimals,
  idleMs = 500,
  enterMovesNext = true,
  onFocus,
  onBlur,
  onKeyDown,
  ...rest
}: DraftNumberInputProps) {
  const rules: DraftNumberRules = React.useMemo(() => ({ min, max, integer, decimals }), [min, max, integer, decimals]);
  const [draft, setDraftState] = React.useState<string | null>(null);
  // mirrors of the latest draft / committed value, so Enter followed by the blur of moving focus commits once
  const draftRef = React.useRef<string | null>(null);
  const setDraft = (next: string | null) => {
    draftRef.current = next;
    setDraftState(next);
  };
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const valueRef = React.useRef(value);
  const commitRef = React.useRef(onCommit);
  React.useEffect(() => {
    valueRef.current = value;
    commitRef.current = onCommit;
  });

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  React.useEffect(() => clearTimer, []);

  const emit = (next: number) => {
    if (next === valueRef.current) return;
    valueRef.current = next;
    commitRef.current(next);
  };

  const commit = () => {
    clearTimer();
    const raw = draftRef.current;
    if (raw !== null) emit(commitDraft(raw, valueRef.current, rules));
    setDraft(null);
  };

  const shown = draft ?? formatDraftValue(value);

  return (
    <Input
      {...rest}
      type="text"
      inputMode={integer ? 'numeric' : 'decimal'}
      autoComplete="off"
      value={shown}
      onFocus={(e) => {
        e.currentTarget.select();
        onFocus?.(e);
      }}
      onChange={(e) => {
        const raw = sanitizeDraft(e.target.value, rules);
        setDraft(raw);
        clearTimer();
        timer.current = setTimeout(() => {
          timer.current = null;
          // a pause commits a finished, valid value only; the text stays as typed
          if (draftRef.current === raw && canCommitWhileTyping(raw, rules)) emit(commitDraft(raw, valueRef.current, rules));
        }, idleMs);
      }}
      onBlur={(e) => {
        commit();
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.defaultPrevented) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          if (enterMovesNext) focusNextField(e.currentTarget);
        } else if (e.key === 'Escape') {
          if (draftRef.current !== null) {
            e.preventDefault();
            e.stopPropagation();
            clearTimer();
            setDraft(null);
            const el = e.currentTarget;
            requestAnimationFrame(() => el.select());
          }
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          clearTimer();
          const next = stepDraft(draftRef.current ?? '', valueRef.current, e.key === 'ArrowUp' ? 1 : -1, step, rules);
          setDraft(null);
          emit(next);
        }
      }}
    />
  );
}
