import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { A4CarriedForward, A4PagedDocument, a4WordsText } from '../A4PagedDocument';
import { a4RowMm, a4RowsMm, type A4FrameLayout } from '@/lib/a4-layout';
import { deliveryNoteRowLines } from '@/components/pos/DeliveryNoteView';
import { supplierReturnRowLines } from '@/components/supplier-returns/SupplierReturnPdfModal';
import { voucherRows } from '@/components/payables/PaymentVoucherModal';

/** docs/a4-fixed-layout.md: every sheet repeats the full header and footer; rows split by planned height. */
const L: A4FrameLayout = { paddingMm: 10, headerMm: 60, footerMm: 80, tableHeadMm: 8, fontPx: 12, linePx: 16, rowPadPx: 8 };
const perPage = Math.floor(a4RowsMm(L) / a4RowMm(L, 1));

function render(n: number) {
  const amounts = Array.from({ length: n }, () => 10);
  return renderToStaticMarkup(
    <A4PagedDocument
      layout={L}
      rowLines={amounts.map(() => 1)}
      amounts={amounts}
      header={(p) => <div data-h="">HEAD {p.pageNo}</div>}
      tableHead={<th>name</th>}
      renderRow={(i) => <td>row {i}</td>}
      fillerCells={['']}
      footer={(p) => (p.isLast ? <div>TOTAL {n * 10}</div> : <A4CarriedForward page={p} />)}
    />,
  );
}
const count = (html: string, s: string) => html.split(s).length - 1;

describe('A4PagedDocument', () => {
  it('1 item: one sheet with header, table, footer, page 1/1 and the real total', () => {
    const html = render(1);
    expect(count(html, 'data-a4-page="')).toBe(1);
    expect(count(html, 'data-a4-section="header"')).toBe(1);
    expect(count(html, 'data-a4-section="footer"')).toBe(1);
    expect(html).toContain('หน้า 1/1');
    expect(html).toContain('TOTAL 10');
    expect(html).not.toContain('data-a4-carried');
    expect(html).toContain('height:60mm');
    expect(html).toContain('height:80mm');
  });

  it('page + 1 items: two sheets, both with the full header and footer; carried forward on sheet 1 only', () => {
    const html = render(perPage + 1);
    expect(count(html, 'data-a4-page="')).toBe(2);
    expect(count(html, 'data-h=""')).toBe(2);
    expect(count(html, 'data-a4-section="footer"')).toBe(2);
    expect(html).toContain('หน้า 1/2');
    expect(html).toContain('หน้า 2/2');
    expect(count(html, 'data-a4-carried')).toBe(1);
    expect(html).toContain(`TOTAL ${(perPage + 1) * 10}`);
    expect(count(html, 'data-a4-row=')).toBe(perPage + 1);
  });

  it('words box: words of the total on the last sheet, a carried note before it', () => {
    const page = { rows: [], pageNo: 1, pageCount: 2, isFirst: true, isLast: false, usedMm: 0, pageSum: 100, broughtForward: 0, carriedForward: 100 };
    expect(a4WordsText(page, 250)).toContain('ยอดยกไป');
    expect(a4WordsText({ ...page, isLast: true }, 250)).toBe('สองร้อยห้าสิบบาทถ้วน');
  });
});

describe('row plans of the converted documents', () => {
  it('delivery note: long name / note / per-unit discount need more lines', () => {
    const base = { quantity: 1, unitName: 'ชิ้น', unitPrice: 10, discount: 0, lineTotal: 10 };
    const [a, b, c] = deliveryNoteRowLines([
      { ...base, name: 'ปูน' },
      { ...base, name: 'ท่อพีวีซี ชั้น 13.5 ขนาด 1 นิ้ว ยาว 4 เมตร รุ่นอุตสาหกรรมงานหนักพิเศษ สีฟ้า มาตรฐาน มอก. '.repeat(2), note: 'ตัดครึ่ง' },
      { ...base, name: 'ปูน', discount: 5, discountNote: '฿5.00/หน่วย' },
    ] as never);
    expect(a).toBe(1);
    expect(b).toBeGreaterThanOrEqual(3);
    expect(c).toBe(2);
  });
  it('supplier return: name + SKU line (+ claim line)', () => {
    const [a, b] = supplierReturnRowLines([
      { printedName: 'ปูน', itemType: 'OVERSTOCK' },
      { printedName: 'ปูน', itemType: 'DEFECTIVE', claimId: 'CL1' },
    ]);
    expect(a).toBe(2);
    expect(b).toBe(3);
  });
  it('payment voucher: bills, then debit notes (negative), then discount; amounts add up to the net paid', () => {
    const rows = voucherRows({
      bills: [{ poNumber: 'PO1', supplierInvoiceNo: 'INV1', amountPaid: 1000 }, { poNumber: 'PO2', supplierInvoiceNo: '', amountPaid: 500 }] as never,
      deductedNotes: [{ returnNoteId: 'SR1', amount: 200 }] as never,
      discountAmount: 50,
    });
    expect(rows.map((r) => r.kind)).toEqual(['bill', 'bill', 'note', 'discount']);
    expect(rows.reduce((s, r) => s + r.amount, 0)).toBe(1250);
  });
});
