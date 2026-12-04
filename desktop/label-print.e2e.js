/**
 * Label route end-to-end check in a real Electron (npm run test:label-pdf; on Linux run it
 * under xvfb-run with --no-sandbox when root).
 *
 * For a 3-across 32x25 mm row and a 50x30 mm label (fixtures written by the web app's
 * buildThermalStickerPrintHtml) it checks that:
 *  - every sticker row becomes ONE page of exactly the row size (PDF MediaBox), in both
 *    render modes, through the same printLabelJob() code the print-silent handler uses
 *    (PURIM_DRIVER_OUT saves the job as a PDF instead of sending it to a printer);
 *  - the row pictures sent in 'image' mode are pure black/white, have the printer's dot size,
 *    and every sticker column has ink (bars + text), so no blank sticker is ever sent;
 *  - (evidence for the old bug) the old A4 route's page is A4, not the label size.
 *  - "พิมพ์ทดสอบ 1 ดวง" vs a batch (3 products x 10 copies, fixtures labels-*-test/-batch.html):
 *    every batch row holding the test product is pixel-identical to the test render (same sticker
 *    -> same dots), on the 3-across 32x25 and the 1-across 50x30 label, and the picture is placed
 *    on its PDF page dot for dot (no squeeze / resample);
 *  - the same again in a child Electron with Windows-like 125 % display scaling
 *    (--force-device-scale-factor=1.25): rows are still exactly the dot size, never resized.
 * PURIM_LABEL_KEEP=<dir> keeps the PDFs / PNGs for a look.
 */
const { app } = require('electron');
const { spawnSync } = require('child_process');
const zlib = require('zlib');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { printLabelJob, renderLabelRows } = require('./label-printer');
const { normalizeLabelJob } = require('./label-print');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'test-fixtures', name), 'utf8');
const PT_PER_MM = 72 / 25.4;
const failures = [];
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};

/** [width, height] in mm of every page of a Chromium PDF. */
function pdfPagesMm(buf) {
  const text = buf.toString('latin1');
  const boxes = [...text.matchAll(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/g)];
  return boxes.map((m) => [(Number(m[3]) - Number(m[1])) / PT_PER_MM, (Number(m[4]) - Number(m[2])) / PT_PER_MM]);
}

async function printToFile(html, label, file) {
  process.env.PURIM_DRIVER_OUT = file;
  try {
    return await printLabelJob(html, label, { printerName: 'TEST-LABEL', baseURL: 'http://localhost:3000/' });
  } finally {
    delete process.env.PURIM_DRIVER_OUT;
  }
}

/** Ink per column of a black/white BGRA row picture. */
function inkPerColumn(bitmap, width, height, cols, colWidthDots, gapDots) {
  const ink = new Array(cols).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (bitmap[i] !== 0) continue;
      const c = Math.min(cols - 1, Math.floor(x / (colWidthDots + gapDots)));
      ink[c]++;
    }
  }
  return ink;
}


/** [a, b, c, d, e, f] matrices of the images drawn on each page of a Chromium PDF. */
function pdfImageMatrices(buf) {
  const text = buf.toString('latin1');
  const out = [];
  for (const m of text.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let s;
    try {
      s = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    const draw = /([-\d.]+) 0 0 ([-\d.]+) ([-\d.]+) ([-\d.]+) cm(?:(?!cm)[\s\S])*?\/X\d+ Do/.exec(s);
    const page = /^([-\d.]+) 0 0 ([-\d.]+) /.exec(s);
    if (draw && page) out.push({ w: Math.abs(Number(draw[1]) * Number(page[1])), h: Math.abs(Number(draw[2]) * Number(page[2])) });
  }
  return out; // in PDF points
}

/** Rows of a batch render that hold the same sticker in column 1 as the test render. */
function compareTestAndBatch(testPng, batchPngs, colDots, rowsWithTestProduct) {
  const { nativeImage } = require('electron');
  const t = nativeImage.createFromBuffer(testPng);
  const tb = t.toBitmap();
  const { width, height } = t.getSize();
  return rowsWithTestProduct.map((r) => {
    const b = nativeImage.createFromBuffer(batchPngs[r]);
    const bb = b.toBitmap();
    const size = b.getSize();
    let diff = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < colDots; x++) {
        const i = (y * width + x) * 4;
        if (tb[i] !== bb[i]) diff++;
      }
    }
    return { row: r + 1, diff, same: size.width === width && size.height === height };
  });
}

