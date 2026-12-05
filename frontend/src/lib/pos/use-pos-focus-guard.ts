'use client';

import { useEffect } from 'react';
import { pendingAsks } from '@/lib/ask-dialog';
import { useDocumentSearchStore } from '@/lib/store/document-search-store';
import { usePosStart } from './pos-add';
import { focusScanBox } from './scan-burst';
import { anyDialogOpen } from './use-pos-scan-burst';
import { getElectronAPI } from '@/lib/electron-api';

/**
 * Lost focus: nothing that takes keys has it. The page itself (body / html / none), or a frame: keys typed while an
 * <iframe> (a hidden print frame) has the focus go to that frame's own document and never reach the POS scanner
 * detector, so a scan there vanishes without a trace (docs/pos-scan-focus-and-start-member.md).
 */
export function focusIsLost(active: Element | null = document.activeElement): boolean {
  return !active || active === document.body || active === document.documentElement || active.tagName === 'IFRAME';
}

/** The POS is idle: no dialog, no question, no start-of-bill choice, no document search. */
export function posIsIdle(): boolean {
  return !anyDialogOpen() && !usePosStart.getState().open && pendingAsks().length === 0 && !useDocumentSearchStore.getState().isOpen;
}

/** Back to the scan box when the POS is idle and the focus is lost; real fields / buttons keep it. */
export function rescueLostFocus(): boolean {
  if (!posIsIdle() || !focusIsLost()) return false;
  return focusScanBox();
}

/**
 * The page itself does not have the keyboard while it is on screen (the desktop app's window lost it, or the page
 * inside the window did - after a print job, a hidden print window, the print helper): a scan then never reaches the
 * page and nothing on the page can notice it. Ask the desktop app (new clients) to give it back; it only does so when
 * the keyboard went to the app's own windows / jobs, never from another program (desktop/focus-keeper.js).
 */
export function askDesktopForKeyboard(): boolean {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible' || document.hasFocus()) return false;
  const ask = getElectronAPI()?.ensurePageFocus;
  if (!ask) return false;
  void ask().catch(() => undefined);
  return true;
}

/**
 * Safety net of the POS page: whenever the POS is idle and the focus is lost, it goes back to the scan box - when the
 * window comes back (Electron window switch, another program, a print job), when focus went into a frame, when a
 * focused element went away (a closed dialog's button, a re-rendered list) and once a second as a catch-all. Never
 * takes the focus from an input, a select, a button or a dialog. Pages without a mouse (phones / tablets) are left
 * alone: focusing a field there opens the on-screen keyboard.
 */
export function usePosFocusGuard(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    if (typeof window.matchMedia === 'function' && !window.matchMedia('(any-pointer: fine)').matches) return;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number) => {
      const t = setTimeout(() => {
        timers.delete(t);
        rescueLostFocus();
      }, ms);
      timers.add(t);
    };
    const onWindowFocus = () => {
      later(0);
      later(150);
    };
    // focus went into a frame (the top window blurs; activeElement is then the <iframe>), or the window lost the
    // keyboard: the desktop app decides whether that was its own doing (a print job) and gives it back
    const onWindowBlur = () => {
      later(0);
      setTimeout(askDesktopForKeyboard, 120);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (!e.relatedTarget) later(30);
    };
    const interval = setInterval(() => {
      askDesktopForKeyboard();
      rescueLostFocus();
    }, 1000);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('focusout', onFocusOut, true);
    // the POS just opened
    later(0);
    return () => {
      clearInterval(interval);
      timers.forEach(clearTimeout);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('focusout', onFocusOut, true);
    };
  }, [enabled]);
}
