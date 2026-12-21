# A4 PDF: Thai text cut in half (ตัวหนังสือในไฟล์ PDF A4 ขาดครึ่ง)

## Owner report (2026-12-21)

"แก้ไขการปริ้น A4 ให้หน่อยอันนี้ส่งออกมาเป็น pdf ก่อนแล้วสั่งปริ้น ตัวหนังสือแสดงไม่ครบ ตำแหน่ง ต้นฉบับกับชำระแล้วขาดครึ่งๆกลางๆ"

The owner exported an installment receipt (Receipt_Inst1_…) to PDF and then printed it. Three things were cut through
the middle:
- every item name;
- the "ชำระงวดที่ 1" and "ต้นฉบับ (ORIGINAL)" badges;
- "หน้า 1/1".

## Cause

The A4 PDF ("ดาวน์โหลด PDF", "เปิดแท็บใหม่") is a picture of each `.a4-page`, drawn by html2canvas 1.4
(`lib/pdf-print-service.ts` `buildA4Pdf`).

html2canvas measures each font's baseline in the live page with a 1×1 GIF `<img>`. Tailwind's preflight sets
`img { display: block }`, which breaks that measurement. As a result every text is drawn about 1/3 line too low.
Text in a clipped box was cut in half:
- item names (`A4Clamp`, 1–3 lines);
- the badges;
- the footer band with the page number.

Other text shifted down without being cut. The bill picture (`BillImageCard`) already had a fix for this, but only for
itself.

## Fix

`withPlainPageBackground` in `pdf-print-service.ts` already wraps every html2canvas capture: `buildA4Pdf` /
`exportElementToPdf` / `capturePrintable`. It now also adds
`img[src="<html2canvas metrics GIF>"] { display: inline !important }` for the time of the capture, and removes it after.

This fixes every PDF and picture made through the service, not only the receipt:
- receipt / tax invoice / installment receipt / itemized billing note A4;
- debt receipt, billing note, PO, supplier return, payment voucher, claim voucher, delivery note A4;
- shift summary PDF, barcode labels;
- the bill picture (its own copy of the fix was removed; `H2C_METRICS_GIF` lives in `pdf-print-service.ts`).

Direct printing ("พิมพ์เอกสาร A4") prints the page as HTML, laid out by the browser, and was not affected. Checked with
the installment receipt: printed to PDF by Chromium, every text whole.

## Updates

Server update only (frontend). No migration, no desktop change. PDFs saved before the update keep the cut text:
export them again.

## Tests

- Playwright `e2e/84-a4-pdf-thai-text.spec.ts`: an installment receipt (credit sale + first payment), "ต้นฉบับ", then
  "ดาวน์โหลด PDF" (file `Receipt_Inst1_<no>.pdf`). It reads the sheet picture the PDF is made of and checks two things:
  - the white letters of both badges are centred in the badge, with < 10 % in its bottom fifth;
  - the item name is not pushed to the bottom of its cell (< 30 % in the bottom fifth).

  Without the fix the same check measured 38–41 % (badges) and 75 % (name), so the test fails.
- Specs 54 (A4 frames), 48 (debt / PO A4) and 68 (bill picture) pass.

## Sharpness (same day)

Owner: "แล้วปริ้นออกมาก็ไม่ค่อยชัดด้วย". The A4 PDF held one JPEG per sheet at 240 ppi (scale 2.5, quality 0.95). On paper
the letters had soft edges, and JPEG blurred them further.

Now `buildA4Pdf` draws each sheet at `A4_PDF_SCALE = 4` (3176 × 4492 px = **384 ppi**) and stores it as **PNG**
(lossless, jsPDF 'FAST' compression). This applies to every A4 PDF ("ดาวน์โหลด PDF" and "เปิดแท็บใหม่"); the 80 mm
slip PDF is unchanged.

Measured on a 12-item receipt, 1 sheet (Chromium):

| | ppi | format | file size | time to make |
|---|---|---|---|---|
| before | 240 | JPEG 0.95 | 0.63 MB | 1.3 s |
| **now** | **384** | **PNG** | **0.85 MB** | **2.9 s** |
| tried: 384 ppi JPEG 0.92 | 384 | JPEG | 1.03 MB | 1.1 s |
| tried: 480 ppi PNG | 480 | PNG | 1.13 MB | 3.8 s |

At 600 dpi zoom, 384 ppi PNG is clearly sharper than before; 480 ppi adds little for its size. A document of several
sheets grows by about 0.85 MB and 3 s per sheet. Direct printing ("พิมพ์เอกสาร A4") prints HTML at the printer's own
resolution and was already sharp.

Spec 84 also checks the sheet picture is > 380 ppi.