async function testVersusBatch(outDir, keep) {
  const scale = app.commandLine.getSwitchValue('force-device-scale-factor') || '1';
  const cases = [
    // 3-across: rows 1-3 hold the first product 3x, row 4 starts with it too (10 copies)
    { name: '32x25x3', label: { widthMm: 100, heightMm: 25 }, colMm: 32, rows: 10, testRows: [0, 1, 2, 3] },
    { name: '50x30x1', label: { widthMm: 50, heightMm: 30 }, colMm: 50, rows: 30, testRows: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] },
  ];
  for (const c of cases) {
    const testHtml = fixture(`labels-${c.name}-test.html`);
    const batchHtml = fixture(`labels-${c.name}-batch.html`);
    const job = normalizeLabelJob(c.label);
    const testPngs = await renderLabelRows(testHtml, job, {});
    const batchPngs = await renderLabelRows(batchHtml, job, {});
    check(testPngs.length === 1 && batchPngs.length === c.rows, `[scale ${scale}] ${c.name}: test 1 row, batch ${batchPngs.length} rows`);
    const { nativeImage } = require('electron');
    const sizes = new Set(batchPngs.concat(testPngs).map((p) => JSON.stringify(nativeImage.createFromBuffer(p).getSize())));
    check(sizes.size === 1 && sizes.has(JSON.stringify({ width: job.widthDots, height: job.heightDots })),
      `[scale ${scale}] ${c.name}: every row exactly ${job.widthDots}x${job.heightDots} dots (${[...sizes].join(' ')})`);
    const colDots = Math.round((c.colMm * job.dpi) / 25.4);
    for (const r of compareTestAndBatch(testPngs[0], batchPngs, colDots, c.testRows)) {
      check(r.same && r.diff === 0, `[scale ${scale}] ${c.name}: batch row ${r.row} sticker 1 = test print (${r.diff} px differ)`);
    }
    if (keep) {
      fs.writeFileSync(path.join(outDir, `cmp-${c.name}-scale${scale}-test.png`), testPngs[0]);
      batchPngs.forEach((p, i) => fs.writeFileSync(path.join(outDir, `cmp-${c.name}-scale${scale}-batch-row${i + 1}.png`), p));
    }
    // the whole jobs as PDFs: same page size, picture drawn exactly page-sized on every page
    for (const [kind, html, pages] of [['test', testHtml, 1], ['batch', batchHtml, c.rows]]) {
      const pdfFile = path.join(outDir, `cmp-${c.name}-scale${scale}-${kind}.pdf`);
      const res = await printToFile(html, c.label, pdfFile);
      const pdf = fs.existsSync(pdfFile) ? fs.readFileSync(pdfFile) : Buffer.alloc(0);
      const mats = pdfImageMatrices(pdf);
      check(res.success && pdfPagesMm(pdf).length === pages && mats.length === pages, `[scale ${scale}] ${c.name} ${kind}: ${mats.length} pages with one picture each`);
      const wPt = c.label.widthMm * PT_PER_MM;
      const hPt = c.label.heightMm * PT_PER_MM;
      const off = mats.filter((m) => Math.abs(m.w - wPt) > 0.1 || Math.abs(m.h - hPt) > 0.1);
      check(off.length === 0, `[scale ${scale}] ${c.name} ${kind}: picture drawn at ${c.label.widthMm} x ${c.label.heightMm} mm on every page${off.length ? ` (got ${(off[0].w / PT_PER_MM).toFixed(2)} x ${(off[0].h / PT_PER_MM).toFixed(2)} mm)` : ''}`);
    }
  }
}

