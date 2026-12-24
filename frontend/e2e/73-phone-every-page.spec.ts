import { expect, test, type Browser } from '@playwright/test';
import { ADMIN, FRONTEND_URL } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { cutContent, horizontalOverflow } from './layout';

/**
 * Every back-office page on a phone (owner 2026-12-15, docs/mobile-view-layout.md "Phone table cards"):
 * nothing is cut off or squeezed at 390x844 and 360x800 - wide tables show one card per row (the product name on
 * top, every column as a "name ... value" line), entry grids show one small card per line, dialogs keep their
 * buttons on screen. Desktop sizes keep the ordinary tables.
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString(36).slice(-5);
const LONG = `ปูนซีเมนต์ปอร์ตแลนด์ผสมสำหรับงานฉาบและก่ออิฐ ถุงใหญ่ 50 กก. ${TAG}`;

const ROUTES = [
  '/dashboard', '/reports/sales', '/reports/bestsellers', '/reports/inventory', '/reports/payments', '/reports/customers',
  '/reports/purchases', '/products', '/products/photos', '/barcode-labels', '/inventory', '/categories', '/claim-inventory', '/online-orders',
  '/quotations', '/customer-orders', '/online-shop-cards', '/orders', '/customers', '/debts', '/claims', '/shifts',
  '/purchase-orders', '/payables', '/supplier-returns', '/suppliers', '/finance', '/accounts', '/approvals', '/settings', '/users',
];

test.beforeAll(async () => {
  const token = await apiLogin(ADMIN);
  await api('POST', '/products', token, { name: LONG, basePrice: 189, priceLevel1: 189, unit: 'ถุง', stockQuantity: 40 });
});

async function phone(browser: Browser, width: number, height: number) {
  const ctx = await browser.newContext({ baseURL: FRONTEND_URL, viewport: { width, height }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await uiLogin(page, ADMIN.username, ADMIN.password);
  return { ctx, page };
}

async function settle(page: import('@playwright/test').Page) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(400);
}

for (const [w, h] of [[390, 844], [360, 800]] as const) {
  test(`every back-office page fits a ${w}px phone`, async ({ browser }) => {
    test.setTimeout(240_000);
    const { ctx, page } = await phone(browser, w, h);
    const problems: string[] = [];
    for (const route of ROUTES) {
      await page.goto(route);
      await settle(page);
      const found = [...(await horizontalOverflow(page)), ...(await cutContent(page, 'main'))];
      if (found.length) problems.push(`${route}: ${found.join(' | ')}`);
    }
    expect(problems).toEqual([]);
    await ctx.close();
  });
}

test('products on a phone: one card per product with the full name and every price', async ({ browser }) => {
  const { ctx, page } = await phone(browser, 390, 844);
  await page.goto('/products');
  await page.getByPlaceholder(/ค้นหาชื่อ/).first().fill(TAG);
  const row = page.getByTestId('product-row').filter({ hasText: TAG }).first();
  await expect(row).toBeVisible();
  await expect(page.locator('table.tbl[data-phone-card]').first()).toBeAttached();
  const name = row.getByTestId('product-name');
  await expect(name).toBeVisible();
  expect((await name.boundingBox())!.width).toBeGreaterThan(200);
  // column names in front of the values
  expect(await row.getByTestId('product-stock').getAttribute('data-label')).toBe('จำนวน');
  await expect(row.locator('[data-label^="ราคา 1"]')).toContainText('189');
  expect(await cutContent(page, 'main')).toEqual([]);
  // tapping the card opens the product
  await name.click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  expect(await cutContent(page, '[role="dialog"]')).toEqual([]);
  await ctx.close();
});

test('dialogs and the quotation editor fit a phone', async ({ browser }) => {
  const { ctx, page } = await phone(browser, 390, 844);
  // new member: the four form tabs all on screen
  await page.goto('/customers');
  await page.getByRole('button', { name: 'เพิ่มสมาชิกใหม่' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('button', { name: /คะแนนสะสม/ })).toBeInViewport({ ratio: 1 });
  expect(await cutContent(page, '[role="dialog"]')).toEqual([]);
  await page.keyboard.press('Escape');
  // multi-bill payment: the save button stays on screen
  await page.goto('/payables');
  await page.getByRole('button', { name: /สร้างใบชำระหนี้/ }).click();
  await expect(page.getByRole('button', { name: /บันทึกชำระหนี้/ })).toBeInViewport({ ratio: 1 });
  expect(await cutContent(page, '[role="dialog"]')).toEqual([]);
  await page.keyboard.press('Escape');
  // quotation editor: lines as small cards, labelled inputs
  await page.goto('/quotations');
  await page.getByRole('button', { name: 'สร้างใบเสนอราคา' }).click();
  await expect(page.getByTestId('doc-grid')).toBeVisible();
  const grid = page.getByTestId('doc-grid');
  expect(await grid.locator('thead').evaluate((el) => getComputedStyle(el).display)).toBe('none');
  expect(await cutContent(page, 'main')).toEqual([]);
  await ctx.close();
});

test('desktop sizes keep the ordinary tables', async ({ browser }) => {
  const ctx = await browser.newContext({ baseURL: FRONTEND_URL, viewport: { width: 1366, height: 768 } });
  const page = await ctx.newPage();
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto('/products');
  await expect(page.getByTestId('product-row').first()).toBeVisible();
  await expect(page.locator('table.tbl[data-phone-card]')).toHaveCount(0);
  expect(await page.locator('table.tbl thead').first().evaluate((el) => getComputedStyle(el).display)).toBe('table-header-group');
  await ctx.close();
});
