// node --test desktop/label-print.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  normalizeLabelJob,
  labelPrintOptions,
  withLabelPageCss,
  thresholdBgra,
  darkPixelCount,
  labelImagesHtml,
  mmToDots,
  labelCaptureGeometry,
  captureScale,
  cropBgra,
  bitmapsEqual,
} = require('./label-print');
const { decidePrintRoute } = require('./print-route');

test('3-across 32x25 mm row: page size in microns, window width at 96 dpi, dots at 203 dpi', () => {
  const job = normalizeLabelJob({ widthMm: 100, heightMm: 25 });
  assert.deepStrictEqual(job.pageSizeMicrons, { width: 100000, height: 25000 });
  assert.strictEqual(job.windowWidthPx, 378); // 100 mm * 96 / 25.4
  assert.strictEqual(job.dpi, 203);
  assert.strictEqual(job.widthDots, 799);
  assert.strictEqual(job.heightDots, 200);
  assert.strictEqual(job.render, 'image');
  assert.ok(Math.abs(job.pdfPageSizeInches.width - 100 / 25.4) < 1e-9);
});

test('50x30 mm label, 300 dpi, vector', () => {
  const job = normalizeLabelJob({ widthMm: 50, heightMm: 30, dpi: 300, render: 'vector' });
  assert.deepStrictEqual(job.pageSizeMicrons, { width: 50000, height: 30000 });
  assert.strictEqual(job.windowWidthPx, 189);
  assert.strictEqual(job.widthDots, 591);
  assert.strictEqual(job.heightDots, 354);
  assert.strictEqual(job.render, 'vector');
  assert.strictEqual(mmToDots(25.4, 203), 203);
});

test('fractional sizes keep 2 decimals; bad dpi falls back to 203', () => {
  const job = normalizeLabelJob({ widthMm: '33.333', heightMm: 24.999, dpi: 9999 });
  assert.strictEqual(job.widthMm, 33.33);
  assert.strictEqual(job.heightMm, 25);
  assert.deepStrictEqual(job.pageSizeMicrons, { width: 33330, height: 25000 });
  assert.strictEqual(job.dpi, 203);
});

test('unusable sizes are refused with a Thai message (never a silent A4 job)', () => {
  assert.throws(() => normalizeLabelJob({ widthMm: 0, heightMm: 25 }), /ความกว้าง/);
  assert.throws(() => normalizeLabelJob({ widthMm: 100 }), /ความสูง/);
  assert.throws(() => normalizeLabelJob(null), /ความกว้าง/);
  assert.throws(() => normalizeLabelJob({ widthMm: 400, heightMm: 25 }), /ความกว้าง/);
});

test('print options: explicit custom pageSize in microns, no margins, no scaling, silent with a printer', () => {
  const job = normalizeLabelJob({ widthMm: 100, heightMm: 25 });
  const opts = labelPrintOptions(job, { printerName: 'Xprinter XP-365B' });
  assert.deepStrictEqual(opts.pageSize, { width: 100000, height: 25000 });
  assert.deepStrictEqual(opts.margins, { marginType: 'none' });
  assert.strictEqual(opts.silent, true);
  assert.strictEqual(opts.scaleFactor, 100);
  assert.strictEqual(opts.landscape, false);
  assert.strictEqual(opts.deviceName, 'Xprinter XP-365B');
  // Electron requires >= 352 microns per side for a custom page size
  assert.ok(opts.pageSize.width >= 352 && opts.pageSize.height >= 352);
  const dialog = labelPrintOptions(job, { showDialog: true });
  assert.strictEqual(dialog.silent, false);
  assert.strictEqual(dialog.deviceName, undefined);
});

test('label jobs take the label route; receipts and A4 keep their routes', () => {
  const html = fs.readFileSync(path.join(__dirname, 'test-fixtures', 'labels-32x25x3.html'), 'utf8');
  assert.deepStrictEqual(decidePrintRoute({ format: 'label', html }), { paper: 'label', route: 'label' });
  assert.deepStrictEqual(decidePrintRoute({ format: 'LABEL', html: '' }), { paper: 'label', route: 'label' });
  // what old web apps sent for stickers stays on the A4 route (unchanged behaviour)
  assert.deepStrictEqual(decidePrintRoute({ format: 'a4', html }), { paper: 'a4', route: 'a4' });
  assert.deepStrictEqual(decidePrintRoute({ format: '80mm', html: '' }), { paper: '80mm', route: 'raster' });
  assert.deepStrictEqual(decidePrintRoute({ format: 'label', html: '', config: { receiptPrintMode: 'driver' } }), { paper: 'label', route: 'label' });
});

