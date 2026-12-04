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
 * PURIM_LABEL_KEEP=<dir> keeps the PDFs / PNGs for a look.
 */
const { app } = require('electron');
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

  console.log(`\nPDFs in ${outDir}`);
  if (!keep) fs.rmSync(outDir, { recursive: true, force: true });
}

app.whenReady().then(async () => {
  try {
    await run();
  } catch (err) {
    failures.push(String((err && err.stack) || err));
    console.error(err);
  }
  console.log(failures.length ? `\n${failures.length} FAILED` : '\nall label checks passed');
  app.exit(failures.length ? 1 : 0);
});
app.on('window-all-closed', () => {});
