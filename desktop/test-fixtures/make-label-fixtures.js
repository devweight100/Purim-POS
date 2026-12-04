/**
 * Regenerates the sticker fixtures used by label-print.test.js / label-print.e2e.js from the
 * web app's real buildThermalStickerPrintHtml (frontend/src/components/barcode-labels).
 *
 *   cd desktop && xvfb-run -a npx electron --no-sandbox test-fixtures/make-label-fixtures.js   (Linux)
 *   cd desktop && npx electron test-fixtures/make-label-fixtures.js                            (Windows)
 *
 * Needs frontend/node_modules (esbuild bundles the builder; Electron gives it a DOM for JsBarcode).
 * Writes labels-<preset>-test.html (what "พิมพ์ทดสอบ 1 ดวง" sends: the first sticker only) and
 * labels-<preset>-batch.html (3 products x 10 copies) for the 32x25 3-across and 50x30 presets.
 */
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FRONTEND = path.resolve(__dirname, '..', '..', 'frontend');
const PRODUCTS = [
  { id: 'a', name: 'ของเล่นรถตักทรายสีเหลืองคันใหญ่พิเศษ', sku: 'PD1', unit: 'ชิ้น', priceLevel1: 129, priceLevel2: 99, barcodes: [{ barcode: '8851234567890' }], wholesalePrices: [] },
  { id: 'b', name: 'ปูนกาวซีเมนต์ตราช้าง 20 กก.', sku: 'PD2', unit: 'ถุง', priceLevel1: 185, priceLevel2: 170, barcodes: [{ barcode: '8859876543210' }], wholesalePrices: [] },
  { id: 'c', name: 'ตุ๊กตาหมีขนนุ่มสีชมพู', sku: 'PD3', unit: 'ตัว', priceLevel1: 250, priceLevel2: 220, barcodes: [{ barcode: '8850001112223' }], wholesalePrices: [] },
];

function bundle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purim-label-fixtures-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    `import { buildThermalStickerPrintHtml } from '@/components/barcode-labels/StickerCard';
import { resolveStickerData, DEFAULT_BARCODE_LABEL_CONFIG, STICKER_PRESETS } from '@/components/barcode-labels/barcode-label-config';
(window as any).LabelGen = { buildThermalStickerPrintHtml, resolveStickerData, DEFAULT_BARCODE_LABEL_CONFIG, STICKER_PRESETS };
`,
  );
  const out = path.join(dir, 'gen.js');
  const esbuild = path.join(FRONTEND, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
  execFileSync(
    esbuild,
    [entry, '--bundle', '--format=iife', `--outfile=${out}`, `--tsconfig=${path.join(FRONTEND, 'tsconfig.json')}`, '--jsx=automatic',
      `--alias:@=${path.join(FRONTEND, 'src')}`, '--log-level=warning', '--define:process.env.NODE_ENV="production"'],
    { env: { ...process.env, NODE_PATH: path.join(FRONTEND, 'node_modules') }, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  const js = fs.readFileSync(out, 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  return js;
}

async function run() {
  const js = bundle();
  const win = new BrowserWindow({ show: false });
  await win.loadURL('data:text/html,<html><body></body></html>');
  await win.webContents.executeJavaScript(js);
  for (const presetId of ['32x25x3', '50x30x1']) {
    const { test, batch } = await win.webContents.executeJavaScript(`(() => {
      const G = window.LabelGen;
      const p = G.STICKER_PRESETS.find((x) => x.id === ${JSON.stringify(presetId)});
      // same values as applyPreset() on /barcode-labels
      const compact = p.heightMm <= 26 || p.widthMm <= 35;
      const cfg = { ...G.DEFAULT_BARCODE_LABEL_CONFIG, presetId: p.id, widthMm: p.widthMm, heightMm: p.heightMm, columns: p.columns,
        gapMm: p.gapMm, paddingMm: p.paddingMm, nameFontSize: compact ? 8.5 : 10, barcodeHeightPx: compact ? 22 : 30,
        barcodeBarWidth: compact ? 1.15 : 1.4, barcodeTextFontSize: compact ? 8 : 9, retailFontSize: compact ? 10 : 12,
        wholesaleFontSize: compact ? 8.5 : 9.5 };
      const resolved = ${JSON.stringify(PRODUCTS)}.map((pr) => G.resolveStickerData(
        { queueId: pr.id, product: pr, unitKey: 'base', codeSource: 'BARCODE', selectedBarcode: pr.barcodes[0].barcode, copies: 10 }, cfg, 'ร้านปุริม POS'));
      const all = resolved.flatMap((r) => Array.from({ length: 10 }, () => r));
      return { test: G.buildThermalStickerPrintHtml(all.slice(0, 1), cfg), batch: G.buildThermalStickerPrintHtml(all, cfg) };
    })()`);
    fs.writeFileSync(path.join(__dirname, `labels-${presetId}-test.html`), test);
    fs.writeFileSync(path.join(__dirname, `labels-${presetId}-batch.html`), batch);
    console.log(`wrote labels-${presetId}-test.html / labels-${presetId}-batch.html`);
  }
  win.close();
}

app.whenReady().then(async () => {
  let code = 0;
  try {
    await run();
  } catch (err) {
    console.error(err);
    code = 1;
  }
  app.exit(code);
});
app.on('window-all-closed', () => {});
