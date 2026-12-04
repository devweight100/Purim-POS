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

---

# Round 2 (2026-12-04): "many stickers not as sharp as the 1-sticker test" + number fields

## 6. Bug 1 — batch prints less sharp than "พิมพ์ทดสอบ 1 ดวง"

Owner: "ทำไมพอสั่งปริ้นหลายดวงแล้วไม่ชัด เหมือนตอนกดปริ้นทดสอบ 1 ดวง" (Xprinter XP-365B, new client).

### What the code does for both jobs

The test print and the batch go through exactly the same path: same `buildThermalStickerPrintHtml`, same config, same
`printSilent({ format: 'label', label: { widthMm: rowWidth, heightMm, dpi: 203, render } })`, same desktop
`printLabelJob`. The only difference is the number of rows (and, on a 3-across roll, the test row has 1 sticker + 2
empty slots instead of 3 stickers).

### Reproduction (real Electron 33.4.11 under xvfb)

Fixtures written by the web app's real builder (`desktop/test-fixtures/make-label-fixtures.js`): the test job (first
sticker only) and a batch of 3 products × 10 copies, for 32×25 mm 3-across (100 × 25 mm rows, 10 rows) and 50×30 mm
1-across (30 rows). Each job rendered with `renderLabelRows` and printed to PDF with `printLabelJob`
(`PURIM_DRIVER_OUT`), then compared pixel by pixel (row PNGs, and the PDF pages rasterised at 203 dpi with `pdftoppm`):

| check | old code | new code |
|---|---|---|
| batch row holding the test product vs the test render, 100 % display scaling | 0 px differ (both presets) | 0 px |
| same, Windows-like 125 % / 150 % / 175 % / 200 % (`--force-device-scale-factor`) | 0 px, except 5 px at the right edge of sticker 1 on row 1 at 150 %/200 % (the resize filter reaches the neighbour sticker) | 0 px |
| raw capture size at 125 % | 999 × 250 px for a 799 × 200-dot row → `image.resize(..., 'best')` | 800 × 251 px captured on the dot grid, cropped to 799 × 200 |
| 125 % render vs the 1:1 render (32×25) | 2190 of 8530 ink pixels differ (grey edges thresholded: bars gain/lose a dot, thin Thai strokes break) | 664 |
| bar band straightness at 150 % (distinct row patterns inside the bars; 1 = perfectly straight) | 3 (32×25) / 3 (50×30) | 1 / 1 |
| picture on the PDF page (`<img>` 100 × 25 mm) | drawn 100 × 24.87 mm: Blink snaps the img to whole CSS px (94.49 → 94 px), the 200 dot rows are squeezed into ~199 and resampled; 50 × 30 mm: 49.97 × 29.9 mm | `<svg><image>` drawn exactly 100 × 25 / 50 × 30 mm on every page |
| capture taken right after a row change vs 400 ms later | identical here (fast PC) | a row is kept only when two consecutive captures are identical |

So **in this reproduction the batch rows were already the same pixels as the test print**; the per-row path has no
batch-only defect that shows up on Linux. What was found and fixed are defects that hit every sticker (125 % display
scaling smoothing, the vertical squeeze on the page) and the two batch-only risks that cannot be reproduced without the
owner's Windows PC: the capture scale changing after the first capture (Electron's off-screen windows on Windows take
the display scale factor, and the old code silently resized any capture whose size differed) and rows 2..n being
captured from a frame that was not fully repainted (the old code waited two animation frames and took whatever frame
came back; row 1 = the whole test print is captured after the font/image wait, so it was always the "settled" one).

Physical cause that does differ between the two jobs (and that no software change removes): the test print burns one
sticker (on a 3-across roll only a third of the head) once; a batch burns full rows back to back, so the print head
heats up and the printer's supply sags under full rows of bars. On budget direct-thermal printers at high darkness this
makes later stickers bolder / blurrier (bars bleed into the spaces, small Thai text fills in). See section 8.

### Fix (desktop: `label-printer.js`, `label-print.js`)

- Every row is rendered like a one-row job: the rows are taken out of the page and the page holds only the row being
  rendered (`document.body.replaceChildren(row)`), i.e. the same document shape as the test print.
