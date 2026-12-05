import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askDesktopForKeyboard } from './use-pos-focus-guard';

/**
 * Owner 2026-12-05: "สแกนบาร์โค้ดแล้วไม่ขึ้นอะไรเลย ... ต้องคลิกที่พื้นที่ว่างทีนึง" - the page lost the keyboard; it asks
 * the desktop app to give it back (docs/pos-scan-window-focus.md).
 */
// node environment: a minimal window / document
const doc = { visibilityState: 'visible', hasFocus: () => true };
const win: { electronAPI?: unknown } = {};

describe('askDesktopForKeyboard', () => {
  beforeEach(() => {
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    doc.visibilityState = 'visible';
    delete win.electronAPI;
  });

  it('asks the desktop app only when the visible page does not have the keyboard', () => {
    const ensurePageFocus = vi.fn().mockResolvedValue('contents');
    win.electronAPI = { ensurePageFocus };
    const hasFocus = vi.spyOn(doc, 'hasFocus').mockReturnValue(false);
    expect(askDesktopForKeyboard()).toBe(true);
    expect(ensurePageFocus).toHaveBeenCalledTimes(1);

    hasFocus.mockReturnValue(true);
    expect(askDesktopForKeyboard()).toBe(false);
    expect(ensurePageFocus).toHaveBeenCalledTimes(1);

    hasFocus.mockReturnValue(false);
    doc.visibilityState = 'hidden';
    expect(askDesktopForKeyboard()).toBe(false);
    expect(ensurePageFocus).toHaveBeenCalledTimes(1);
  });

  it('an older desktop client (no ensurePageFocus) or a plain browser: nothing happens, nothing breaks', () => {
    vi.spyOn(doc, 'hasFocus').mockReturnValue(false);
    expect(askDesktopForKeyboard()).toBe(false);
    win.electronAPI = {};
    expect(askDesktopForKeyboard()).toBe(false);
  });

  it('a failing call is swallowed', async () => {
    win.electronAPI = { ensurePageFocus: vi.fn().mockRejectedValue(new Error('x')) };
    vi.spyOn(doc, 'hasFocus').mockReturnValue(false);
    expect(askDesktopForKeyboard()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
  });
});
