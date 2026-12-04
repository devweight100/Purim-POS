/**
 * Barcode sticker (label) printing — pure helpers, unit-tested in label-print.test.js.
 *
 * Why a separate route: Electron's webContents.print() with no `pageSize` sends the job to the
 * driver as an A4 page (lib/browser/api/web-contents.ts: `options.pageSize ?? 'A4'`), and with
 * `margins: { marginType: 'none' }` Chromium ignores the CSS `@page { size }` of the document
 * (print_render_frame_helper.cc: ignore_page_size = ignore_css_margins && kCenterShrinkToFitPaper).
 * The label driver then gets an A4 page with the sticker in its top-left corner and Chromium's
 * PDF->EMF step shrinks (and auto-rotates) that whole A4 page into the label: bars of a few
 * hundredths of a millimetre, below one 203-dpi dot, so the printer feeds blank stickers.
 *
 * Here every sticker row is one page of exactly (row width x label height), passed to the
 * driver as a custom paper size in microns, laid out in a window exactly as wide as the row.
 * By default the row is first rendered to a pure black/white picture at the printer's dpi, so
 * the driver never has to substitute fonts (thermal drivers swap Thai TrueType text for their
 * own fonts) or dither grey anti-aliased edges.
 */

const CSS_PX_PER_INCH = 96;
const MM_PER_INCH = 25.4;

const LIMITS = {
  minMm: 5,
  maxWidthMm: 300,
  maxHeightMm: 500,
  minDpi: 100,
  maxDpi: 600,
  defaultDpi: 203,
  maxRows: 2000,
};

const mmToCssPx = (mm) => (mm * CSS_PX_PER_INCH) / MM_PER_INCH;
const mmToDots = (mm, dpi) => Math.max(1, Math.round((mm * dpi) / MM_PER_INCH));

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Validate the `label` part of a print job and derive every size the route needs.
 * Throws a Thai message the web app can show when the size is unusable.
 */
function normalizeLabelJob(label) {
  const src = label && typeof label === 'object' ? label : {};
  const widthMm = Math.round(num(src.widthMm) * 100) / 100;
  const heightMm = Math.round(num(src.heightMm) * 100) / 100;
  if (!(widthMm >= LIMITS.minMm && widthMm <= LIMITS.maxWidthMm)) {
    throw new Error(`ความกว้างแถวสติ๊กเกอร์ไม่ถูกต้อง (${src.widthMm} มม.)`);
  }
  if (!(heightMm >= LIMITS.minMm && heightMm <= LIMITS.maxHeightMm)) {
    throw new Error(`ความสูงสติ๊กเกอร์ไม่ถูกต้อง (${src.heightMm} มม.)`);
  }
  let dpi = Math.round(num(src.dpi));
  if (!(dpi >= LIMITS.minDpi && dpi <= LIMITS.maxDpi)) dpi = LIMITS.defaultDpi;
  const render = src.render === 'vector' ? 'vector' : 'image';
  return {
    widthMm,
    heightMm,
    dpi,
    render,
    // webContents.print() pageSize is in microns (printToPDF uses inches)
    pageSizeMicrons: { width: Math.round(widthMm * 1000), height: Math.round(heightMm * 1000) },
    pdfPageSizeInches: { width: widthMm / MM_PER_INCH, height: heightMm / MM_PER_INCH },
    // the print window is exactly as wide as the row, so nothing is reflowed or scaled
    windowWidthPx: Math.round(mmToCssPx(widthMm)),
    windowHeightPx: Math.max(40, Math.round(mmToCssPx(heightMm))),
    rowWidthCssPx: mmToCssPx(widthMm),
    rowHeightCssPx: mmToCssPx(heightMm),
    widthDots: mmToDots(widthMm, dpi),
    heightDots: mmToDots(heightMm, dpi),
  };
}

/** Options for webContents.print(): one custom-size page per row, no margins, no scaling. */
function labelPrintOptions(job, { printerName = '', showDialog = false } = {}) {
  const opts = {
    silent: !showDialog,
    printBackground: true,
    landscape: false,
    margins: { marginType: 'none' },
    pageSize: { ...job.pageSizeMicrons },
    scaleFactor: 100,
  };
  if (printerName) opts.deviceName = printerName;
  return opts;
}

/**
 * Rewrite the sticker document's own @page rule so it always matches the job's size, and
 * mark it as a label job (also keeps old CSS that still says `size: A4` from winning).
 */
function withLabelPageCss(html, job) {
  const rule = `<style data-purim-label-page>@page { size: ${job.widthMm}mm ${job.heightMm}mm; margin: 0 !important; }
html, body { margin: 0 !important; padding: 0 !important; background: #fff; }</style>`;
  const doc = String(html || '');
  if (/<\/head>/i.test(doc)) return doc.replace(/<\/head>/i, `${rule}</head>`);
  return rule + doc;
}

/**
 * BGRA bitmap -> pure black/white BGRA bitmap (in place copy). Thermal heads print dots, not
 * grey: anti-aliased bar edges and light text would otherwise be dithered by the driver.
 */