- Dot-exact capture at any display scaling: the capture scale is measured (`captureScale`), the page zoom is
  `dpi / 96 / scale` and the window is sized in DIP (`labelCaptureGeometry`), so the capture already has the printer's
  dot grid and is **cropped, never resized** (`cropBgra`). If a later capture comes back at another scale the geometry
  is re-applied and the row captured again; no capture is ever rescaled.
- Stable frame: a row is kept only when two consecutive captures are identical (`bitmapsEqual`, up to 8 tries, else a
  Thai error instead of printing a half-painted row).
- Pages: each row picture is drawn by an `<svg>` of exactly the page size in mm whose viewBox is the picture's dot grid
  (`labelImagesHtml`), so it is placed dot for dot (no CSS px snapping, `image-rendering: pixelated`).
- Speed: about 70 ms per row (30 rows 50×30: 2.2 s; 10 rows 100×25: 0.9 s), similar to before.

**This is a `desktop/` change: the new Purim POS client must be installed on the PCs that print stickers.** The web
part of this round (number fields) reaches them with the server update.

### Tests

- `desktop npm test`: capture geometry at 100–200 % (zoom × scale = 203/96, capture always covers the dots), crop
  without scaling, SVG page document (exact mm size, viewBox = dots, no `<img>`), and the test/batch fixtures carry the
  very same sticker markup.
- `desktop/label-print.e2e.js` (`npm run test:label-pdf`; Linux: `xvfb-run -a npx electron --no-sandbox
  label-print.e2e.js`): besides the earlier checks, for both presets every batch row holding the test product is
  pixel-identical to the test render, every row is exactly 799×200 / 400×240 dots, and every PDF page draws its
  picture at exactly the label size; then the same in a child Electron at 125 % display scaling. Regenerate the
  fixtures with `test-fixtures/make-label-fixtures.js` when the sticker builder changes.

## 7. Bug 2 — number fields fight the user

Owner: "จะลบเลข 2 เดิมออกแล้วกรอกเป็น 5 ไม่ได้ ... ให้รอแก้ไขเลขเสร็จก่อนค่อยอัพเดท preview ก็ได้".

Root cause: every number field was a controlled `<input type="number">` whose `onChange` coerced and clamped on each
keystroke, e.g. width `Math.max(20, Math.min(110, Number(v) || 50))`: clearing "32" immediately became 50, typing 4
gave "504" → 110 (before screenshot); gap `Number('') || 0` put 0 back; copies `parseInt('') || 1` put 1 back.

Fix (web only): `DraftNumberInput` (`frontend/src/components/ui/draft-number-input.tsx`) + pure rules
(`frontend/src/lib/draft-number.ts`). The field keeps the raw text while editing ("", "2.", "4" on the way to "45");
it commits on blur, on Enter (and moves focus to the next field) or after a 500 ms typing pause **only when the text
already is a valid in-range value** (a pause never clamps what is still being typed); the clamp/round happens at
commit and the clamped value is then shown; an empty or unfinished field keeps the last value; Esc puts the last value
back; ↑/↓ step; text is selected on focus. Used for all 12 number fields on `/barcode-labels` (width, height, gap,
padding, header / name / retail / wholesale font sizes, bar height, bar width, barcode text size, queue copies).
Preview and the saved layout (`localStorage`) update only on commit. Other pages were not changed.

Tests: vitest `src/lib/draft-number.test.ts` (clear "2" → "5", width 32 → 45 with min 20, decimals "1.", clamp at
commit, empty keeps value, integer copies, arrows); Playwright `e2e/59-barcode-label-number-inputs.spec.ts` (gap 2 → 5
and width 32 → 45 with Enter → next field, preview/localStorage unchanged until commit, pause commit, clamp on blur,
Esc revert, decimals, copies retype, no `type=number` left, no horizontal overflow). `LABEL_SHOTS_DIR` saves the
editing / preview screenshots.

## 8. Printer settings for the owner (XP-365B and similar)

- Darkness / Density: medium (about 8–10 of 15 in the Xprinter driver); lower it if later stickers in a long run get
  bolder than the first one.
- Speed: 2–3 ips (50–76 mm/s) instead of the maximum; slower printing keeps the head cooler and the bars sharper.
- Stock: the row size the page shows (e.g. 100 × 25 mm for 3 × 32×25), gap 2–3 mm, direct thermal.
- Keep "ภาพขาวดำ (แนะนำ)". Clean the head with alcohol if one area of every sticker is lighter.
