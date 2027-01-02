import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER, FRONTEND_URL } from './env';
import { api, apiLogin, openCartTools, uiLogin } from './helpers';
import { ean13CheckDigit, writeBarcodeY4m } from './fake-camera';

/**
 * Owner 2026-12-16 (docs/camera-barcode-scan.md): scan barcodes with the phone camera - POS (continuous: every look
 * adds one), เช็คของ, stock / product search. Chromium gets a fake camera that films an EAN-13 barcode (fake-camera.ts);
 * the page runs on 127.0.0.1, a secure context like the shop domain's https.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-6);
const SHOTS = process.env.E2E_SHOT_DIR || '';
const twelve = `885${TAG}777`;
const P = { name: `ไขควงปากแฉกด้ามยาง-${TAG}`, barcode: twelve + ean13CheckDigit(twelve), price: 59 };
const UNKNOWN = (() => {
  const t = `880${TAG}999`;
  return t + ean13CheckDigit(t);
})();

const browsers: Browser[] = [];
/** a Chromium whose camera films `code` (shown 1.5 s, then 2 s of nothing, looping) */
async function cameraBrowser(code: string) {
  const file = path.join(os.tmpdir(), `purim-e2e-camera-${code}.y4m`);
  writeBarcodeY4m(file, code);
  const b = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`],
  });
  browsers.push(b);
  return b;
}

async function phone(browser: Browser) {
  const ctx = await browser.newContext({
    baseURL: FRONTEND_URL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: SHOTS ? 2 : 1,
    isMobile: true,
    hasTouch: true,
    locale: 'th-TH',
    timezoneId: 'Asia/Bangkok',
    permissions: ['camera'],
  });
  return { ctx, page: await ctx.newPage() };
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function ensureShift(page: Page) {
  const shiftDlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await shiftDlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor();
  if (await shiftDlg.isVisible()) {
    await shiftDlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true }).fill('500');
    await shiftDlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true }).press('Enter');
    await expect(shiftDlg).toBeHidden();
  }
}

async function posOnPhone(browser: Browser) {
  const { ctx, page } = await phone(browser);
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await page.goto('/pos');
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  const loaded = page.waitForResponse((r) => ['/api/products', '/api/products/sync'].includes(new URL(r.url()).pathname) && r.ok(), { timeout: 30_000 });
  await page.reload();
  await loaded;
  await ensureShift(page);
  return { ctx, page };
}

const qtyOf = (page: Page, name: string) =>
  page.evaluate((n) => {
    const raw = localStorage.getItem('purim-pos-cart');
    const items: { name: string; quantity: number }[] = raw ? JSON.parse(raw).state.items : [];
    return items.find((i) => i.name === n)?.quantity ?? 0;
  }, name);

test.beforeAll(async () => {
  await apiLogin(CASHIER);
  const admin = await apiLogin(ADMIN);
  const r = await api<{ id: string }>('POST', '/products', admin, {
    name: P.name, barcodes: [P.barcode], unit: 'ชิ้น', basePrice: P.price, priceLevel1: P.price, priceLevel2: P.price, priceLevel3: P.price,
    priceLevel4: 0, priceLevel5: 0, costPrice: 30,
  });
  await api('POST', '/inventory/adjust', admin, { productId: r.id, type: 'ADD', amount: 100, reason: 'ปรับยอดเริ่มต้น' });
});

test.afterAll(async () => {
  await Promise.all(browsers.map((b) => b.close()));
});

test('POS on a phone: the camera adds the product, once per look, and keeps scanning', async () => {
  const { ctx, page } = await posOnPhone(await cameraBrowser(P.barcode));
  await page.getByRole('button', { name: 'เปิดกล้องสแกนบาร์โค้ด' }).first().click();
  const cam = page.getByTestId('camera-scan-dialog');
  await expect(cam).toBeVisible();
  // no field takes the focus (a phone would open its keyboard over the camera)
  await expect(cam.getByRole('button', { name: 'ปิดกล้อง' })).toBeFocused();
  await expect(cam.getByTestId('camera-scan-feedback')).toContainText(P.name, { timeout: 20_000 });
  await expect.poll(() => qtyOf(page, P.name)).toBe(1);
  await shot(page, 'camera-pos-phone');
  // the barcode stays in view 1.5 s (read many times) = one; after it was away it counts again (the next piece)
  await expect.poll(() => qtyOf(page, P.name), { timeout: 20_000 }).toBe(2);
  await expect(cam.getByTestId('camera-scan-count')).toContainText('สแกนแล้ว 2 ครั้ง');
  await expect(cam.getByTestId('camera-scan-feedback')).toContainText(`${P.name} × 2`);
  await cam.getByRole('button', { name: 'ปิดกล้อง' }).click();
  await expect(cam).toBeHidden();
  // the camera is really off once the window closed
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('video').length)).toBe(0);
  const after = await qtyOf(page, P.name);
  await page.waitForTimeout(4000);
  expect(await qtyOf(page, P.name)).toBe(after);
  await ctx.close();
});

test('POS: an unknown barcode says so under the camera and adds nothing', async () => {
  const { ctx, page } = await posOnPhone(await cameraBrowser(UNKNOWN));
  await page.getByRole('button', { name: 'เปิดกล้องสแกนบาร์โค้ด' }).first().click();
  const cam = page.getByTestId('camera-scan-dialog');
  await expect(cam.getByTestId('camera-scan-feedback')).toContainText(`ไม่พบบาร์โค้ด ${UNKNOWN}`, { timeout: 20_000 });
  await shot(page, 'camera-pos-unknown');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart') || '{"state":{"items":[]}}').state.items.length)).toBe(0);
  // typed by hand under the camera: same flow as a scan
  await cam.getByLabel('พิมพ์รหัสบาร์โค้ด').fill(P.barcode);
  await cam.getByLabel('พิมพ์รหัสบาร์โค้ด').press('Enter');
  await expect(cam.getByTestId('camera-scan-feedback')).toContainText(P.name);
  await expect.poll(() => qtyOf(page, P.name)).toBe(1);
  await ctx.close();
});

test('เช็คของ on a phone: the camera counts against the bill', async () => {
  const browser = await cameraBrowser(P.barcode);
  const { ctx, page } = await posOnPhone(browser);
  // the bill: 2 pieces, scanned with the camera
  await page.getByRole('button', { name: 'เปิดกล้องสแกนบาร์โค้ด' }).first().click();
  const cam = page.getByTestId('camera-scan-dialog');
  await expect.poll(() => qtyOf(page, P.name), { timeout: 20_000 }).toBe(2);
  await cam.getByRole('button', { name: 'ปิดกล้อง' }).click();
  await expect(cam).toBeHidden();
  // on a phone the cart (with เช็คของ) opens from the floating cart button (docs/pos-touch-categories-cart.md)
  await page.getByTestId('pos-mobile-cart-fab').click();
  await openCartTools(page); // เช็คของ sits behind the cart's ⋯ (docs/pos-touch-clean.md)
  await page.getByRole('button', { name: /เช็คของ/ }).first().click();
  const check = page.getByTestId('picking-check-dialog');
  await expect(check).toBeVisible();
  await check.getByTestId('picking-check-camera').click();
  await expect(cam).toBeVisible();
  await expect(cam.getByTestId('camera-scan-feedback')).toContainText(`${P.name} 1/2`, { timeout: 20_000 });
  await shot(page, 'camera-picking-check');
  // the second look: everything ครบ -> the camera closes, the done notice shows
  await expect(cam).toBeHidden({ timeout: 20_000 });
  await expect(check.getByTestId('picking-check-progress')).toContainText('ครบ 1/1');
  await ctx.close();
});

test('stock search on the phone summary (/m): the camera puts the code in the search', async () => {
  const { ctx, page } = await phone(await cameraBrowser(P.barcode));
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto('/m');
  await page.getByTestId('tab-stock').click();
  await page.getByTestId('stock-search-camera').click();
  const cam = page.getByTestId('camera-scan-dialog');
  await expect(cam).toBeVisible();
  // one code, then the camera closes by itself
  await expect(cam).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId('stock-search')).toHaveValue(P.barcode);
  await expect(page.getByText(P.name).first()).toBeVisible();
  await shot(page, 'camera-m-stock');
  await ctx.close();
});

test('product and stock pages on a phone: camera button next to the search; hidden on the shop PC (mouse)', async () => {
  const browser = await cameraBrowser(P.barcode);
  const { ctx, page } = await phone(browser);
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto('/inventory');
  await page.getByTestId('inventory-search-camera').click();
  await expect(page.getByTestId('camera-scan-dialog')).toBeHidden({ timeout: 20_000 });
  await expect(page.getByPlaceholder('ค้นหาชื่อสินค้า, SKU, บาร์โค้ด...')).toHaveValue(P.barcode);
  await page.goto('/products');
  await page.getByTestId('product-search-camera').click();
  await expect(page.getByTestId('camera-scan-dialog')).toBeHidden({ timeout: 20_000 });
  await expect(page.getByPlaceholder('ค้นหาชื่อ, รหัส, บาร์โค้ด...')).toHaveValue(P.barcode);
  await ctx.close();

  const desk = await browser.newContext({ baseURL: FRONTEND_URL, viewport: { width: 1366, height: 768 }, locale: 'th-TH' });
  const dp = await desk.newPage();
  await uiLogin(dp, ADMIN.username, ADMIN.password);
  await dp.goto('/products');
  await expect(dp.getByPlaceholder('ค้นหาชื่อ, รหัส, บาร์โค้ด...')).toBeVisible();
  await expect(dp.getByTestId('product-search-camera')).toBeHidden();
  await desk.close();
});
