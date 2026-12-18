import { expect, test, type Browser, type Page } from '@playwright/test';
import sharp from 'sharp';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-17 (docs/photo-icon-and-price-level-count.md): "เพิ่มสัญลักษณ์หน้ารายการสินค้าว่ารายการไหนมีรูปแล้ว ทั้งในหน้า
 * จัดการสินค้า และหน้าขาย ทำเป็นไอคอนให้คลิก แล้วช่วยทำให้กำหนดได้ว่าต้องการใช้ระดับราคากี่ระดับ ... ใช้จริงๆแค่ 3 ระดับ"
 */
test.describe.configure({ mode: 'serial' });

const TAG = `PI${Date.now().toString(36).slice(-5)}`;
const WITH = `ตุ๊กตามีรูป ${TAG}`;
const WITHOUT = `ตุ๊กตาไม่มีรูป ${TAG}`;
let admin = '';
let withId = '';

const png = async (c: string) =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="${c}"/></svg>`)).png().toBuffer();

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false, priceLevelCount: 5 });
  const images = [];
  for (const [i, c] of ['#ef4444', '#0ea5e9'].entries()) images.push({ dataUrl: `data:image/png;base64,${(await png(c)).toString('base64')}`, name: `${i}.png`, isCover: i === 0 });
  withId = (await api<{ id: string }>('POST', '/products', admin, { name: WITH, unit: 'ชิ้น', basePrice: 90, priceLevel1: 90, priceLevel2: 80, priceLevel4: 70, stockQuantity: 20, images })).id;
  await api('POST', '/products', admin, { name: WITHOUT, unit: 'ชิ้น', basePrice: 50, priceLevel1: 50, stockQuantity: 20 });
});

test.afterAll(async () => {
  await api('PATCH', '/settings', admin, { priceLevelCount: 5 });
});

async function productsPage(page: Page) {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/products');
  await page.getByLabel(/^ค้นหาสินค้า/).fill(TAG);
  await expect(page.locator('[data-row-nav]')).toHaveCount(2);
}

test('products table: a photo icon only on products with photos; click = viewer (‹ › ← →), the edit form stays shut', async ({ page }) => {
  await productsPage(page);
  const withRow = page.locator('[data-row-nav]').filter({ hasText: WITH });
  const withoutRow = page.locator('[data-row-nav]').filter({ hasText: WITHOUT });
  await expect(withoutRow.getByTestId('product-photo-button')).toHaveCount(0);
  const icon = withRow.getByTestId('product-photo-button');
  await expect(icon).toHaveAttribute('aria-label', `ดูรูป ${WITH} (2 รูป)`);
  await icon.click();
  const viewer = page.getByTestId('product-photo-viewer');
  await expect(viewer).toBeVisible();
  await expect(page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' })).toHaveCount(0);
  await expect(viewer).toContainText('รูปที่ 1 / 2');
  await page.keyboard.press('ArrowRight');
  await expect(viewer).toContainText('รูปที่ 2 / 2');
  await expect(viewer.getByTestId('product-photo-next')).toBeDisabled();
  await viewer.getByTestId('product-photo-prev').click();
  await expect(viewer).toContainText('รูปที่ 1 / 2');
  expect(await viewer.getByTestId('product-photo-image').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' })).toHaveCount(0);
  // keyboard: Tab to the icon, Enter opens the viewer, not the edit form
  await icon.focus();
  await page.keyboard.press('Enter');
  await expect(viewer).toBeVisible();
  await expect(page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  // the row itself still opens the form
  await withRow.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' })).toBeVisible();
});

test('3 price levels: ราคา 4-5 gone from the table, the form, members; stored prices kept; a member at 4 blocks it', async ({ page }) => {
  // a member at ระดับ 4 blocks the change, with the reason
  const m = await api<{ id: string }>('POST', '/customers', admin, { name: `สมาชิกระดับ 4 ${TAG}`, phone: `08${Date.now().toString().slice(-8)}`, priceLevel: 4 });
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/settings?tab=sales');
  const count = page.getByTestId('price-level-count');
  await count.selectOption('3');
  await page.getByRole('button', { name: /บันทึก/ }).first().click();
  await expect(page.getByText(/ยังมีสมาชิกใช้ราคาระดับที่จะซ่อน \(ระดับ 4/)).toBeVisible();
  await api('PATCH', `/customers/${m.id}`, admin, { priceLevel: 2 });
  // other specs may have left members at 4-5: move them too (the rule is what this test checks)
  const left = await api<{ data: { id: string; priceLevel: number }[] }>('GET', '/customers?page=1&limit=100&priceLevel=4', admin).catch(() => ({ data: [] }));
  for (const c of left.data ?? []) await api('PATCH', `/customers/${c.id}`, admin, { priceLevel: 3 });
  const left5 = await api<{ data: { id: string }[] }>('GET', '/customers?page=1&limit=100&priceLevel=5', admin).catch(() => ({ data: [] }));
  for (const c of left5.data ?? []) await api('PATCH', `/customers/${c.id}`, admin, { priceLevel: 3 });
  await page.getByRole('button', { name: /บันทึก/ }).first().click();
  await expect(page.getByText('บันทึกข้อมูลร้านค้าและข้อความใบเสร็จลงฐานข้อมูลแล้ว')).toBeVisible();

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.goto('/products');
    await page.getByLabel(/^ค้นหาสินค้า/).fill(TAG);
    await expect(page.locator('[data-row-nav]')).toHaveCount(2);
    await expect(page.getByTestId('price-head-3')).toBeVisible();
    await expect(page.getByTestId('price-head-4')).toHaveCount(0);
    await expect(page.getByTestId('price-head-5')).toHaveCount(0);
    await expect(page.locator('#products-show-prices-45')).toHaveCount(0);
    expect(await horizontalOverflow(page)).toEqual([]);
  }
  // the form: ราคา 1-3 only; saving keeps the hidden ราคา 4
  const row = page.locator('[data-row-nav]').filter({ hasText: WITH });
  await row.focus();
  await page.keyboard.press('Enter');
  const form = page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' });
  await expect(form.getByLabel('ราคา 3', { exact: true })).toBeVisible();
  await expect(form.getByLabel('ราคา 4', { exact: true })).toHaveCount(0);
  await form.getByLabel('ราคา 2', { exact: true }).fill('79');
  await form.getByRole('button', { name: /^บันทึก/ }).last().click();
  await expect(form).toBeHidden();
  const saved = await api<{ priceLevel2: number; priceLevel4: number }>('GET', `/products/${withId}`, admin);
  expect(Number(saved.priceLevel2)).toBe(79);
  expect(Number(saved.priceLevel4)).toBe(70);

  // members: buttons 1-3 only; the server refuses 4
  await page.goto('/customers');
  await expect(page.locator('option[value="4"]')).toHaveCount(0);
  await expect(api('POST', '/customers', admin, { name: `x ${TAG}`, phone: `09${Date.now().toString().slice(-8)}`, priceLevel: 4 })).rejects.toThrow();

  // back to 5: the columns return with the kept price
  await api('PATCH', '/settings', admin, { priceLevelCount: 5 });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/products');
  await page.getByLabel(/^ค้นหาสินค้า/).fill(TAG);
  await expect(page.locator('[data-row-nav]').filter({ hasText: WITH }).getByTestId('product-price-4')).toContainText('70');
});

async function posPage(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  await ctx.addInitScript(() => localStorage.setItem('pos_screen_mode', 'list_view'));
  const page = await ctx.newPage();
  await uiLogin(page, CASHIER.username, CASHIER.password);
  const shiftDlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await shiftDlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor();
  if (await shiftDlg.isVisible()) {
    const total = shiftDlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true });
    await total.fill('500');
    await total.press('Enter');
    await expect(shiftDlg).toBeHidden();
  }
  const loaded = page.waitForResponse((r) => ['/api/products', '/api/products/sync'].includes(new URL(r.url()).pathname) && r.ok(), { timeout: 30_000 });
  await page.reload();
  await loaded;
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  return { ctx, page };
}

const cartNames = (page: Page) =>
  page.evaluate(() => (JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.items || []).map((i: { name: string }) => i.name));

test('POS: the icon in the search results opens the photos without adding; the bill row has it too; Esc back to the search / scan box', async ({ browser }) => {
  const { ctx, page } = await posPage(browser);
  const box = page.getByPlaceholder('ชื่อ / ซีเรียล / บาร์โค้ด');
  await box.click();
  await box.fill(TAG);
  const rows = page.getByTestId('pos-search-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: WITHOUT }).getByTestId('product-photo-button')).toHaveCount(0);
  await rows.filter({ hasText: WITH }).getByTestId('product-photo-button').click();
  const viewer = page.getByTestId('product-photo-viewer');
  await expect(viewer).toBeVisible();
  await viewer.getByTestId('product-photo-next').click();
  await expect(viewer).toContainText('รูปที่ 2 / 2');
  expect(await cartNames(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  expect(await cartNames(page)).toEqual([]);
  await expect(box).toBeFocused();

  // add it (Enter on the highlighted row), then the bill row has the icon
  await box.fill(WITH);
  await expect(rows).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect.poll(() => cartNames(page)).toEqual([WITH]);
  const line = page.locator('tr[data-line-key]').filter({ hasText: WITH });
  await line.getByTestId('product-photo-button').click();
  await expect(viewer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  // back where the cashier was (the scan box after an add), ready for the next scan
  await expect
    .poll(() => page.evaluate(() => { const a = document.activeElement as HTMLInputElement | null; return a?.tagName === 'INPUT' && (a.tabIndex === -1 || a.placeholder.startsWith('ชื่อ /')); }))
    .toBe(true);
  expect(await cartNames(page)).toEqual([WITH]);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page)).toEqual([]);
  }
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  await ctx.close();
});