test('page CSS of the sticker document is forced to the job size', () => {
  const job = normalizeLabelJob({ widthMm: 50, heightMm: 30 });
  const out = withLabelPageCss('<html><head><style>@page { size: A4 }</style></head><body></body></html>', job);
  assert.match(out, /<style data-purim-label-page>@page \{ size: 50mm 30mm; margin: 0 !important; \}/);
  // added last in <head>, so it wins over the document's own rule
  assert.ok(out.indexOf('data-purim-label-page') > out.indexOf('size: A4'));
});

test('threshold makes pure black/white and blank pictures are detected', () => {
  // BGRA: black, mid grey, light grey, transparent
  const src = Buffer.from([0, 0, 0, 255, 120, 120, 120, 255, 200, 200, 200, 255, 0, 0, 0, 0]);
  const bw = thresholdBgra(src);
  assert.deepStrictEqual([...bw], [0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255]);
  assert.strictEqual(darkPixelCount(bw), 2);
  assert.strictEqual(darkPixelCount(Buffer.alloc(16, 255)), 0);
});

test('picture document: one exact-size page per row, the picture drawn dot for dot (no CSS px snapping)', () => {
  const job = normalizeLabelJob({ widthMm: 100, heightMm: 25 });
  const html = labelImagesHtml([Buffer.from([1]), Buffer.from([2]), Buffer.from([3])], job);
  assert.match(html, /@page \{ size: 100mm 25mm; margin: 0; \}/);
  // every page: an svg of exactly the page size whose viewBox is the picture's dot grid
  const pages = html.match(/<div class="row"><svg [^>]*>/g) || [];
  assert.strictEqual(pages.length, 3);
  for (const svg of pages) {
    assert.match(svg, /width="100mm" height="25mm" viewBox="0 0 799 200" preserveAspectRatio="none"/);
  }
  assert.strictEqual((html.match(/<image href="data:image\/png;base64,[^"]+" x="0" y="0" width="799" height="200"/g) || []).length, 3);
  assert.match(html, /image-rendering: pixelated/);
  assert.doesNotMatch(html, /<img /);
});

test('capture geometry: 1 CSS px = dpi/96 dots at any Windows display scaling', () => {
  const job = normalizeLabelJob({ widthMm: 100, heightMm: 25 });
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    const g = labelCaptureGeometry(job, scale);
    // page zoom x display scale = printer dots per CSS px
    assert.ok(Math.abs(g.zoom * g.scale - 203 / 96) < 1e-12, `zoom at ${scale}`);
    // the captured area (DIP x scale) always covers the row's dots, so it is cropped, never resized
    assert.ok(Math.floor(g.widthDip * scale) >= job.widthDots && Math.floor(g.heightDip * scale) >= job.heightDots, `size at ${scale}`);
  }
  assert.strictEqual(labelCaptureGeometry(job, 0).scale, 1);
  assert.strictEqual(labelCaptureGeometry(job, NaN).scale, 1);
  assert.strictEqual(captureScale(800, 1000), 1.25);
  assert.strictEqual(captureScale(641, 961), 1.499);
  assert.strictEqual(captureScale(0, 10), 1);
});

test('crop keeps pixels as they are (no scaling) and refuses a too-small capture', () => {
  // 3x2 source, pixel value = index
  const src = Buffer.alloc(3 * 2 * 4);
  for (let i = 0; i < 6; i++) src.fill(i * 10, i * 4, i * 4 + 4);
  const out = cropBgra(src, 3, 2, 2, 1);
  assert.deepStrictEqual([...out], [0, 0, 0, 0, 10, 10, 10, 10]);
  const same = cropBgra(src, 3, 2, 3, 2);
  assert.ok(bitmapsEqual(same, src));
  assert.throws(() => cropBgra(src, 3, 2, 4, 2), /เล็กเกินไป/);
  assert.ok(!bitmapsEqual(src, out));
  assert.ok(!bitmapsEqual(null, out));
});

test('test print and batch fixtures (written by the web app) carry the very same sticker markup', () => {
  const read = (n) => fs.readFileSync(path.join(__dirname, 'test-fixtures', n), 'utf8');
  const stickers = (html) => html.match(/<div class="sticker">[\s\S]*?<\/div><\/div>(?=<div class="sticker|<\/div>)/g) || [];
  for (const size of ['32x25x3', '50x30x1']) {
    const one = read(`labels-${size}-test.html`);
    const batch = read(`labels-${size}-batch.html`);
    const head = (html) => html.slice(0, html.indexOf('<body>')).replace(/<title>[^<]*<\/title>/, '');
    assert.strictEqual(head(one), head(batch), `${size}: same page CSS`);
    const s1 = stickers(one);
    const sb = stickers(batch);
    assert.strictEqual(s1.length, 1, `${size}: the test print has one sticker`);
    assert.strictEqual(sb.length, 30, `${size}: 3 products x 10 copies`);
    assert.strictEqual(sb.slice(0, 10).filter((s) => s === s1[0]).length, 10, `${size}: first product's 10 copies = test sticker`);
  }
});