async function run() {
  const keep = process.env.PURIM_LABEL_KEEP;
  const outDir = keep || fs.mkdtempSync(path.join(os.tmpdir(), 'purim-label-e2e-'));
  fs.mkdirSync(outDir, { recursive: true });
  const cases = [
    { file: 'labels-32x25x3.html', label: { widthMm: 100, heightMm: 25 }, rows: 2, cols: 3, colMm: 32, gapMm: 2 },
    { file: 'labels-50x30x1.html', label: { widthMm: 50, heightMm: 30 }, rows: 2, cols: 1, colMm: 50, gapMm: 0 },
  ];
  for (const c of cases) {
    const html = fixture(c.file);
    for (const render of ['image', 'vector']) {
      const pdfFile = path.join(outDir, `${c.file.replace('.html', '')}-${render}.pdf`);
      const res = await printToFile(html, { ...c.label, render }, pdfFile);
      check(res.success === true, `${c.file} ${render}: job succeeded (${res.failureReason || res.mode})`);
      const pages = fs.existsSync(pdfFile) ? pdfPagesMm(fs.readFileSync(pdfFile)) : [];
      check(pages.length === c.rows, `${c.file} ${render}: ${pages.length} pages, expected ${c.rows} (one per row)`);
      for (const [w, h] of pages) {
        check(Math.abs(w - c.label.widthMm) < 0.6 && Math.abs(h - c.label.heightMm) < 0.6,
          `${c.file} ${render}: page ${w.toFixed(1)} x ${h.toFixed(1)} mm, expected ${c.label.widthMm} x ${c.label.heightMm}`);
      }
    }

    // the pictures 'image' mode sends: dot size, pure black/white, ink in every sticker
    const job = normalizeLabelJob(c.label);
    const pngs = await renderLabelRows(html, job, { baseURL: 'http://localhost:3000/' });
    check(pngs.length === c.rows, `${c.file}: ${pngs.length} row pictures`);
    const { nativeImage } = require('electron');
    const colDots = Math.round((c.colMm * job.dpi) / 25.4);
    const gapDots = Math.round((c.gapMm * job.dpi) / 25.4);
    pngs.forEach((png, r) => {
      if (keep) fs.writeFileSync(path.join(outDir, `${c.file.replace('.html', '')}-row${r + 1}.png`), png);
      const img = nativeImage.createFromBuffer(png);
      const { width, height } = img.getSize();
      check(width === job.widthDots && height === job.heightDots, `${c.file} row ${r + 1}: ${width}x${height} dots, expected ${job.widthDots}x${job.heightDots}`);
      const bmp = img.toBitmap();
      let grey = 0;
      for (let i = 0; i < bmp.length; i += 4) if (bmp[i] !== 0 && bmp[i] !== 255) grey++;
      check(grey === 0, `${c.file} row ${r + 1}: pure black/white (${grey} grey pixels)`);
      const ink = inkPerColumn(bmp, width, height, c.cols, colDots, gapDots);
      // the last row of the 3-across fixture (5 stickers) has 2 stickers and one empty slot
      const expectFilled = r === c.rows - 1 && c.cols === 3 ? 2 : c.cols;
      ink.forEach((n, k) => {
        const area = colDots * height;
        if (k < expectFilled) check(n > area * 0.04, `${c.file} row ${r + 1} sticker ${k + 1}: ${(100 * n / area).toFixed(1)}% ink`);
        else check(n === 0, `${c.file} row ${r + 1} empty slot ${k + 1}: no ink`);
      });
    });
  }

  // Evidence of the old behaviour: webContents.print() without pageSize uses 'A4' as media size
  // (Electron lib/browser/api/web-contents.ts), so the label driver got an A4 page.
  const { BrowserWindow } = require('electron');
  const win = new BrowserWindow({ show: false, width: 794, height: 900 });
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fixture('labels-32x25x3.html'))}`);
  const oldPdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0, bottom: 0, left: 0, right: 0 } });
  win.close();
  fs.writeFileSync(path.join(outDir, 'old-a4-route.pdf'), oldPdf);
  const oldPages = pdfPagesMm(oldPdf);
  const a4 = oldPages[0] ? oldPages[0].map((v) => Math.round(v)).sort((a, b) => a - b) : [];
  // Chromium even turns the A4 sheet landscape (the row is wider than tall) and centres the row on it
  check(a4[0] === 210 && a4[1] === 297,
    `old route evidence: A4 media gives ${oldPages.length} page(s) of ${oldPages[0] && oldPages[0].map((v) => v.toFixed(0)).join(' x ')} mm`);

  await testVersusBatch(outDir, keep);

  console.log(`\nPDFs in ${outDir}`);
  if (!keep) fs.rmSync(outDir, { recursive: true, force: true });
}

app.whenReady().then(async () => {
  try {
    if (process.env.PURIM_LABEL_E2E_CHILD) {
      // child: only the test-print vs batch checks at the forced display scale
      const keep = process.env.PURIM_LABEL_KEEP;
      const outDir = keep || fs.mkdtempSync(path.join(os.tmpdir(), 'purim-label-e2e-'));
      await testVersusBatch(outDir, keep);
      if (!keep) fs.rmSync(outDir, { recursive: true, force: true });
    } else {
      await run();
      // Windows display scaling (125 %) applies to off-screen captures too: run the comparison there
      const child = spawnSync(process.execPath, [__filename, ...(process.argv.includes('--no-sandbox') ? ['--no-sandbox'] : []), '--force-device-scale-factor=1.25'], {
        env: { ...process.env, PURIM_LABEL_E2E_CHILD: '1' },
        encoding: 'utf8',
        timeout: 300000,
      });
      const lines = String(child.stdout || '').split('\n').filter((l) => /^(ok  |FAIL)/.test(l));
      lines.forEach((l) => console.log(l));
      check(child.status === 0 && lines.length > 0, `125 % display scaling run passed (${lines.length} checks)`);
    }
  } catch (err) {
    failures.push(String((err && err.stack) || err));
    console.error(err);
  }
  console.log(failures.length ? `\n${failures.length} FAILED` : '\nall label checks passed');
  app.exit(failures.length ? 1 : 0);
});
app.on('window-all-closed', () => {});
