import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, scan, uiLogin } from './helpers';
import { SIZES } from './layout';

/**
 * Screenshot helper for docs/pos-scan-focus-and-start-member.md (owner rule: before / after at 1366x768, 1920x1080,
 * 1093x614, deviceScaleFactor 2). Runs only with E2E_SHOT_DIR set (E2E_SHOT_PREFIX = before / after); skipped in the
 * normal suite. Not an assertion spec.
 */
const DIR = process.env.E2E_SHOT_DIR || '';
const PREFIX = process.env.E2E_SHOT_PREFIX || 'after';
test.skip(!DIR, 'screenshots only (E2E_SHOT_DIR)');
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const P = { name: `ปูนซีเมนต์ปอร์ตแลนด์ ตราช้าง 50 กก. (ถุงใหญ่) -${TAG}`, barcode: `8856${TAG}01`, price: 165.5 };
const M = { name: `ห้างหุ้นส่วนจำกัด ช่างสมชายวัสดุก่อสร้าง-${TAG}`, phone: `081${TAG}55`, code: `MB-${TAG}` };
let admin = '';

async function shots(page: Page, name: string) {
  fs.mkdirSync(DIR, { recursive: true });
  for (const s of SIZES) {
    await page.setViewportSize(s);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(DIR, `${PREFIX}-${name}-${s.width}x${s.height}.png`) });
  }
  await page.setViewportSize(SIZES[0]);
}

async function ensureShift(page: Page) {
  const shiftDlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await shiftDlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor();
  if (await shiftDlg.isVisible()) {
    const total = shiftDlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true });
    await total.fill('500');
    await total.press('Enter');
    await expect(shiftDlg).toBeHidden();
  }
}

async function sell(page: Page) {
  const start = page.getByTestId('pos-start-dialog');
  if (await start.isVisible()) await page.keyboard.press('Escape');
  await scan(page, P.barcode);
  await page.waitForTimeout(400);
  if (await start.isVisible()) await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.items?.length || 0)).toBeGreaterThan(0);
  await page.keyboard.press('F12');
  const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await expect(pay).toBeVisible();
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).focus();
  await page.keyboard.press('Enter');
  const cash = page.locator('#pos-cash-received');
  await cash.fill('200');
  await cash.press('Enter');
  const done = page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' });
  await expect(done).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(done).toBeHidden();
  await page.waitForTimeout(1500);
}

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  const r = await api<{ id: string }>('POST', '/products', admin, { name: P.name, barcodes: [P.barcode], unit: 'ถุง', basePrice: P.price, priceLevel1: P.price, priceLevel2: 160, priceLevel3: 155, costPrice: 120 });
  await api('POST', '/inventory/adjust', admin, { productId: r.id, type: 'ADD', amount: 100, reason: 'ปรับยอดเริ่มต้น' });
  await api('POST', '/customers', admin, { name: M.name, phone: M.phone, code: M.code, type: 'COMPANY', priceLevel: 2, address: '99/123 ถ.รามคำแหง แขวงสะพานสูง เขตสะพานสูง กรุงเทพฯ 10240' });
});

test('POS start-of-bill dialog: new bill, after payment, both settings on; settings item', async ({ browser }) => {
  test.setTimeout(240_000);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: true, posPickMemberAfterSale: false });
  const ctx = await browser.newContext({ viewport: SIZES[0], deviceScaleFactor: 2, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const page = await ctx.newPage();
  try {
    await uiLogin(page, CASHIER.username, CASHIER.password);
    await ensureShift(page);
    await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
    await page.reload();
    await ensureShift(page);
    await page.waitForTimeout(2500);
    await shots(page, 'pos-new-bill');
    await sell(page);
    await shots(page, 'pos-after-payment');
    await api('PATCH', '/settings', admin, { posAskCustomerAtStart: true, posPickMemberAfterSale: true });
    await page.keyboard.press('Escape');
    await page.keyboard.press('F5');
    await page.waitForTimeout(2500);
    await sell(page);
    await shots(page, 'pos-after-payment-both-settings');
  } finally {
    await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
    await ctx.close();
  }
  const ctx2 = await browser.newContext({ viewport: SIZES[0], deviceScaleFactor: 2, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const p2 = await ctx2.newPage();
  try {
    await uiLogin(p2, ADMIN.username, ADMIN.password, { start: 'stay' });
    await p2.goto('/settings?tab=sales');
    const box = p2.getByTestId('pos-ask-customer-at-start');
    await box.check();
    await p2.getByTestId('pos-pick-member-after-payment').scrollIntoViewIfNeeded();
    await box.scrollIntoViewIfNeeded();
    await shots(p2, 'settings-sales');
  } finally {
    await ctx2.close();
  }
});
