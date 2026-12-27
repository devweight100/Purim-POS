import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, scan, uiLogin } from './helpers';

/**
 * Selling more than the stock (owner 2026-12-27, docs/pos-stock-short.md): "ตอนนี้สินค้าถ้าเหลือ 1 ชิ้น แต่สามารถขาย
 * มากกว่า 1 ชิ้นได้ ทำให้สต๊อกติดลบ" -> "ข้อ 1 ใส่ PIN ได้". The POS warns as soon as the cart needs more than the stock;
 * at payment the server asks a manager / owner PIN; within the stock nothing is asked.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const ITEM = { name: `ถ่านไฟฉาย AA เหลือหนึ่ง-${TAG}`, barcode: `8857${TAG}01`, price: 25 };
let productId = '';
let admin = '';

test.beforeAll(async () => {
  await apiLogin(CASHIER);
  admin = await apiLogin(ADMIN);
  const p = await api<{ id: string }>('POST', '/products', admin, {
    name: ITEM.name, barcodes: [ITEM.barcode], unit: 'ก้อน', basePrice: ITEM.price, priceLevel1: ITEM.price, priceLevel2: ITEM.price,
    priceLevel3: ITEM.price, priceLevel4: 0, priceLevel5: 0, costPrice: 10,
  });
  productId = p.id;
  await api('POST', '/inventory/adjust', admin, { productId, type: 'SET', amount: 1, reason: 'ปรับยอดเริ่มต้น' });
});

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

async function posPage(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const page = await ctx.newPage();
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  const loaded = page.waitForResponse((r) => ['/api/products', '/api/products/sync'].includes(new URL(r.url()).pathname) && r.ok(), { timeout: 30_000 });
  await page.reload();
  await loaded;
  await ensureShift(page);
  await page.waitForTimeout(300);
  return { ctx, page };
}

const cartQty = (page: Page) =>
  page.evaluate((name) => {
    const items = JSON.parse(localStorage.getItem('purim-pos-cart') || '{"state":{"items":[]}}').state.items as { name: string; quantity: number }[];
    return items.find((i) => i.name === name)?.quantity ?? 0;
  }, ITEM.name);

const stock = async () => Number((await api<{ stock: number }>('GET', `/products/${productId}`, admin)).stock);

async function payCash(page: Page) {
  await page.keyboard.press('F12');
  const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await expect(pay).toBeVisible();
  const cashCard = pay.getByRole('button', { name: /เงินสด \(Cash\)/ });
  await cashCard.focus();
  await page.keyboard.press('Enter');
  const cash = page.locator('#pos-cash-received');
  await cash.fill('1000');
  await cash.press('Enter');
}

test('1 left, 3 scanned: warned at once; payment asks a manager PIN, then the sale goes through', async ({ browser }) => {
  const { ctx, page } = await posPage(browser);
  await scan(page, ITEM.barcode);
  await expect.poll(() => cartQty(page)).toBe(1);
  // within the stock: no warning
  await expect(page.getByText(/เหลือในสต็อก/)).toHaveCount(0);
  await scan(page, ITEM.barcode);
  await expect.poll(() => cartQty(page)).toBe(2);
  const warn = page.getByText(`"${ITEM.name}" เหลือในสต็อก 1 ก้อน แต่ในบิล 2 ก้อน · ตอนชำระเงินต้องให้ผู้จัดการใส่ PIN`);
  await expect(warn).toBeVisible();
  // the scan box keeps the focus (a toast never takes it)
  await scan(page, ITEM.barcode);
  await expect.poll(() => cartQty(page)).toBe(3);
  await expect(page.getByText(`"${ITEM.name}" เหลือในสต็อก 1 ก้อน แต่ในบิล 3 ก้อน · ตอนชำระเงินต้องให้ผู้จัดการใส่ PIN`)).toBeVisible();

  await payCash(page);
  const appr = page.getByTestId('approval-pin-dialog');
  await expect(appr).toBeVisible();
  await expect(appr).toContainText(`"${ITEM.name}" เหลือในสต็อก 1 ก้อน แต่ขาย 3 ก้อน`);
  const pin = appr.getByLabel('PIN ผู้อนุมัติ');
  await expect(pin).toBeFocused();
  for (const d of ADMIN.pin) {
    await page.keyboard.press(`Digit${d}`);
    await page.waitForTimeout(120);
  }
  await expect(pin).toHaveValue(ADMIN.pin);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' })).toBeVisible();
  await expect.poll(stock).toBe(-2);
  await ctx.close();
});

test('within the stock: no warning and no PIN', async ({ browser }) => {
  await api('POST', '/inventory/adjust', admin, { productId, type: 'SET', amount: 5, reason: 'รับของเข้า' });
  const { ctx, page } = await posPage(browser);
  for (let i = 0; i < 5; i++) await scan(page, ITEM.barcode);
  await expect.poll(() => cartQty(page)).toBe(5);
  await expect(page.getByText(/เหลือในสต็อก/)).toHaveCount(0);
  await payCash(page);
  await expect(page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' })).toBeVisible();
  await expect(page.getByTestId('approval-pin-dialog')).toHaveCount(0);
  await expect.poll(stock).toBe(0);
  await ctx.close();
});
