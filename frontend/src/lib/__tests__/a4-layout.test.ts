import { describe, expect, it } from 'vitest';
import { A4_FRAME_MM, a4BodyMm, a4RowMm, a4RowsMm, charsPerLine, estimateLines, paginateA4, PX_MM, type A4FrameLayout } from '@/lib/a4-layout';

/** docs/a4-fixed-layout.md: header / table / footer bands of fixed height; rows split over sheets. */
const L: A4FrameLayout = { paddingMm: 8, headerMm: 60, footerMm: 80, tableHeadMm: 7, fontPx: 11, linePx: 15, rowPadPx: 7 };

describe('A4 frame bands', () => {
  it('header + table + footer + padding fill the 296 mm frame on every sheet', () => {
    expect(a4BodyMm(L)).toBeCloseTo(A4_FRAME_MM - 16 - 60 - 80);
    expect(2 * L.paddingMm + L.headerMm + a4BodyMm(L) + L.footerMm).toBeCloseTo(296);
    expect(a4RowsMm(L)).toBeCloseTo(a4BodyMm(L) - 7);
  });
  it('a row is lines x line height + padding', () => {
    expect(a4RowMm(L, 1)).toBeCloseTo(22 * PX_MM);
    expect(a4RowMm(L, 3)).toBeCloseTo(52 * PX_MM);
    expect(a4RowMm(L, 0)).toBeCloseTo(a4RowMm(L, 1));
  });
});

describe('estimateLines (conservative, clamped)', () => {
  it('counts every character with width (Thai above/below marks skipped), line breaks, and clamps to maxLines', () => {
    expect(estimateLines('', 10)).toBe(1);
    expect(estimateLines(undefined, 10)).toBe(1);
    expect(estimateLines('1234567890', 10)).toBe(1);
    expect(estimateLines('12345678901', 10)).toBe(2);
    expect(estimateLines('ปูนซีเมนต์', 5)).toBe(2); // 10 code points, 7 with width
    expect(estimateLines('ปูนซีเมนต์', 7)).toBe(1);
    expect(estimateLines('ปูนซีเมนต์', 6)).toBe(2);
    expect(estimateLines('a\nb', 10)).toBe(2);
    expect(estimateLines('x'.repeat(500), 10)).toBe(3);
    expect(estimateLines('x'.repeat(500), 10, 5)).toBe(5);
  });
  it('chars per line from the column width', () => {
    // 80 mm = 302 px; minus 12 px padding = 290 px / 6.82 px = 42
    expect(charsPerLine(80, 11)).toBe(42);
    expect(charsPerLine(1, 11)).toBe(1);
  });
});

describe('paginateA4', () => {
  const row = a4RowMm(L, 1);
  const perPage = Math.floor(a4RowsMm(L) / row);
  const rows = (n: number) => Array.from({ length: n }, () => row);

  it('1 item: one sheet, carried totals equal the item', () => {
    const p = paginateA4(rows(1), a4RowsMm(L), [120]);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ rows: [0], pageNo: 1, pageCount: 1, isFirst: true, isLast: true, pageSum: 120, broughtForward: 0, carriedForward: 120 });
  });
  it('no items: one blank sheet', () => {
    const p = paginateA4([], a4RowsMm(L));
    expect(p).toHaveLength(1);
    expect(p[0].rows).toEqual([]);
    expect(p[0].isLast).toBe(true);
  });
  it('exactly a page fits on one sheet, one more opens a second', () => {
    expect(paginateA4(rows(perPage), a4RowsMm(L))).toHaveLength(1);
    const two = paginateA4(rows(perPage + 1), a4RowsMm(L));
    expect(two).toHaveLength(2);
    expect(two[0].rows).toHaveLength(perPage);
    expect(two[1].rows).toEqual([perPage]);
    expect(two.map((x) => [x.pageNo, x.pageCount, x.isFirst, x.isLast])).toEqual([[1, 2, true, false], [2, 2, false, true]]);
  });
  it('many pages keep the order, never exceed the table band, and carry the running totals', () => {
    const n = perPage * 3 + 5;
    const amounts = Array.from({ length: n }, (_, i) => 10.1 + i);
    const p = paginateA4(rows(n), a4RowsMm(L), amounts);
    expect(p).toHaveLength(4);
    expect(p.flatMap((x) => x.rows)).toEqual(Array.from({ length: n }, (_, i) => i));
    for (const x of p) expect(x.usedMm).toBeLessThanOrEqual(a4RowsMm(L) + 1e-6);
    let sum = 0;
    for (const x of p) {
      expect(x.broughtForward).toBeCloseTo(sum, 2);
      const pageSum = x.rows.reduce((s, i) => s + amounts[i], 0);
      expect(x.pageSum).toBeCloseTo(pageSum, 2);
      sum += pageSum;
      expect(x.carriedForward).toBeCloseTo(sum, 2);
    }
    expect(p[3].carriedForward).toBeCloseTo(amounts.reduce((s, a) => s + a, 0), 2);
  });
  it('tall (wrapped) rows take more room: fewer rows per sheet, a too-tall row still gets its own sheet', () => {
    const tall = a4RowMm(L, 3);
    const p = paginateA4([row, tall, tall, tall, tall, tall, tall, tall, tall, tall, tall, tall, tall, tall, tall], a4RowsMm(L));
    for (const x of p) expect(x.usedMm).toBeLessThanOrEqual(a4RowsMm(L) + 1e-6);
    expect(p.length).toBeGreaterThan(1);
    const huge = paginateA4([row, 999, row], a4RowsMm(L));
    expect(huge.map((x) => x.rows)).toEqual([[0], [1], [2]]);
  });
  it('carried sums are rounded to the satang', () => {
    const p = paginateA4([row, row], row, [0.1, 0.2]);
    expect(p.map((x) => x.carriedForward)).toEqual([0.1, 0.3]);
  });
});
