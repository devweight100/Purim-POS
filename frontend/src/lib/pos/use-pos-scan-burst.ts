'use client';

import { useEffect, useEffectEvent } from 'react';
import { toast } from 'sonner';
import {
  PAYMENT_OPEN_SCAN_NOTICE,
  ScanBurstDetector,
  editableField,
  isBarcodeField,
  restoreBurstAware,
  setFieldValue,
  snapshotBurstAware,
  type EditableField,
} from './scan-burst';

/** Is any dialog / sheet open on the page (ignoring popups already in their close animation)? */
export function anyDialogOpen(): boolean {
  return !!document.querySelector(
    '[role="dialog"]:not([data-ending-style]):not([data-closed]), [role="alertdialog"]:not([data-ending-style]):not([data-closed]), [data-slot="dialog-content"]:not([data-ending-style]):not([data-closed])',
  );
}

/**
 * The POS page's global scanner detector (lib/pos/scan-burst.ts, docs/pos-keyboard-scan.md). Only the POS page
 * mounts it. Registered on window in the capture phase, so it sees every key before the fields, the dialogs and
 * the numpad, and can keep a scanner's Enter away from them.
 *
 * One burst may cross a focus change (docs/pos-scan-focus-and-start-member.md): a dialog that opens in the middle of
 * a scan, or the POS putting the focus back on the scan box while the first keys already went elsewhere. The burst
 * then continues across the change (SCAN_BRIDGE_MAX_GAP_MS), every field it typed into gets its value back, and the
 * whole code is used - never only the part that landed in the last field.
 */
export function usePosScanBurst({ enabled, onScan }: { enabled: boolean; onScan: (code: string) => void }) {
  const scanned = useEffectEvent((code: string) => onScan(code));

  useEffect(() => {
    if (!enabled) return;
    const detector = new ScanBurstDetector();
    /** every field the current run of fast keys typed into, with its value before the first of those keys */
    let snaps = new Map<EditableField, string>();
    /** the focus moved since the last key (a dialog opened / closed, a refocus) */
    let focusMoved = false;
    const onFocusChange = () => {
      focusMoved = true;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const bridge = focusMoved;
      focusMoved = false;
      const step = detector.step({
        key: e.key || '',
        time: e.timeStamp || performance.now(),
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        isComposing: e.isComposing || e.keyCode === 229,
        bridge,
      });
      if (step.kind === 'char') {
        if (step.runStart) {
          snaps = new Map();
          snapshotBurstAware();
        }
        // the value before this key (keydown comes before the character is inserted)
        const field = editableField(active);
        if (field && !snaps.has(field)) snaps.set(field, field.value);
        return;
      }
      if (step.kind !== 'end') return;
      const code = step.code.trim();
      const fields = snaps;
      snaps = new Map();
      if (!code) return;
      const activeField = editableField(active);
      // the scan box / a barcode field handles its own Enter (normal behaviour, it holds every key typed into it, also
      // across a pause of a busy page). Only when the focus moved into it during the burst does it hold just the end of
      // the code: then the detector, which saw the whole burst, takes over.
      if (isBarcodeField(active)) {
        const inBox = (activeField?.value ?? '').trim();
        if (!step.strict || !(code.length > inBox.length && code.endsWith(inBox))) return;
      }
      const inField = !!activeField || !!(active as HTMLElement | null)?.isContentEditable;
      // the slower legacy rule only counts when nothing is focused and no dialog is open (as before)
      if (!step.strict && (inField || anyDialogOpen())) return;
      // the scanner's Enter / Tab must not submit, confirm or move anything
      e.preventDefault();
      e.stopImmediatePropagation();
      if (step.strict) {
        // take the scanned characters out of every field / numpad / PIN pad they landed in (a barcode field the
        // burst ended in is emptied: the code is handled here)
        fields.forEach((value, el) => {
          if (el.isConnected) setFieldValue(el, isBarcodeField(el) ? '' : value);
        });
        if (activeField && isBarcodeField(activeField) && activeField.value) setFieldValue(activeField, '');
        restoreBurstAware();
      }
      // the POS routes it (also while the payment dialog is open: its success screen starts the next bill, otherwise
      // a notice, use-pos-controller.ts)
      scanned(code);
    };

    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusChange, true);
    document.addEventListener('focusout', onFocusChange, true);
    window.addEventListener('blur', onFocusChange);
    window.addEventListener('focus', onFocusChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusChange, true);
      document.removeEventListener('focusout', onFocusChange, true);
      window.removeEventListener('blur', onFocusChange);
      window.removeEventListener('focus', onFocusChange);
    };
  }, [enabled]);
}

/** Notice for a scan the POS cannot take right now (the payment dialog is open). */
export function paymentOpenScanNotice() {
  toast.warning(PAYMENT_OPEN_SCAN_NOTICE, { id: 'scan-payment-open' });
}
