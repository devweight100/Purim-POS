# Barcode sticker printing (`/barcode-labels`) — blank stickers fix (2026-12-04)

Owner: "ส่วนปริ้นบาร์โค้ดปริ้นแล้วไม่ออก เครื่องทำงานแต่ไม่ปริ้นอะไรไม่ออกเลย" — printing from the desktop app with a label
printer selected (silent, no dialog), the printer feeds stickers but they are all blank. The printer's own software and
the Windows test page print fine, so hardware, paper and driver work.

## 1. Root cause

The page sent the sticker rows as `printSilent({ html, format: 'a4', printerName })`. The desktop app's A4 route
(`desktop/main.js` `printViaDriver(html, printer, isA4 = true)`) calls

```js
webContents.print({ silent: true, printBackground: true, margins: { marginType: 'none' }, deviceName })   // no pageSize
```

Two things in Electron 33 / Chromium 130 make that an A4 job no matter what the sticker HTML says:

1. **No `pageSize` means A4.** Electron's `WebContents.prototype.print` (`lib/browser/api/web-contents.ts`, v33.4.11):
   `const pageSize = options.pageSize ?? 'A4';` and turns it into `mediaSize` (210 × 297 mm). Chromium writes that into
   the driver's DEVMODE (`printing_context_win.cc`), so the label driver is asked for an A4 page.
2. **The sticker's `@page { size: 100mm 25mm }` is ignored.** For HTML sent to a printer Chromium uses
   `kCenterShrinkToFitPaper`, and `marginType: 'none'` sets `ignore_css_margins`; together they set
   `ignore_page_size = true` (`print_render_frame_helper.cc`: `ShouldIgnoreCssPageSize`). The row is laid out on (or
   centred on) the A4 sheet.

Then on Windows Chromium converts each page to EMF fitted into the printer's printable area with `autorotate = true`
(`chrome/browser/printing/print_job.cc` `PdfRenderSettings`). A label printer's area is one sticker (e.g. 100 × 25 mm),
so the whole A4 page is shrunk about 8–10× (and rotated): the 0.3 mm bars and 8 px text become a few hundredths of a
millimetre — below one 203-dpi dot (0.125 mm) — and nothing is burnt. The printer still receives a page, so it feeds
the label: **blank stickers**. (Receipts are not affected: they go through the ESC/POS raster route, or the driver route
with an explicit 80 mm `pageSize`.)

Evidence:

- Electron / Chromium sources quoted above (fetched for the exact versions: Electron v33.4.11, Chromium 130.0.6723.191).
- `desktop/label-print.e2e.js` renders the real sticker HTML (fixture written by `buildThermalStickerPrintHtml`) with
  `pageSize: 'A4'` in Electron: the result is an **A4 page (landscape, 297 × 210 mm) with the 100 × 25 mm row in the
  middle** (pdftotext -bbox: the first product name at x ≈ 100 mm, y ≈ 93 mm). That is what the label driver was given.
- Electron issues #39179 / #45080 / #41741: silent printing on Windows thermal / label printers comes out tiny or as
  blank paper, worked around by an explicit `pageSize` in microns (and dpi).

Not the cause: fonts, `-webkit-print-color-adjust`, the inline SVG (it renders; see the PNGs the e2e can keep).

## 2. Fix

### Desktop app (`desktop/`) — needs the new client on every PC that prints stickers

- New print route `label` (`desktop/print-route.js`: `format: 'label'`). Receipt and A4 routes are unchanged.
- `desktop/label-print.js` (pure, unit-tested): validates `label: { widthMm, heightMm, dpi = 203, render = 'image' }`,
  derives `pageSize` in microns (`{ width: widthMm*1000, height: heightMm*1000 }`), the print window width at 96 dpi,
  the dot size at the printer dpi, and the `webContents.print` options: `silent`, `deviceName`, `pageSize` (custom),
  `margins: none`, `scaleFactor: 100`, `landscape: false`.
- `desktop/label-printer.js`:
  - `render: 'image'` (default): every `.sticker-row` is rendered off-screen at the printer dpi (window = row width in
    dots, zoom = dpi / 96), thresholded to pure black / white (no grey edges for the driver to dither, no driver font
    substitution — the same reason receipts are pictures), then printed as one page per row of exactly the row size.
    An all-white picture is refused with a Thai error instead of feeding blank stickers.
  - `render: 'vector'`: the sticker HTML itself, its `@page` forced to the job size, one exact page per row.
  - `PURIM_DRIVER_OUT=<file.pdf>` saves the job as a PDF (tests).
