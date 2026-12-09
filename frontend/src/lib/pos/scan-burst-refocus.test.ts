import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refocusAfterScan } from './scan-burst';

/**
 * CI-only failure of e2e 60 (2026-12-09): the cashier focused the search box within the 10 ms after a scan and the
 * late "back to the scan box" timer took it away. The timer now leaves a field picked in the meantime alone.
 */
type El = { tagName: string; focus: () => void };
const doc: { activeElement: El | null; body: El; documentElement: El } = {
  activeElement: null,
  body: { tagName: 'BODY', focus: () => undefined },
  documentElement: { tagName: 'HTML', focus: () => undefined },
};
const el = (tagName: string): El => {
  const e: El = { tagName, focus: () => { doc.activeElement = e; } };
  return e;
};

describe('refocusAfterScan', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('document', doc);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a field picked after the scan keeps the focus', () => {
    const box = el('INPUT');
    const search = el('INPUT');
    box.focus();
    refocusAfterScan(() => box as unknown as HTMLElement, 10);
    search.focus();
    vi.advanceTimersByTime(10);
    expect(doc.activeElement).toBe(search);
  });

  it('a scan typed in the search box (focus unchanged) goes back to the scan box', () => {
    const box = el('INPUT');
    const search = el('INPUT');
    search.focus();
    refocusAfterScan(() => box as unknown as HTMLElement, 10);
    vi.advanceTimersByTime(10);
    expect(doc.activeElement).toBe(box);
  });

  it('a focus lost in the meantime (page / frame) goes back to the scan box', () => {
    const box = el('INPUT');
    box.focus();
    refocusAfterScan(() => box as unknown as HTMLElement, 10);
    doc.activeElement = doc.body;
    vi.advanceTimersByTime(10);
    expect(doc.activeElement).toBe(box);
    refocusAfterScan(() => box as unknown as HTMLElement, 10);
    doc.activeElement = el('IFRAME');
    vi.advanceTimersByTime(10);
    expect(doc.activeElement).toBe(box);
  });
});
