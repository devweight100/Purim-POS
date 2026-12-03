import { roundSatang } from '@shared/money';

/**
 * Fixed A4 page frame (docs/a4-fixed-layout.md, owner 2026-12-03): "ส่วนหัวกระดาษ และท้ายกระดาษต้องอยู่ตำแหน่งเดิมเสมอ
 * ไม่ว่าเอกสารนั้นจะมีรายการมากหรือน้อย". Every A4 document is a stack of 210 x 297 mm sheets cut into three bands of
 * FIXED height: header (top), item table (middle), footer (bottom). Few items leave blank table space; more items than
 * the table holds go on the next sheet, which repeats the same header and footer at the same positions.
 *
 * Row heights are worked out here, not measured in the browser, so the preview, the print and the PDF page the same
 * way and the split is unit-tested. Each row is given an exact height (lines x line height + padding) and its text is
 * clamped to that many lines, so a row can never be taller than planned and nothing can push the footer.
 */

/** Usable sheet height in mm: printed sheets are 297 mm, the frame uses 296 so the last mm never spills to a new sheet. */
export const A4_FRAME_MM = 296;
export const A4_WIDTH_MM = 210;
/** 1 CSS px in mm (96 dpi). */
export const PX_MM = 25.4 / 96;

export interface A4FrameLayout {
  /** sheet padding (all sides), mm */
  paddingMm: number;
  /** fixed height of the header band, mm (same on every sheet) */
  headerMm: number;
  /** fixed height of the footer band, mm (same on every sheet; includes the "หน้า X/Y" line) */
  footerMm: number;
  /** height of the table's header row, mm */
  tableHeadMm: number;
  /** font size / line height of the item rows, px */
  fontPx: number;
  linePx: number;
  /** vertical padding + border of one item row, px (top + bottom) */
  rowPadPx: number;
}

/** Height of the item table band (between header and footer), mm. */
export function a4BodyMm(l: A4FrameLayout): number {
  return A4_FRAME_MM - 2 * l.paddingMm - l.headerMm - l.footerMm;
}

/** Height available for item rows (table band minus its header row), mm. */
export function a4RowsMm(l: A4FrameLayout): number {
  return a4BodyMm(l) - l.tableHeadMm;
}

/** Exact height of an item row of `lines` text lines, mm. */
export function a4RowMm(l: A4FrameLayout, lines: number): number {
  return (Math.max(1, lines) * l.linePx + l.rowPadPx) * PX_MM;
}

/**
 * Text lines a cell needs, estimated conservatively (more lines rather than fewer): every character that takes width
 * counts as a wide one (0.62 em, `charsPerLine`); only Thai vowel / tone marks written above or below a consonant
 * (zero width) are skipped; explicit line breaks start a new line. Clamped to 1..maxLines (the cell is clamped to the
 * same number of lines, so an extreme name is cut with "…" instead of overflowing).
 */
export function estimateLines(text: string | null | undefined, charsPerLine: number, maxLines = 3): number {
  const cpl = Math.max(1, Math.floor(charsPerLine));
  const parts = String(text ?? '').split(/\r?\n/);
  let lines = 0;
  for (const p of parts) lines += Math.max(1, Math.ceil(Array.from(p).filter((ch) => !THAI_ZERO_WIDTH.test(ch)).length / cpl));
  return Math.min(Math.max(1, maxLines), Math.max(1, lines));
}

/** Thai marks drawn above / below the consonant before them (no advance width). */
const THAI_ZERO_WIDTH = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/;

/** Characters per line of a column `widthMm` wide (minus `padPx` of cell padding) at `fontPx`. */
export function charsPerLine(widthMm: number, fontPx: number, padPx = 12): number {
  return Math.max(1, Math.floor((widthMm / PX_MM - padPx) / (fontPx * 0.62)));
}

export interface A4Page {
  /** row indexes on this sheet */
  rows: number[];
  /** 1-based sheet number and the number of sheets */
  pageNo: number;
  pageCount: number;
  isFirst: boolean;
  isLast: boolean;
  /** mm used by the rows of this sheet (the rest of the table band is blank) */
  usedMm: number;
  /** sum of `amounts` of the rows on this sheet */
  pageSum: number;
  /** running total brought from the previous sheets (ยอดยกมา) */
  broughtForward: number;
  /** running total after this sheet (ยอดยกไป on non-final sheets) */
  carriedForward: number;
}

/**
 * Splits rows (given their heights in mm) over sheets whose table band holds `availableMm`. Order is kept; a row is
 * never split; a single row taller than a sheet still gets a sheet of its own. Always returns at least one sheet (an
 * empty document prints one blank form). `amounts` (one per row) gives the running totals for ยอดยกไป / ยอดยกมา.
 */
export function paginateA4(heightsMm: number[], availableMm: number, amounts?: number[]): A4Page[] {
  const groups: { rows: number[]; used: number }[] = [];
  let cur: number[] = [];
  let used = 0;
  heightsMm.forEach((h, i) => {
    if (cur.length > 0 && used + h > availableMm + 1e-6) {
      groups.push({ rows: cur, used });
      cur = [];
      used = 0;
    }
    cur.push(i);
    used += h;
  });
  groups.push({ rows: cur, used });
  let running = 0;
  return groups.map((g, idx) => {
    const pageSum = roundSatang(g.rows.reduce((s, i) => s + (Number(amounts?.[i]) || 0), 0));
    const broughtForward = running;
    running = roundSatang(running + pageSum);
    return {
      rows: g.rows,
      pageNo: idx + 1,
      pageCount: groups.length,
      isFirst: idx === 0,
      isLast: idx === groups.length - 1,
      usedMm: g.used,
      pageSum,
      broughtForward,
      carriedForward: running,
    };
  });
}
