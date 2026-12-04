/**
 * Barcode sticker printing through the Windows label driver (route 'label', see label-print.js
 * for why the plain A4 driver path printed blank stickers).
 *
 * render 'image' (default): every `.sticker-row` of the web app's sticker document is rendered
 *   to a pure black/white picture at the printer's dpi, then each picture is printed as one page
 *   of exactly the row size. Nothing depends on driver fonts or grey levels.
 * render 'vector': the sticker document itself is printed, still one exact-size page per row.
 *
 * PURIM_DRIVER_OUT=<file.pdf> saves the job as a PDF (same page size, same pages) instead of
 * printing it; desktop/label-print.e2e.js uses that to check the pages in CI-like runs.
 */
const { BrowserWindow, nativeImage } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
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
} = require('./label-print');

const FONT_WAIT = `Promise.race([Promise.all([document.fonts ? document.fonts.ready : 0, ...Array.from(document.images).map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))]), new Promise(r => setTimeout(r, 2500))]).then(() => true)`;
const TWO_FRAMES = 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))';

function withBase(html, baseURL) {
  const doc = String(html || '');
  if (!baseURL || /<base\s/i.test(doc)) return doc;
  return /<head[^>]*>/i.test(doc) ? doc.replace(/<head([^>]*)>/i, `<head$1><base href="${baseURL}">`) : `<base href="${baseURL}">${doc}`;
}

function writeTemp(html, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purim-label-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, html, 'utf8');
  return { dir, file };
}

function removeLater(dir) {
  if (dir) setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }, 5000);
}

/**
 * Render each sticker row to a black/white PNG exactly widthDots x heightDots.
 *
 * Every row is rendered the same way as a one-row job (the "พิมพ์ทดสอบ 1 ดวง" test print): the
 * document is reduced to that single row, the frame is captured at the printer's dot grid
 * (whatever the Windows display scaling is) and only kept once two captures in a row are
 * identical, so a row is never taken from a half-painted frame or from a capture made at a
 * different scale. Same sticker in, same dots out, on row 1 or row 300.
 */
async function renderLabelRows(html, job, { baseURL, onRow } = {}) {
  let geo = labelCaptureGeometry(job, 1);
  const win = new BrowserWindow({
    show: false,
    width: geo.widthDip,
    height: geo.heightDip,
    useContentSize: true,
    webPreferences: { offscreen: true, nodeIntegration: false, contextIsolation: true, webSecurity: false, backgroundThrottling: false },
  });
  const tmp = writeTemp(withBase(html, baseURL), 'labels.html');
  const frames = () => win.webContents.executeJavaScript(TWO_FRAMES, true).catch(() => undefined);
  const applyGeometry = async (scale) => {
    geo = labelCaptureGeometry(job, scale);
    win.setContentSize(geo.widthDip, geo.heightDip);
    // CSS px -> DIP -> device px: zoom * scale = dpi / 96, the row fills widthDots exactly
    win.webContents.setZoomFactor(geo.zoom);
    await frames();
  };
  try {
    win.webContents.setFrameRate(60);
    await win.loadFile(tmp.file);
    await win.webContents.executeJavaScript(FONT_WAIT, true).catch(() => undefined);
    // keep the rows aside; the page then only ever holds the row being rendered
    const rowCount = await win.webContents.executeJavaScript(
      `(() => {
        document.documentElement.style.overflow = 'hidden';
        const rows = Array.from(document.querySelectorAll('.sticker-row'));
        window.__purimRows = rows;
        rows.forEach((r) => r.remove());
        if (rows.length) return rows.length;
        return Math.max(1, Math.round(document.body.scrollHeight / ${job.rowHeightCssPx}));
      })()`,
      true,
    );
    if (!(rowCount >= 1) || rowCount > 2000) throw new Error(`จำนวนแถวสติ๊กเกอร์ไม่ถูกต้อง (${rowCount})`);
    await applyGeometry(1);
    // the real capture scale (Windows display scaling applies to off-screen windows too)
    const probe = await win.webContents.capturePage({ x: 0, y: 0, width: geo.widthDip, height: geo.heightDip });
    if (!probe.isEmpty()) {
      const scale = captureScale(geo.widthDip, probe.getSize().width);
      if (scale !== geo.scale) await applyGeometry(scale);
    }
    const pngs = [];
    let dark = 0;
    for (let i = 0; i < rowCount; i++) {
      await win.webContents.executeJavaScript(
        `(() => {
          const rows = window.__purimRows || [];
          if (rows.length) { document.body.replaceChildren(rows[${i}]); window.scrollTo(0, 0); }
          else window.scrollTo(0, ${i} * ${job.rowHeightCssPx});
          return true;
        })()`,
        true,
      );
      await frames();
      let kept = null;
      let last = null;
      for (let attempt = 0; attempt < 8 && !kept; attempt++) {
        const image = await win.webContents.capturePage({ x: 0, y: 0, width: geo.widthDip, height: geo.heightDip });
        if (image.isEmpty()) {
          await frames();
          continue;
        }
        const size = image.getSize();
        const scale = captureScale(geo.widthDip, size.width);
        if (Math.abs(scale - geo.scale) > 0.001) {
          // the display scale changed under us: re-layout at the new scale, capture again
          await applyGeometry(scale);
          last = null;
          continue;
        }
        const bw = thresholdBgra(cropBgra(image.toBitmap(), size.width, size.height, job.widthDots, job.heightDots));
        if (last && bitmapsEqual(last, bw)) kept = bw;
        else {
          last = bw;
          await frames();
        }
      }
      if (!kept) throw new Error(`เรนเดอร์แถวสติ๊กเกอร์ที่ ${i + 1} ไม่สำเร็จ (ภาพไม่นิ่ง)`);
      dark += darkPixelCount(kept);
      if (onRow) onRow(i, { scale: geo.scale, zoom: geo.zoom });
      pngs.push(nativeImage.createFromBitmap(kept, { width: job.widthDots, height: job.heightDots }).toPNG());
    }
    if (dark === 0) throw new Error('ภาพสติ๊กเกอร์ว่างเปล่า (ไม่มีตัวอักษรหรือบาร์โค้ด) จึงไม่ส่งพิมพ์');
    return pngs;
  } finally {
    if (!win.isDestroyed()) win.close();
    removeLater(tmp.dir);
  }
}

