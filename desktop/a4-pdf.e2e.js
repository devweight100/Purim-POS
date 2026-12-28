/**
 * A4 PDF with real text, in a real Electron (npm run test:a4-pdf; on Linux under xvfb-run with --no-sandbox when root).
 * Checks for the fixture a4-receipt.html (an A4 sheet with a Thai item table) that htmlToA4Pdf gives:
 *  - one A4 page (595 x 842 pt);
 *  - real text: embedded fonts and no picture of the page (the old html2canvas PDF was one image per sheet,
 *    blurred on paper; docs/a4-pdf-sharp-text.md);
 *  - two pages for a two-sheet document.
 * PURIM_A4PDF_KEEP=<dir> keeps the PDFs.
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { htmlToA4Pdf } = require('./a4-pdf');

const failures = [];
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};
const fixture = fs.readFileSync(path.join(__dirname, 'test-fixtures', 'a4-receipt.html'), 'utf8');

function pages(buf) {
  const t = buf.toString('latin1');
  return [...t.matchAll(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => [Number(m[3]) - Number(m[1]), Number(m[4]) - Number(m[2])]);
}

app.disableHardwareAcceleration();
// the hidden PDF window is the only one: closing it must not end the test app (the real app keeps its main window)
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  try {
    const keep = process.env.PURIM_A4PDF_KEEP;
    const one = await htmlToA4Pdf(BrowserWindow, fixture, 'http://127.0.0.1:9');
    const t = one.toString('latin1');
    const p = pages(one);
    check(p.length === 1, `one page (got ${p.length})`);
    check(p.length > 0 && Math.abs(p[0][0] - 595.3) < 2 && Math.abs(p[0][1] - 841.9) < 2, `A4 size (got ${JSON.stringify(p[0])})`);
    check(/\/FontFile2?|\/FontFile3/.test(t), 'fonts embedded (text is text)');
    check(!/\/Subtype\s*\/Image/.test(t), 'no picture of the page');
    const two = await htmlToA4Pdf(BrowserWindow, fixture.replace('<!--SECOND-->', '<div class="a4-page"><h1>หน้า 2/2</h1></div>'), '');
    check(pages(two).length === 2, `two sheets -> two pages (got ${pages(two).length})`);
    let refused = false;
    try {
      await htmlToA4Pdf(BrowserWindow, '   ', '');
    } catch {
      refused = true;
    }
    check(refused, 'an empty document is refused');
    if (keep) {
      fs.mkdirSync(keep, { recursive: true });
      fs.writeFileSync(path.join(keep, 'a4-one.pdf'), one);
      fs.writeFileSync(path.join(keep, 'a4-two.pdf'), two);
    }
  } catch (err) {
    check(false, `threw: ${err && err.stack}`);
  }
  console.log(failures.length ? `${failures.length} FAILED` : 'all passed');
  app.exit(failures.length ? 1 : 0);
});
