import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-05 (docs/pos-scan-window-focus.md): "ค้นหาสินค้าในช่องค้นหาในหน้าขายแล้ว สินค้าแสดงขึ้นมาไม่หมด" and
 * "ในช่องค้นหาต้องการให้มีปุ่มกากบาท ... เพื่อลบตัวหนังสือ". The list screen showed only the first 10 matches with no
 * hint; both screens matched only the whole text. Now: every match (paged, with a count), every word in any order,
 * and an ✕ that clears the box and keeps the keyboard there.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const WORD = `ค้นทุก${TAG}`;
const COUNT = 45;
const NAME = (i: number) => `ปูนทดสอบ ${WORD} ถุง ${i}`;
const SPECIAL = `ปูนซีเมนต์ ตราช้าง${TAG} 50 กก.`;
// owner 2026-12-07: a part of a product's SECOND barcode found nothing (the units carry only the first one)
// owner 2026-12-08: the closest NAME first, read left to right; spaces typed around a number count
// (" 35 " -> "ว่าวนก 35 ซม." before "ท่อ 350 มม."). N is unique to this run so other products stay out.
const N = `7${TAG}`;
const ORDER = { kite: `ว่าวนก ${N} ซม.`, pipe: `ท่อ ${N}0 มม.`, hose: `สายยาง 1${N} เมตร` };
const MULTI = { name: `สีน้ำทาภายนอก${TAG}`, barcodes: [`88501${TAG}11`, `88672${TAG}93`] };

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

async function posPage(browser: Browser, mode: 'list_view' | 'touch_screen') {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  await ctx.addInitScript((m) => localStorage.setItem('pos_screen_mode', m), mode);
  const page = await ctx.newPage();
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  const loaded = page.waitForResponse((r) => ['/api/products', '/api/products/sync'].includes(new URL(r.url()).pathname) && r.ok(), { timeout: 30_000 });
  await page.reload();
  await loaded;
  await ensureShift(page);
  return { ctx, page };
}

test.beforeAll(async () => {
  const admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
  const names = [...Array.from({ length: COUNT }, (_, i) => NAME(i)), SPECIAL];
  for (const name of names) {
    await api('POST', '/products', admin, { name, unit: 'ถุง', basePrice: 145, priceLevel1: 145, costPrice: 120 });
  }
  for (const name of [ORDER.hose, ORDER.pipe, ORDER.kite]) {
    await api('POST', '/products', admin, { name, unit: 'ชิ้น', basePrice: 50, priceLevel1: 50, costPrice: 30 });
  }
  await api('POST', '/products', admin, { name: MULTI.name, barcodes: MULTI.barcodes, unit: 'แกลลอน', basePrice: 390, priceLevel1: 390, costPrice: 300 });
});

test('a part of any barcode of a product finds it (not only its first barcode), on both screens', async ({ browser }) => {
  const part = MULTI.barcodes[1].slice(2, 10); // the middle of the second barcode
  const touch = await posPage(browser, 'touch_screen');
  await touch.page.getByPlaceholder('ค้นหาชื่อสินค้า, หมวดหมู่, SKU (พิมพ์ค้นหา)...').fill(part);
  await expect(touch.page.getByTestId('pos-product-card')).toHaveCount(1);
  await expect(touch.page.getByTestId('pos-product-card').first()).toContainText(MULTI.name);
  await touch.ctx.close();
  const list = await posPage(browser, 'list_view');
  await list.page.getByPlaceholder('ชื่อ / ซีเรียล / บาร์โค้ด').fill(part);
  await expect(list.page.getByRole('option').filter({ hasText: MULTI.name }).or(list.page.getByText(MULTI.name)).first()).toBeVisible();
  await list.ctx.close();
});

