# A4 PDF with real text (ตัวหนังสือในตารางเอกสาร A4 เบลอ)

## Owner report (2026-12-28)

"ตัวหนังสือในตารางเอกสาร A4 เบลอ ดูแล้วลายตาเพราะอะไรแก้ไขด่วน"

## Cause

There are two ways to print an A4 document:

| Way | What it makes | On paper |
|---|---|---|
| "พิมพ์เอกสาร A4" (direct) | the browser lays out the HTML and the printer draws the text | sharp |
| "ดาวน์โหลด PDF" / "เปิดแท็บใหม่", then print the PDF | a **picture** of each sheet (html2canvas, 384 ppi PNG, `buildA4Pdf`) | soft, patterned |

The owner prints through the PDF (docs/a4-pdf-thai-text.md: "ส่งออกมาเป็น pdf ก่อนแล้วสั่งปริ้น").

In the picture, every letter has a rim of grey pixels (anti-aliasing). The printer cannot print grey, so it turns those
rims into a dot pattern (halftone). It also scales the 384 ppi picture to its own 600 dpi. Small table text (11 px,
Thai tone marks close together) shows this most: edges look blurred and patterned ("ลายตา").

On screen the PDF looks almost the same as before; the difference is on paper. Checked here:

- the picture PDF holds one 3176 × 4492 image per page and no font;
- the same document laid out by Chromium holds Sarabun fonts and no image.

## Fix

In the desktop app, the PDF is now written by the app from the same print HTML as "พิมพ์เอกสาร A4" (Chromium
`printToPDF`). Text stays text with Sarabun embedded, so the printer draws it at its own resolution, as sharp as direct
printing.

- `desktop/a4-pdf.js` `htmlToA4Pdf`; IPC `a4-pdf`; preload `electronAPI.a4Pdf`, `printCapabilities.a4Pdf = 1`.
- Web: `buildA4PdfBlob(element, title)` in `lib/pdf-print-service.ts`.
  - It uses the app when `electronAPI.a4Pdf` exists.
  - Otherwise it falls back to the picture PDF: in a browser, in an older app, or when the app fails.
- Used by:
  - every A4 "ดาวน์โหลด PDF" (`exportElementToPdf(..., 'a4')`): receipt / tax invoice, billing note, PO, supplier return,
    payment voucher, claim;
  - "เปิดแท็บใหม่" (receipt, billing note).
- The 80 mm slip PDF, barcode stickers and the bill picture are unchanged.
- In a plain browser (not the desktop app), the PDF stays a picture. For sharp paper there, use "พิมพ์เอกสาร A4" (the
  browser's own "Save as PDF" in that dialog also keeps the text).

## Updates

Server update plus the **desktop app** (new version). The client app updates from the server: after "อัปเดตระบบ (GitHub)"
on the server, each cashier PC's app offers the update, or install `Purim-POS-Client-Setup.exe`. Until a PC is updated, its
PDFs stay pictures as before. PDFs saved earlier stay as they are: make them again.

## Tests

- `desktop/a4-pdf.e2e.js` (`npm run test:a4-pdf`, real Electron; on Linux `xvfb-run -a npx electron --no-sandbox a4-pdf.e2e.js`):
  one A4 page, fonts embedded, no picture, two sheets → two pages, an empty document refused.
- Playwright `e2e/96-a4-pdf-real-text.spec.ts` (stand-in desktop bridge):
  - the print HTML of the shown receipt goes to the app, and its PDF is what is downloaded and opened in a new tab;
  - when the app fails, the picture PDF is still made.
- Spec 84 (picture PDF in a browser) and specs 48 / 54 still pass.
