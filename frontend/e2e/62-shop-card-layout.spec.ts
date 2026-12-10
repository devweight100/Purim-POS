import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, shopAddToCart, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * การ์ดสินค้าร้านออนไลน์ (owner 2026-12-05, docs/online-shop-card-layout.md): a back-office page where the owner
 * chooses what the LINE shop's product cards show (photo size, name / SKU / price sizes, what is hidden) with a
 * phone preview; saved on the server, the shop page follows it.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAME = `แก้วการ์ด ${TAG}`;
const SKU = `CARDUI-${TAG}`;
let adminToken = '';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function shopPhone(browser: Browser) {
  const s = await api<{ token: string; expiresAt: string }>('POST', '/public/shop/session', undefined, { dev: { id: `card${TAG}`, name: 'ลูกค้าการ์ด' } });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  await ctx.addInitScript((v) => {
    if (!localStorage.getItem('purim-shop-session')) localStorage.setItem('purim-shop-session', v);
  }, JSON.stringify(s));
  return ctx.newPage();
}

const shopCard = (page: Page) => page.getByTestId('shop-product').filter({ hasText: NAME });

test.beforeAll(async () => {
  adminToken = await apiLogin(ADMIN);
  const p = await api<{ id: string }>('POST', '/products', adminToken, {
    name: NAME, sku: SKU, unit: 'ใบ', costPrice: 20, basePrice: 59, priceLevel1: 59,
    images: [{ dataUrl: `data:image/png;base64,${PNG}`, thumbDataUrl: `data:image/png;base64,${PNG}`, name: 'p.png', isCover: true }],
  });
  await api('POST', '/inventory/adjust', adminToken, { productId: p.id, type: 'ADD', amount: 10, reason: 'ปรับยอดเริ่มต้น' });
  await api('PUT', '/online-shop/config', adminToken, { enabled: true });
  await api('PUT', '/online-shop/card-layout', adminToken, { layout: {} });
});

test.afterAll(async () => {
  await api('PUT', '/online-shop/card-layout', adminToken, { layout: {} }).catch(() => undefined);
});

test('the shop card is unchanged until the owner changes it: 2 per row, square photo, no SKU', async ({ browser }) => {
  const page = await shopPhone(browser);
  await page.goto(`/shop/products?q=${encodeURIComponent(SKU)}`);
  await expect(shopCard(page)).toBeVisible();
  await expect(shopCard(page).getByTestId('shop-sku')).toHaveCount(0);
  await expect(shopCard(page).getByTestId('shop-fav')).toBeVisible();
  const box = await shopCard(page).getByTestId('shop-photo-frame').boundingBox();
  expect(Math.abs(box!.width - box!.height)).toBeLessThan(2);
  await page.context().close();
});