test('order: the closest name first, left to right; spaces typed around the number count (both screens)', async ({ browser }) => {
  const touch = await posPage(browser, 'touch_screen');
  const tBox = touch.page.getByPlaceholder('ค้นหาชื่อสินค้า, หมวดหมู่, SKU (พิมพ์ค้นหา)...');
  const cards = touch.page.getByTestId('pos-product-card');
  await tBox.fill(` ${N} `);
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toContainText(ORDER.kite);
  await expect(cards.nth(1)).toContainText(ORDER.pipe);
  await expect(cards.nth(2)).toContainText(ORDER.hose);
  // without the spaces: where the number starts in the name, left first
  await tBox.fill(N);
  await expect(cards.nth(0)).toContainText(ORDER.pipe);
  await expect(cards.nth(1)).toContainText(ORDER.kite);
  await expect(cards.nth(2)).toContainText(ORDER.hose);
  // Enter adds the first one shown
  await tBox.fill(` ${N} `);
  await expect(cards.nth(0)).toContainText(ORDER.kite);
  await tBox.press('Enter');
  await expect
    .poll(() => touch.page.evaluate(() => (JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.items || []).map((i: { name: string }) => i.name)))
    .toEqual([ORDER.kite]);
  await touch.page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  await touch.ctx.close();

  const list = await posPage(browser, 'list_view');
  const lBox = list.page.getByPlaceholder('ชื่อ / ซีเรียล / บาร์โค้ด');
  const rows = list.page.getByTestId('pos-search-row');
  await lBox.click();
  await lBox.fill(` ${N} `);
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText(ORDER.kite);
  await expect(rows.nth(1)).toContainText(ORDER.pipe);
  await expect(rows.nth(2)).toContainText(ORDER.hose);
  await list.ctx.close();
});

test('list screen: every match shows (paged, with a count), every word in any order, ✕ clears', async ({ browser }) => {
  const { ctx, page } = await posPage(browser, 'list_view');
  const box = page.getByPlaceholder('ชื่อ / ซีเรียล / บาร์โค้ด');
  const rows = page.getByTestId('pos-search-row');
  const count = page.getByTestId('pos-search-count');

  await box.click();
  await box.fill(WORD);
  await expect(rows).toHaveCount(30);
  await expect(count).toContainText(`แสดง 30 จาก ${COUNT} รายการ`);
  // scrolling to the bottom of the list shows the rest
  await page.getByTestId('pos-search-results').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(rows).toHaveCount(COUNT);
  await expect(count).toContainText(`พบ ${COUNT} รายการ`);

  // the keyboard reaches them too: ↓ past the last drawn row draws more instead of jumping to the top
  await box.fill(`${WORD} ถุง`);
  await expect(rows).toHaveCount(30);
  for (let i = 0; i < 30; i++) await box.press('ArrowDown');
  await expect(rows).toHaveCount(COUNT);
  await expect(page.locator('[data-testid="pos-search-row"][data-current="true"]')).toContainText(NAME(30));

  // every word, any order (the old search matched only the whole text: nothing)
  await box.fill(`ช้าง${TAG} ปูน`);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(SPECIAL);

  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page)).toEqual([]);
  }

  await page.getByTestId('pos-search-clear').click();
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();
  await expect(page.getByTestId('pos-search-results')).toHaveCount(0);
  await expect(page.getByTestId('pos-search-clear')).toHaveCount(0);
  await ctx.close();
});

test('touch screen: every word in any order, ✕ clears and keeps the keyboard in the box', async ({ browser }) => {
  const { ctx, page } = await posPage(browser, 'touch_screen');
  const box = page.getByPlaceholder('ค้นหาชื่อสินค้า, หมวดหมู่, SKU (พิมพ์ค้นหา)...');
  await expect(page.getByTestId('pos-product-card').first()).toBeVisible();
  await expect(page.getByTestId('pos-search-clear')).toHaveCount(0);
  await box.fill(`ช้าง${TAG} ปูน`);
  await expect(page.getByTestId('pos-product-card')).toHaveCount(1);
  await expect(page.getByTestId('pos-product-card').first()).toContainText(SPECIAL);

  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page)).toEqual([]);
  }

  await page.getByTestId('pos-search-clear').click();
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();
  await expect(page.getByTestId('pos-search-clear')).toHaveCount(0);
  expect(await page.getByTestId('pos-product-card').count()).toBeGreaterThan(1);
  await ctx.close();
});
