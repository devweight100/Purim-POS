# A4 documents: fixed header / footer on every sheet (2026-12-03)

Owner request: "ส่วนหัวกระดาษ และท้ายกระดาษต้องอยู่ตำแหน่งเดิมเสมอ ไม่ว่าเอกสารนั้นจะมีรายการมากหรือน้อย" — on every A4 document the
header and the footer sit at the same place on every sheet, whether the document has 1 item or 100.

## The frame (one implementation)

- `frontend/src/lib/a4-layout.ts` (pure, unit-tested): the sheet is 210 × 297 mm; the frame uses 296 mm (`A4_FRAME_MM`, so the
  last mm never spills onto a new printed sheet). Each sheet = padding + **header band** + **table band** + **footer band**, every
  band of FIXED height (`A4FrameLayout`: `paddingMm`, `headerMm`, `footerMm`, `tableHeadMm`, `fontPx`, `linePx`, `rowPadPx`).
  - `a4BodyMm`, `a4RowsMm`: height of the table band / of its rows.
  - `a4RowMm(layout, lines)`: a row is exactly `lines × linePx + rowPadPx`.
  - `estimateLines(text, charsPerLine, maxLines)` + `charsPerLine(widthMm, fontPx)`: a conservative line count (every character
    with width counts as 0.62 em; Thai above / below marks are skipped), clamped.
  - `paginateA4(heightsMm, availableMm, amounts?)`: splits rows over sheets in order, never splits a row, always at least one
    sheet; gives `pageNo / pageCount / isFirst / isLast`, `pageSum`, `broughtForward` (ยอดยกมา) and `carriedForward` (ยอดยกไป),
    rounded to the satang.
- `frontend/src/components/common/A4PagedDocument.tsx`: renders the stack of `.a4-page` sheets (`.a4-preview-stack`). Every sheet
  gets the **full** header (`header(page)`) and the **full** footer (`footer(page)`) in bands of the planned height, the rows of
  that sheet with their exact planned height (text clamped with `A4Clamp` to the planned lines, so a row can never be taller), a
  blank filler row that keeps the column lines down to the footer, and "หน้า X/Y" at the bottom of the footer band.
  - `A4CarriedForward`: the box shown on non-final sheets in place of the totals ("ยอดยกไป" with the running total; "ยอดยกมา +
    หน้านี้" from sheet 2).
  - `a4WordsText(page, total)`: amount in words on the last sheet, "(ยอดยกไป …)" before it.
  - Markers for tests: `data-a4-document`, `data-a4-pages`, `data-a4-page`, `data-a4-section="header|body|footer"`,
    `data-a4-row`, `data-a4-filler`, `data-a4-page-number`, `data-a4-carried`.
- Rows are planned, not measured, so the preview, the print and the PDF split the same way: print (`printDocumentIframe`, one
  `.a4-page` per printed sheet, `@page` margin 0) and the PDF (`exportElementToPdf`, one canvas per `.a4-page`) use the same sheets.
  Print CSS sets `.a4-page` to `height:auto; min-height:296mm`; the bands add up to 296 mm, so the printed sheet is the preview.

## Documents

| Document | Component | Layout (header / footer mm) | Running total |
|---|---|---|---|
| Receipt / tax invoice / itemized billing note (also debt receipt A4) | `ReceiptA4PdfModal` (`receiptA4Layout`, `receiptA4RowLines`) | 66 / 84 (+16 claim info, +4 per payment over 2) | line amounts |
| Purchase order | `PurchaseOrderPdfModal` (`PO_A4_LAYOUT`, `poA4RowLines`) | 73 / 74 | line amounts |
| Billing note (multi-bill) | `BillingNoteA4Modal` (`BILLING_NOTE_A4_LAYOUT`, `billingNoteRowLines`) | 60 / 76 | remaining debt ("ยอดค้างชำระยกไป") |
| Supplier return / debit note | `SupplierReturnPdfModal` (`SUPPLIER_RETURN_A4_LAYOUT`, `supplierReturnRowLines`) | 68 / 82 | line cost |
| Payment voucher | `PaymentVoucherModal` (`paymentVoucherLayout`, `voucherRows`) | 74 (+16 cancelled) / 73 (+12 note) | bills − debit notes − discount |
| Claim voucher (single item) | `ClaimReceiptPdfModal` (`claimA4Layout`, `claimA4RowLines`) | 68 / 90 + resolution block (+12 note) | — |
| Delivery note A4 | `DeliveryNoteView` `DeliveryNoteA4` (`deliveryNoteA4Layout`, `deliveryNoteRowLines`) | 62 (+8 note) / 62 (+6 per extra total line) | line totals ("รวมค่าสินค้ายกไป") |

The header and footer contents are unchanged from before (shop header, title / number / barcode, customer or supplier box,
totals, words, notes, signatures); only spacing was tightened so they fit their band. Long free text in a band (address,
note) is clamped to 2 lines. Band heights were checked in a browser for 1 and 30 items: no band overflows (≤ 1 px rounding).

Also: the claim voucher's "สลิป 80mm | กระดาษ A4" toggle now has an 8 px gap.

## Adding a new A4 document

Use `A4PagedDocument`: pick an `A4FrameLayout` (measure the header / footer once in the browser, round up), compute row lines with
`estimateLines` for the wrapping columns, clamp those cells with `A4Clamp`, and show `A4CarriedForward` instead of the totals when
`!page.isLast`. Do not size rows from the DOM.

## Tests

- vitest `src/lib/__tests__/a4-layout.test.ts`: bands, row height, line estimate, 1 item, no items, exactly a page, page + 1,
  many pages with carried sums, tall rows, satang rounding.
- vitest `src/components/common/__tests__/A4PagedDocument.test.tsx`: full header / footer on every sheet, "หน้า X/Y", carried box
  only on non-final sheets, words text, row plans of the delivery note / supplier return / voucher.
- vitest `pos-debt-a4-po-pagination.test.tsx`: PO and billing note split with the frame.
- Playwright `e2e/54-a4-fixed-layout.spec.ts`: receipt A4 (from `/orders`) and PO A4 (from `/purchase-orders`) with 1 vs 30 items
  — header / body / footer tops identical (in mm of the sheet) on every sheet and between the two, no band overflow, labels
  "หน้า X/Y", "ยอดยกไป" on every sheet but the last; billing note A4 bands.

## Not done

- The line estimate is conservative: a sheet may hold a little fewer rows than would physically fit.
- Extremely long names are cut with "…" after 3 lines (the full name is on the 80 mm slip and in the system).
- A shop header text (Settings) longer than about 3 lines is cut by the header band.