/** Print (or save as PDF) a document whose pages are exactly the label row size. */
function printLabelDocument(doc, job, { printerName = '', showDialog = false, baseURL } = {}) {
  return new Promise(async (resolve) => {
    let win = null;
    let tmp = null;
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (win && !win.isDestroyed()) win.close();
      removeLater(tmp && tmp.dir);
      resolve(res);
    };
    try {
      win = new BrowserWindow({
        show: false,
        width: job.windowWidthPx,
        height: job.windowHeightPx,
        useContentSize: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, webSecurity: false },
      });
      tmp = writeTemp(withBase(doc, baseURL), 'print.html');
      await win.loadFile(tmp.file);
      await win.webContents.executeJavaScript(FONT_WAIT, true).catch(() => undefined);

      if (process.env.PURIM_DRIVER_OUT) {
        const pdf = await win.webContents.printToPDF({
          printBackground: true,
          pageSize: job.pdfPageSizeInches,
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
        });
        fs.writeFileSync(process.env.PURIM_DRIVER_OUT, pdf);
        return finish({ success: true, printer: printerName, mode: 'label-file' });
      }

      const timer = setTimeout(() => finish({ success: false, printer: printerName, failureReason: 'เครื่องพิมพ์ไม่ตอบกลับภายใน 2 นาที' }), 120000);
      win.webContents.print(labelPrintOptions(job, { printerName, showDialog }), (success, failureReason) => {
        clearTimeout(timer);
        finish({ success, printer: printerName, failureReason: success ? undefined : failureReason || 'พิมพ์ไม่สำเร็จ' });
      });
    } catch (err) {
      finish({ success: false, printer: printerName, failureReason: (err && err.message) || String(err) });
    }
  });
}

/**
 * Print a sticker job. `label` = { widthMm, heightMm, dpi?, render? } from the web app.
 * Returns { success, printer, mode, pages, failureReason? }.
 */
async function printLabelJob(html, label, { printerName = '', showDialog = false, baseURL } = {}) {
  let job;
  try {
    job = normalizeLabelJob(label);
  } catch (err) {
    return { success: false, printer: printerName, failureReason: err.message, mode: 'label' };
  }
  const mode = `label-${job.render}`;
  try {
    if (job.render === 'vector') {
      const res = await printLabelDocument(withLabelPageCss(html, job), job, { printerName, showDialog, baseURL });
      return { ...res, mode: res.mode || mode, size: `${job.widthMm}x${job.heightMm}mm` };
    }
    const pngs = await renderLabelRows(html, job, { baseURL });
    const res = await printLabelDocument(labelImagesHtml(pngs, job), job, { printerName, showDialog });
    return { ...res, mode: res.mode || mode, pages: pngs.length, size: `${job.widthMm}x${job.heightMm}mm`, dpi: job.dpi };
  } catch (err) {
    return { success: false, printer: printerName, mode, failureReason: (err && err.message) || String(err) };
  }
}

module.exports = { printLabelJob, renderLabelRows, printLabelDocument };
