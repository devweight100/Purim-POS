import { useEffect, useEffectEvent, useId, useState } from 'react';

/**
 * Open dialogs in the order they opened. Base UI handles nesting inside one React tree, but dialogs opened
 * as siblings over each other (approval / receipt / numpad / A4 preview over a parent window, a sheet over the POS...)
 * can either all see the same Escape / outside press, or leave focus trapped in the lower sibling so Escape hits the
 * lower dialog instead of the topmost one. Only the topmost dialog closes on Escape / outside press.
 */
interface StackEntry {
  id: string;
  closeByEscape?: () => void;
}

const stack: StackEntry[] = [];
let escapeHandledThisTurn = false;

function markEscapeHandledThisTurn() {
  if (escapeHandledThisTurn) return;
  escapeHandledThisTurn = true;
  queueMicrotask(() => {
    escapeHandledThisTurn = false;
  });
}

export function isTopDialog(id: string) {
  return stack.length === 0 || stack[stack.length - 1].id === id;
}

type Details = { reason?: string; cancel?: () => void };

/** For a Base UI Dialog.Root wrapper: returns the props to pass on (open / onOpenChange). */
export function useDialogStack<D extends Details>(
  open: boolean | undefined,
  defaultOpen: boolean | undefined,
  onOpenChange: ((open: boolean, details: D) => void) | undefined,
) {
  const id = useId();
  const [innerOpen, setInnerOpen] = useState(defaultOpen ?? false);
  const isOpen = open ?? innerOpen;

  const closeSelfByEscape = useEffectEvent(() => {
    if (open === undefined) setInnerOpen(false);
    onOpenChange?.(false, { reason: 'escape-key' } as D);
  });

  useEffect(() => {
    if (!isOpen) return;
    const entry: StackEntry = { id, closeByEscape: () => closeSelfByEscape() };
    stack.push(entry);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || escapeHandledThisTurn || !isTopDialog(id)) return;
      if (document.querySelector('[role="listbox"]:not([data-closed]), [role="menu"]:not([data-closed])')) return;
      e.preventDefault();
      markEscapeHandledThisTurn();
      closeSelfByEscape();
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const i = stack.lastIndexOf(entry);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [isOpen, id]);

  const handleOpenChange = (next: boolean, details: D) => {
    if (!next && (details?.reason === 'escape-key' || details?.reason === 'outside-press') && !isTopDialog(id)) {
      details.cancel?.();
      if (details?.reason === 'escape-key' && !escapeHandledThisTurn) {
        const top = stack[stack.length - 1];
        if (top && top.id !== id && top.closeByEscape) {
          markEscapeHandledThisTurn();
          top.closeByEscape();
        }
      }
      return;
    }
    if (!next && details?.reason === 'escape-key') {
      if (escapeHandledThisTurn) {
        details.cancel?.();
        return;
      }
      markEscapeHandledThisTurn();
    }
    if (open === undefined) setInnerOpen(next);
    onOpenChange?.(next, details);
  };
  return { open: open === undefined ? undefined : open, onOpenChange: handleOpenChange };
}

/**
 * For hand-made overlays (not Base UI): Escape closes it when it is the topmost open dialog; it also takes
 * part in the stack so a Base UI dialog under it stays open.
 */
export function useStackedEscape(open: boolean, onClose: () => void) {
  const id = useId();
  const close = useEffectEvent(() => onClose());
  useEffect(() => {
    if (!open) return;
    const entry: StackEntry = {
      id,
      closeByEscape: () => close(),
    };
    stack.push(entry);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || escapeHandledThisTurn || !isTopDialog(id)) return;
      e.preventDefault();
      markEscapeHandledThisTurn();
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const i = stack.lastIndexOf(entry);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [open, id]);
}