test('owner page: menu, keyboard, live preview, Ctrl+S saves; the shop follows; reset to default', async ({ page, browser }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/dashboard');
  // in the sidebar under งานขาย & ลูกค้า, right after ออเดอร์ออนไลน์
  const nav = page.locator('[data-slot="sidebar"]').last();
  const link = nav.getByRole('link', { name: 'การ์ดสินค้าร้านออนไลน์' });
  if (!(await link.isVisible())) await nav.getByRole('button', { name: 'งานขาย & ลูกค้า' }).click();
  await link.click();
  await expect(page).toHaveURL(/\/online-shop-cards$/);
  await expect(page.getByRole('heading', { name: 'การ์ดสินค้าร้านออนไลน์', level: 1 })).toBeVisible();
  await expect(page.getByText('บันทึกแล้ว')).toBeVisible();
  await expect(page.getByTestId('card-save')).toBeDisabled();

  // preview shows real products; search finds this spec's product
  const preview = page.getByTestId('card-preview');
  await page.getByLabel('ค้นหาสินค้าที่จะดูตัวอย่าง').fill(SKU);
  await page.getByLabel('ค้นหาสินค้าที่จะดูตัวอย่าง').press('Enter');
  await expect(preview.getByTestId('shop-product')).toHaveCount(1);
  const pcard = preview.getByTestId('shop-product').first();
  await expect(pcard).toContainText(NAME);
  await expect(pcard.getByTestId('shop-sku')).toHaveCount(0);

  // keyboard: arrow keys pick a choice, Enter moves to the next setting (never saves)
  await page.getByTestId('card-columns').getByText('2 ใบ').click();
  await page.keyboard.press('ArrowRight'); // 3 ใบ
  await expect(page.getByTestId('card-columns').locator('input:checked')).toHaveCount(1);
  await expect(page.getByTestId('card-columns').getByText('3 ใบ').locator('input')).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('card-showImage')).toBeFocused();
  await expect(page.getByText('ยังไม่ได้บันทึก')).toBeVisible();

  await page.getByTestId('card-showSku').check();
  await page.getByTestId('card-skuSize').getByText('ใหญ่', { exact: true }).click();
  await page.getByTestId('card-imageSize').getByText('สูง (3:4)').click();
  await page.getByTestId('card-showFavorite').uncheck();
  await expect(pcard.getByTestId('shop-sku')).toHaveText(SKU);
  await expect(pcard.getByTestId('shop-fav')).toHaveCount(0);
  // units and quantity are chosen in the order sheet, never on the card
  await expect(pcard.getByRole('button', { name: 'ลดจำนวน' })).toHaveCount(0);
  await expect(page.getByTestId('card-sheet-note')).toBeVisible();
  const tall = await pcard.getByTestId('shop-photo-frame').boundingBox();
  expect(tall!.height / tall!.width).toBeGreaterThan(1.3);

  await page.keyboard.press('Control+s');
  await expect(page.getByText('บันทึกแล้ว')).toBeVisible();
  const saved = await api<{ layout: Record<string, unknown> }>('GET', '/online-shop/card-layout', adminToken);
  expect(saved.layout).toMatchObject({ columns: 3, showSku: true, skuSize: 'lg', imageSize: 'large', showFavorite: false });

  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page)).toEqual([]);
    expect(await spacingIssues(page, 'main')).toEqual([]);
  }

  // the customer's shop follows the saved layout
  const shop = await shopPhone(browser);
  await shop.goto(`/shop/products?q=${encodeURIComponent(SKU)}`);
  await expect(shopCard(shop).getByTestId('shop-sku')).toHaveText(SKU);
  await expect(shopCard(shop).getByTestId('shop-fav')).toHaveCount(0);
  await expect(shopCard(shop).getByRole('button', { name: 'ลดจำนวน' })).toHaveCount(0);
  const cols = await shop.getByTestId('shop-grid').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  expect(cols).toBe(3);
  // nothing in a narrow card runs past its edge (the price's "/ ใบ" wraps to the next line instead)
  const clipped = await shop.getByTestId('shop-product').evaluateAll((cards) =>
    cards.flatMap((c) => {
      const edge = c.getBoundingClientRect().right;
      return Array.from(c.querySelectorAll<HTMLElement>('h3, p, span, button'))
        .filter((el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > edge + 0.5)
        .map((el) => `${c.getAttribute('data-name')}: ${(el.textContent || '').trim().slice(0, 20)}`);
    }),
  );
  expect(clipped).toEqual([]);
  expect(await horizontalOverflow(shop)).toEqual([]);
  await shopAddToCart(shop, shopCard(shop));
  await expect(shop.getByTestId('shop-cart-count')).toHaveText('1');
  await shop.context().close();

  // คืนค่าเริ่มต้น asks first, then needs บันทึก
  await page.getByRole('button', { name: 'คืนค่าเริ่มต้น' }).click();
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'คืนค่าเริ่มต้น' }).click();
  await expect(page.getByText('ยังไม่ได้บันทึก')).toBeVisible();
  await page.getByTestId('card-save').click();
  await expect(page.getByText('บันทึกแล้ว')).toBeVisible();
  expect((await api<{ layout: Record<string, unknown> }>('GET', '/online-shop/card-layout', adminToken)).layout).toMatchObject({ columns: 2, showSku: false, showFavorite: true });
});

test('a cashier (no MANAGE_SETTINGS) does not get the page', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await uiLogin(page, CASHIER.username, CASHIER.password, { start: 'stay' });
  await page.goto('/online-shop-cards');
  await expect(page.getByTestId('card-editor')).toHaveCount(0);
  await ctx.close();
});
