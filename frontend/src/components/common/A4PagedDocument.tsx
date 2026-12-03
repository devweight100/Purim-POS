import React from 'react';
import { a4BodyMm, a4RowMm, a4RowsMm, paginateA4, type A4FrameLayout, type A4Page } from '@/lib/a4-layout';
import { formatCurrency, thaiBahtText } from '@/lib/utils';

/**
 * The one A4 page frame of every printed A4 document (docs/a4-fixed-layout.md): each `.a4-page` sheet is
 * header band (fixed height, full header on every sheet) / item table band (fixed height) / footer band (fixed height,
 * full footer on every sheet, "หน้า X/Y" at its bottom). The header and footer therefore sit at the same place on every
 * sheet whatever the number of items. Rows are split by `paginateA4` from planned row heights; each row gets exactly
 * its planned height and a blank filler row keeps the table's column lines down to the footer.
 *
 * Print (pdf-print-service: one `.a4-page` per printed sheet, @page margin 0) and the PDF (one canvas per `.a4-page`)
 * use the same sheets as the preview.
 */
export interface A4PagedDocumentProps {
  layout: A4FrameLayout;
  /** text lines of each item row (see estimateLines); the row is exactly that tall */
  rowLines: number[];
  /** amount of each row for the running totals (ยอดยกไป); omit when the document has none */
  amounts?: number[];
  header: (page: A4Page) => React.ReactNode;
  /** the cells (<th>) of the table header row */
  tableHead: React.ReactNode;
  /** the cells (<td>) of row `index`; `lines` = its planned number of text lines */
  renderRow: (index: number, lines: number, page: A4Page) => React.ReactNode;
  rowClassName?: (index: number) => string;
  /** data-testid of every item row */
  rowTestId?: string;
  /** class of each blank filler cell (column borders), one per column */
  fillerCells: string[];
  footer: (page: A4Page) => React.ReactNode;
  /** classes of the box around the table (border / rounding) */
  tableBoxClassName?: string;
  tableClassName?: string;
  theadClassName?: string;
  pageClassName?: string;
  pageTestId?: string;
  className?: string;
}

export const A4PagedDocument = React.forwardRef<HTMLDivElement, A4PagedDocumentProps>(function A4PagedDocument(
  {
    layout, rowLines, amounts, header, tableHead, renderRow, rowClassName, rowTestId, fillerCells, footer,
    tableBoxClassName = 'border border-slate-300 rounded-xl overflow-hidden bg-white',
    tableClassName = '', theadClassName = 'bg-slate-100', pageClassName = '', pageTestId, className = '',
  },
  ref,
) {
  const heights = rowLines.map((n) => a4RowMm(layout, n));
  const pages = paginateA4(heights, a4RowsMm(layout), amounts);
  const bodyMm = a4BodyMm(layout);
  return (
    <div ref={ref} className={`a4-preview-stack flex flex-col gap-4 ${className}`} data-a4-document="" data-a4-pages={pages.length}>
      {pages.map((page) => {
        // blank space under the rows (1 mm kept back for borders / rounding)
        const fillerMm = Math.max(0, a4RowsMm(layout) - page.usedMm - 1);
        return (
          <div
            key={page.pageNo}
            data-testid={pageTestId}
            data-a4-page={page.pageNo}
            className={`a4-page a4-container shrink-0 bg-white text-slate-900 font-sans border border-slate-300 rounded-sm shadow-xl ${pageClassName}`}
            style={{ width: '210mm', maxWidth: '210mm', height: '297mm', padding: `${layout.paddingMm}mm`, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
          >
            <div data-a4-section="header" style={{ height: `${layout.headerMm}mm`, flex: 'none', overflow: 'hidden' }}>
              {header(page)}
            </div>
            <div data-a4-section="body" style={{ height: `${bodyMm}mm`, flex: 'none', overflow: 'hidden' }}>
              <div className={tableBoxClassName} style={{ height: '100%' }}>
                <table
                  className={`w-full table-fixed border-collapse text-left ${tableClassName}`}
                  style={{ fontSize: `${layout.fontPx}px`, lineHeight: `${layout.linePx}px` }}
                >
                  <thead className={theadClassName}>
                    <tr style={{ height: `${layout.tableHeadMm}mm` }}>{tableHead}</tr>
                  </thead>
                  <tbody>
                    {page.rows.map((i) => (
                      <tr key={i} data-a4-row={i} data-testid={rowTestId} className={rowClassName?.(i) ?? ''} style={{ height: `${heights[i]}mm` }}>
                        {renderRow(i, rowLines[i], page)}
                      </tr>
                    ))}
                    {fillerMm > 0.5 && (
                      <tr aria-hidden="true" data-a4-filler="" style={{ height: `${fillerMm}mm` }}>
                        {fillerCells.map((c, k) => <td key={k} className={c} />)}
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <div data-a4-section="footer" style={{ height: `${layout.footerMm}mm`, flex: 'none', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
              {footer(page)}
              <p data-a4-page-number="" className="mt-auto pt-0.5 text-center text-[9.5px] leading-none text-slate-500">
                หน้า {page.pageNo}/{page.pageCount}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
});

/** Text clamped to `lines` lines (the row height planned for it); an extreme value ends with "…" instead of overflowing. */
export function A4Clamp({ lines, className = '', children }: { lines: number; className?: string; children: React.ReactNode }) {
  return (
    <div
      className={className}
      style={{ display: '-webkit-box', WebkitLineClamp: Math.max(1, lines), WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}
    >
      {children}
    </div>
  );
}

/**
 * Totals box of a non-final sheet: "ยอดยกไป" with the running total so far, in place of the real totals
 * (which only the last sheet shows). `height` keeps it the size of the totals box it replaces.
 */
export function A4CarriedForward({ page, className = '', label = 'ยอดยกไป (Carried Forward)' }: { page: A4Page; className?: string; label?: string }) {
  return (
    <div data-a4-carried="" className={`flex flex-col justify-center gap-0.5 border-2 border-dashed border-slate-400 rounded-xl bg-slate-50 px-3 py-2 text-xs ${className}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-black text-slate-900">{label}</span>
        <span className="font-mono text-base font-black text-slate-900">{formatCurrency(page.carriedForward)}</span>
      </div>
      {page.broughtForward > 0 && (
        <div className="flex items-center justify-between gap-2 text-[10.5px] text-slate-600">
          <span>ยอดยกมา {formatCurrency(page.broughtForward)} + หน้านี้ {formatCurrency(page.pageSum)}</span>
        </div>
      )}
      <div className="text-[10.5px] font-bold text-slate-600">มีต่อหน้าถัดไป ... (ยอดรวมสุทธิอยู่หน้าสุดท้าย)</div>
    </div>
  );
}

/** "Amount in words" box text for a sheet: the words of the total on the last sheet, a continuation note before it. */
export function a4WordsText(page: A4Page, finalAmount: number): string {
  return page.isLast ? thaiBahtText(finalAmount) : `(ยอดยกไป ${thaiBahtText(page.carriedForward)})`;
}