- `preload.js` exposes `printCapabilities: { labelPages: 1 }`. The log `purim-pos.log` gets a `[Label] {...}` line and
  the usual `[Print] ... OK/FAIL <reason>` line.

### Web app (`frontend/`) — reaches every PC with the server update

- `src/lib/label-print.ts`: `labelRowSizeMm`, `desktopSupportsLabelPrint` (capability flag, not the version number:
  versions come from the release tag), `buildLabelPrintRequest`, `interpretPrintResult`, `oldClientLabelHint`.
- `/barcode-labels`:
  - new desktop app → `printSilent({ format: 'label', label: { widthMm: rowWidth, heightMm, dpi: 203, render } })`;
  - **old desktop app → never a silent sticker job** (an old app treats an unknown format as a receipt, and `a4`
    prints blank): the Windows print dialog opens (`format: 'a4', showDialog: true`) with a Thai toast naming the paper
    size to choose and 100 % scale, and an amber note in the print panel says to update the app;
  - browser → unchanged (iframe + browser print dialog);
  - **พิมพ์ทดสอบ 1 ดวง** (first sticker only), **วิธีส่งงานให้เครื่องพิมพ์** (ภาพขาวดำ (แนะนำ) / ตัวอักษร + เส้น,
    remembered in `localStorage`), and a line with the page size sent (e.g. `100 × 25 มม.`);
  - the result of `printSilent` is checked: a failure shows a toast with the driver's `failureReason` (it used to
    report success always).
- "ดาวน์โหลด PDF" still produces exact-size pages and remains a workaround on old clients.

A web-only fix is not possible: an old client always sends the A4 media size and ignores the CSS page size, and the
driver's own label size decides how small the A4 page is drawn.

## 3. What the owner must do

1. Update the server (new release) **and install the new Purim POS client on every PC that prints stickers**. Until a
   PC is updated, its print button opens the Windows dialog: choose the sticker printer, paper size = the size shown
   (e.g. 100 × 25 มม. for 3 ดวง/แถว 32×25), scale 100 %.
2. In the label driver (Printing Preferences of the sticker printer) set the stock to the **row size** the page shows
   (width = all stickers across + gaps, height = one sticker), gap 2–3 mm, direct thermal, darkness medium-high.
3. Print **พิมพ์ทดสอบ 1 ดวง** first. If text looks rough choose "ตัวอักษร + เส้น"; if Thai turns into "????" keep
   "ภาพขาวดำ".

## 4. Tests

- `desktop`: `npm test` (`label-print.test.js`: microns / px / dots, options, Thai errors, routing, threshold, picture
  document; `print-route.test.js`: label route + receipts/A4 unchanged).
- `desktop`: `npm run test:label-pdf` (`label-print.e2e.js`, real Electron; on Linux `xvfb-run -a npx electron
  --no-sandbox label-print.e2e.js`): 3-across 32×25 (100 × 25 mm) and 50×30 mm fixtures → one PDF page per row of the
  exact size in both modes; row pictures exactly 799×200 / 400×240 dots at 203 dpi, pure black/white, ink in every
  sticker and none in the empty slot; old A4 route evidence. `PURIM_LABEL_KEEP=<dir>` keeps the PDFs / PNGs.
  Not in CI (needs a display); the fixtures live in `desktop/test-fixtures/labels-*.html` — regenerate them when
  `buildThermalStickerPrintHtml` changes a lot.
- `frontend`: vitest `src/lib/label-print.test.ts`; Playwright `e2e/58-barcode-label-print.spec.ts` (mocked
  `window.electronAPI`: new client format / size / test print / vector, failure toast, old-client dialog + hint,
  keyboard, no horizontal scroll and spacing at 1366×768, 1920×1080, 1093×614). `LABEL_SHOTS_DIR` makes it save the
  panel screenshots.

## 5. Not verified / limits

- No Windows label printer here: the real driver behaviour with a custom DEVMODE paper size (`dmPaperWidth/Length`)
  is from the Chromium source, not from a print-out. If a driver rotates a row that is wider than tall, set its
  orientation in Printing Preferences, or use the Windows dialog ("เลือกเครื่องพิมพ์อื่น...").
- 203 dpi is assumed (most Xprinter / Gprinter / TSC / ES-9920 heads); a 300-dpi head still prints correctly (the driver
  scales the 203-dpi picture), only slightly less sharp.