function thresholdBgra(bitmap, threshold = 160) {
  const out = Buffer.from(bitmap);
  for (let i = 0; i + 3 < out.length; i += 4) {
    const a = out[i + 3] / 255;
    const lum = (0.114 * out[i] + 0.587 * out[i + 1] + 0.299 * out[i + 2]) * a + 255 * (1 - a);
    const v = lum < threshold ? 0 : 255;
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }
  return out;
}

/** Count of dark pixels in a BGRA bitmap (used to refuse printing a blank picture). */
function darkPixelCount(bitmap, threshold = 160) {
  let n = 0;
  for (let i = 0; i + 3 < bitmap.length; i += 4) {
    const lum = 0.114 * bitmap[i] + 0.587 * bitmap[i + 1] + 0.299 * bitmap[i + 2];
    if (bitmap[i + 3] > 0 && lum < threshold) n++;
  }
  return n;
}

/**
 * Where to render a row so the captured picture is exactly 1 CSS px = dpi/96 printer dots.
 * `scale` is the device scale factor the off-screen capture really uses (Windows display
 * scaling: 1.25 at 125 %, 1.5 at 150 % ...). The page zoom is divided by it and the window is
 * sized in DIP, so the capture already has the printer's dot grid: the picture is cropped, never
 * resized (a resize smooths every edge into grey, and the threshold then eats or adds dots).
 */
function labelCaptureGeometry(job, scale = 1) {
  const s = Number(scale) > 0 && Number.isFinite(Number(scale)) ? Number(scale) : 1;
  return {
    scale: s,
    zoom: job.dpi / CSS_PX_PER_INCH / s,
    // +1 DIP so rounding in the capture never leaves the picture a dot short
    widthDip: Math.ceil(job.widthDots / s) + 1,
    heightDip: Math.ceil(job.heightDots / s) + 1,
  };
}

/** Device scale factor of a capture: captured pixels / requested DIP (rounded to 1/1000). */
function captureScale(requestedDip, capturedPx) {
  const r = Number(capturedPx) / Number(requestedDip);
  return Number.isFinite(r) && r > 0 ? Math.round(r * 1000) / 1000 : 1;
}

/** Top-left width x height crop of a BGRA bitmap (no scaling). */
function cropBgra(bitmap, srcWidth, srcHeight, width, height) {
  if (srcWidth < width || srcHeight < height) {
    throw new Error(`ภาพแถวสติ๊กเกอร์เล็กเกินไป (${srcWidth}x${srcHeight} < ${width}x${height} จุด)`);
  }
  if (bitmap.length < srcWidth * srcHeight * 4) throw new Error('ภาพแถวสติ๊กเกอร์ไม่ครบ');
  if (srcWidth === width && srcHeight === height) return Buffer.from(bitmap);
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    Buffer.from(bitmap.buffer, bitmap.byteOffset + y * srcWidth * 4, width * 4).copy(out, y * width * 4);
  }
  return out;
}

/** Same pixels? (used to wait for a fully painted, stable frame before keeping a row) */
function bitmapsEqual(a, b) {
  return Boolean(a && b) && a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
}

/**
 * One page per row picture, each page exactly the label row size. The picture is drawn by an
 * <svg> sized in mm with the picture as its whole viewBox: an <img> sized in mm is snapped to
 * whole CSS px by the layout (25 mm = 94.49 px became 94 px, so the 200 dot rows were squeezed
 * into ~199 and resampled), an SVG image is placed at the exact page size, dot for dot.
 */
function labelImagesHtml(pngBuffers, job) {
  const pages = pngBuffers
    .map(
      (png) =>
        `<div class="row"><svg xmlns="http://www.w3.org/2000/svg" width="${job.widthMm}mm" height="${job.heightMm}mm" viewBox="0 0 ${job.widthDots} ${job.heightDots}" preserveAspectRatio="none"><image href="data:image/png;base64,${Buffer.from(png).toString('base64')}" x="0" y="0" width="${job.widthDots}" height="${job.heightDots}" preserveAspectRatio="none"/></svg></div>`,
    )
    .join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Purim label ${job.widthMm}x${job.heightMm}mm</title><style>
@page { size: ${job.widthMm}mm ${job.heightMm}mm; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; }
.row { width: ${job.widthMm}mm; height: ${job.heightMm}mm; overflow: hidden; break-after: page; page-break-after: always; }
.row:last-child { break-after: auto; page-break-after: auto; }
svg { display: block; width: ${job.widthMm}mm; height: ${job.heightMm}mm; }
image { image-rendering: pixelated; image-rendering: crisp-edges; }
</style></head><body>${pages}</body></html>`;
}

module.exports = {
  LIMITS,
  mmToCssPx,
  mmToDots,
  normalizeLabelJob,
  labelPrintOptions,
  withLabelPageCss,
  thresholdBgra,
  darkPixelCount,
  labelImagesHtml,
  labelCaptureGeometry,
  captureScale,
  cropBgra,
  bitmapsEqual,
};
