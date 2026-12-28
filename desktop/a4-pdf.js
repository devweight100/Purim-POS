/**
 * A4 PDF with real text (docs/a4-pdf-sharp-text.md). The web app's A4 "ดาวน์โหลด PDF" / "เปิดแท็บใหม่" used to be a
 * picture of each sheet (html2canvas): printed from that PDF, the grey edge pixels of every letter came out as a
 * printer dot pattern, so small table text looked blurred ("ตัวหนังสือในตารางเอกสาร A4 เบลอ ดูแล้วลายตา", owner
 * 2026-12-28). Here Chromium lays the same print HTML out and writes the PDF itself: text stays text (Sarabun
 * embedded), and the printer draws it at its own resolution - the same as "พิมพ์เอกสาร A4".
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

/** Largest print HTML accepted (a document with pictures is a few MB at most). */
const A4_PDF_MAX_HTML = 40 * 1024 * 1024;

/**
 * Lay `html` out in a hidden window and return the A4 PDF bytes.
 * @param {typeof import('electron').BrowserWindow} BrowserWindow
 * @param {string} html  the web app's print HTML (buildPrintHtml, format 'a4'; scripts are removed)
 * @param {string} baseUrl  the server address, so the page's styles and fonts load
 */
async function htmlToA4Pdf(BrowserWindow, html, baseUrl) {
  const doc = String(html || '').replace(/<script[\s\S]*?<\/script>/gi, '');
  if (!doc.trim()) throw new Error('empty document');
  if (doc.length > A4_PDF_MAX_HTML) throw new Error('document too large');
  let win = null;
  let tmpDir = null;
  try {
    win = new BrowserWindow({
      show: false,
      width: 794, // 210 mm at 96 dpi
      height: 1123,
      webPreferences: { nodeIntegration: false, contextIsolation: true, webSecurity: false, javascript: true },
    });
    if (doc.length > 1024 * 1024) {
      // data: URLs have a size limit
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'purim-a4pdf-'));
      const file = path.join(tmpDir, 'doc.html');
      fs.writeFileSync(file, doc, 'utf8');
      await win.loadFile(file);
    } else {
      // a data: page loads only with a base address (Electron); without a server there is nothing to load from it
      const base = String(baseUrl || '').replace(/\/+$/, '') || 'http://localhost:3000';
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(doc)}`, { baseURLForDataURL: `${base}/` });
    }
    // web fonts and pictures first (the same wait as printing)
    await win.webContents
      .executeJavaScript(
        `Promise.race([Promise.all([document.fonts ? document.fonts.ready : 0, ...Array.from(document.images).map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))]), new Promise(r => setTimeout(r, 2500))]).then(() => true)`,
        true,
      )
      .catch(() => undefined);
    return await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      preferCSSPageSize: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    });
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }
}

module.exports = { htmlToA4Pdf, A4_PDF_MAX_HTML };
