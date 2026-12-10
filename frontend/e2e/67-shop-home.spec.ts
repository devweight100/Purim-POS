import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, BACKEND_URL, CASHIER } from './env';
import { api, apiLogin, shopAddToCart, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Online shop home page (owner 2026-12-10, docs/online-shop-home.md), laid out like the owner's reference shop:
 * banner slider and popular search words set on the back-office page หน้าแรกร้านออนไลน์, category circles,
 * product rows, a floating bottom menu, ☰ menu, and the order sheet that opens from any card.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const CAT = `หมวดหน้าแรก ${TAG}`;
const NAME = `ห่วงยางหน้าแรก ${TAG}`;
const WORD = `ห่วงยาง${TAG}`;
let adminToken = '';
let catId = '';
let productId = '';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
/** a real-looking 2:1 picture for the file picker (canvas-made in the page would also do; a file is what the owner uses) */
const BANNER_FILE = path.join(__dirname, '..', 'test-results', `banner-${TAG}.png`);

async function shopPhone(browser: Browser, id = `home${TAG}`) {
  const s = await api<{ token: string; expiresAt: string }>('POST', '/public/shop/session', undefined, { dev: { id, name: 'ลูกค้าหน้าแรก' } });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  await ctx.addInitScript((v) => {
    if (!localStorage.getItem('purim-shop-session')) localStorage.setItem('purim-shop-session', v);
  }, JSON.stringify(s));
  return ctx.newPage();
}

/** customer UI: no sideways page scroll (rows and the slider scroll inside themselves), tap targets >= 44 px */
async function phoneOk(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const small = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('header a, header button, main button, main a, main input, nav[aria-label="เมนูร้าน"] a'))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && el.offsetParent !== null && !el.closest('p') && !el.classList.contains('sr-only');
      })
      .filter((el) => el.getBoundingClientRect().height < 43.5 || el.getBoundingClientRect().width < 43.5)
      .map((el) => `${(el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 24)} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`),
  );
  expect(small).toEqual([]);
}

test.beforeAll(async () => {
  adminToken = await apiLogin(ADMIN);
  catId = (await api<{ id: string }>('POST', '/categories', adminToken, { name: CAT })).id;
  const p = await api<{ id: string }>('POST', '/products', adminToken, {
    name: NAME, unit: 'ชิ้น', costPrice: 50, basePrice: 120, priceLevel1: 120, categoryId: catId,
    packagingUnits: [{ name: 'แพ็ค', qtyPerPrev: 6, priceLevel1: 650 }],
    images: [{ dataUrl: `data:image/png;base64,${PNG}`, thumbDataUrl: `data:image/png;base64,${PNG}`, name: 'p.png', isCover: true }],
  });
  productId = p.id;
  await api('POST', '/inventory/adjust', adminToken, { productId, type: 'ADD', amount: 30, reason: 'ปรับยอดเริ่มต้น' });
  await api('PUT', '/online-shop/config', adminToken, { enabled: true });
  // a 1600 × 900 PNG: the page crops it to 2:1 and saves a 1200 × 600 JPEG
  const { default: sharp } = await import('sharp');
  fs.mkdirSync(path.dirname(BANNER_FILE), { recursive: true });
  fs.writeFileSync(BANNER_FILE, await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#4a9d2f' } }).png().toBuffer());
});

test.afterAll(async () => {
  // leave the shop as other specs expect it: no banners, no words
  const home = await api<{ banners: { id: string }[] }>('GET', '/online-shop/home', adminToken).catch(() => ({ banners: [] }));
  for (const b of home.banners) await api('DELETE', `/online-shop/home/banners/${b.id}`, adminToken).catch(() => undefined);
  await api('PUT', '/online-shop/home/keywords', adminToken, { keywords: [] }).catch(() => undefined);
  fs.rmSync(BANNER_FILE, { force: true });
});

test('API: only MANAGE_SETTINGS may change the home page; checks on pictures, links and limits; hidden banners are not public', async () => {
  const cashier = await apiLogin(CASHIER);
  await expect(api('GET', '/online-shop/home', cashier)).rejects.toThrow(/403/);
  await expect(api('PUT', '/online-shop/home/keywords', cashier, { keywords: ['x'] })).rejects.toThrow(/403/);
  await expect(api('GET', '/online-shop/home')).rejects.toThrow(/401/);

  // pictures: images only; links: to something the shop shows
  await expect(api('POST', '/online-shop/home/banners', adminToken, { dataUrl: 'data:text/html;base64,PGI+', link: { kind: 'none' } })).rejects.toThrow(/400/);
  const jpg = `data:image/png;base64,${PNG}`;
  await expect(api('POST', '/online-shop/home/banners', adminToken, { dataUrl: jpg, link: { kind: 'category', value: '00000000-0000-0000-0000-000000000000' } })).rejects.toThrow(/400/);
  // words: cleaned, duplicates dropped, capped
  const many = Array.from({ length: 20 }, (_, i) => `คำ ${i}`);
  const saved = await api<{ keywords: string[] }>('PUT', '/online-shop/home/keywords', adminToken, { keywords: ['  ปูน   ขาว ', 'ปูน ขาว', '', ...many] });
  expect(saved.keywords[0]).toBe('ปูน ขาว');
  expect(saved.keywords).toHaveLength(12);
  await api('PUT', '/online-shop/home/keywords', adminToken, { keywords: [] });

  // a hidden banner: the owner sees its picture, the public address answers 404 and the shop config leaves it out
  const made = await api<{ banners: { id: string; title: string | null }[] }>('POST', '/online-shop/home/banners', adminToken, { dataUrl: jpg, title: `ซ่อน ${TAG}`, link: { kind: 'search', value: 'ปูน' } });
  const b = made.banners.find((x) => x.title === `ซ่อน ${TAG}`)!;
  await api('PATCH', `/online-shop/home/banners/${b.id}`, adminToken, { isActive: false });
  const shopSession = await api<{ token: string }>('POST', '/public/shop/session', undefined, { dev: { id: `homeapi${TAG}`, name: 'x' } });
  const cfg = await api<{ banners: { id: string }[] }>('GET', '/public/shop/config', shopSession.token);
  expect(cfg.banners.map((x) => x.id)).not.toContain(b.id);
  expect((await fetch(`${BACKEND_URL}/api/public/shop/banners/${b.id}/image`)).status).toBe(404);
  const own = await fetch(`${BACKEND_URL}/api/online-shop/home/banners/${b.id}/image`, { headers: { Authorization: `Bearer ${adminToken}` } });
  expect(own.status).toBe(200);
  expect(own.headers.get('content-type')).toBe('image/png');
  await api('PATCH', `/online-shop/home/banners/${b.id}`, adminToken, { isActive: true });
  const pub = await fetch(`${BACKEND_URL}/api/public/shop/banners/${b.id}/image`);
  expect(pub.status).toBe(200);
  expect(pub.headers.get('cache-control')).toContain('max-age');
  await api('DELETE', `/online-shop/home/banners/${b.id}`, adminToken);

  // one product by id (a banner that opens a product)
  const one = await api<{ item: { id: string; name: string } }>('GET', `/public/shop/products/${productId}`, shopSession.token);
  expect(one.item.name).toBe(NAME);
  await expect(api('GET', '/public/shop/products/00000000-0000-0000-0000-000000000000', shopSession.token)).rejects.toThrow(/404/);
});

test('owner page หน้าแรกร้านออนไลน์: add a banner from a file with a category link, popular words with Enter and Ctrl+S, order and hide', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/dashboard');
  const nav = page.locator('[data-slot="sidebar"]').last();
  // one menu item for both shop look pages (a second one made the sidebar scroll at 1366x768): a tab leads here
  const link = nav.getByRole('link', { name: 'การ์ดสินค้าร้านออนไลน์' });
  if (!(await link.isVisible())) await nav.getByRole('button', { name: 'งานขาย & ลูกค้า' }).click();
  await link.click();
  await expect(page).toHaveURL(/\/online-shop-cards$/);
  await page.getByTestId('shop-settings-tabs').getByRole('link', { name: /หน้าแรกร้าน/ }).click();
  await expect(page).toHaveURL(/\/online-shop-home$/);
  await expect(page.getByRole('heading', { name: 'หน้าแรกร้านออนไลน์', level: 1 })).toBeVisible();
  await expect(page.getByText('ยังไม่มีแบนเนอร์')).toBeVisible();

  // banner: picture, name, link to the category
  await page.getByTestId('banner-add').click();
  const dlg = page.getByTestId('banner-dialog');
  await expect(dlg.getByTestId('banner-save')).toBeDisabled();
  await dlg.getByTestId('banner-file').setInputFiles(BANNER_FILE);
  await expect(dlg.getByRole('img', { name: 'ตัวอย่างแบนเนอร์' })).toBeVisible();
  await dlg.getByTestId('banner-title').fill(`โปรหน้าร้อน ${TAG}`);
  await dlg.getByTestId('banner-link-kind').getByText('หมวดหมู่สินค้า').click();
  await expect(dlg.getByTestId('banner-save')).toBeDisabled(); // a category must be chosen
  await dlg.getByTestId('banner-category').click();
  await page.getByRole('option', { name: CAT }).click();
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page)).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.keyboard.press('Control+s');
  await expect(dlg).toHaveCount(0);
  const row = page.getByTestId('banner-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`โปรหน้าร้อน ${TAG}`);
  await expect(row).toContainText(`หมวด ${CAT}`);
  const stored = await api<{ banners: { id: string; link: { kind: string; value: string } }[] }>('GET', '/online-shop/home', adminToken);
  expect(stored.banners[0].link).toEqual({ kind: 'category', value: catId });
  // the saved picture is a 2:1 JPEG
  const pic = await fetch(`${BACKEND_URL}/api/online-shop/home/banners/${stored.banners[0].id}/image`, { headers: { Authorization: `Bearer ${adminToken}` } });
  expect(pic.headers.get('content-type')).toBe('image/jpeg');
  const { default: sharp } = await import('sharp');
  const meta = await sharp(Buffer.from(await pic.arrayBuffer())).metadata();
  expect([meta.width, meta.height]).toEqual([1200, 600]);

  // a second banner (search link) and the order
  await page.getByTestId('banner-add').click();
  await dlg.getByTestId('banner-file').setInputFiles(BANNER_FILE);
  await dlg.getByTestId('banner-title').fill(`ค้นหา ${TAG}`);
  await dlg.getByTestId('banner-link-kind').getByText('ค้นหาคำ').click();
  await dlg.getByTestId('banner-search').fill(WORD);
  await dlg.getByTestId('banner-save').click();
  await expect(row).toHaveCount(2);
  await row.nth(1).getByRole('button', { name: 'เลื่อนขึ้น' }).click();
  await expect(row.first()).toContainText(`ค้นหา ${TAG}`);
  await row.first().getByRole('button', { name: 'เลื่อนลง' }).click();
  await expect(row.first()).toContainText(`โปรหน้าร้อน ${TAG}`);

  // popular words: Enter adds, duplicates refused, Ctrl+S saves
  const input = page.getByTestId('keyword-input');
  await input.fill(WORD);
  await input.press('Enter');
  await input.fill('ปูน');
  await input.press('Enter');
  await input.fill(WORD);
  await input.press('Enter');
  await expect(page.getByText('มีคำนี้แล้ว')).toBeVisible();
  await expect(page.getByTestId('keyword-list').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('home-keywords').getByText('ยังไม่ได้บันทึก')).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('home-keywords').getByText('บันทึกแล้ว')).toBeVisible();
  expect((await api<{ keywords: string[] }>('GET', '/online-shop/home', adminToken)).keywords).toEqual([WORD, 'ปูน']);

  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    expect(await spacingIssues(page, 'main'), `${size.width}x${size.height}`).toEqual([]);
  }
});

test('customer home: banners lead to the category / search, popular words search, categories, rows, sheet, bottom menu, ☰ menu', async ({ browser }) => {
  const page = await shopPhone(browser);
  await page.goto('/shop');
  await expect(page.getByTestId('shop-home')).toBeVisible();
  const banners = page.getByTestId('shop-banners');
  await expect(banners.getByTestId('shop-banner-link')).toHaveCount(2);
  await expect(banners.getByRole('button', { name: 'ดูโปรโมชันที่ 2' })).toBeVisible();
  await expect(page.getByTestId('shop-keywords').getByRole('link')).toHaveText([WORD, 'ปูน']);
  await expect(page.getByTestId('shop-categories').getByRole('link', { name: new RegExp(CAT) })).toContainText('1 รายการ');
  await expect(page.getByTestId('shop-nav-home')).toHaveAttribute('aria-current', 'page');
  await phoneOk(page);

  // first banner -> that category's product list
  await banners.getByTestId('shop-banner-link').first().click();
  await expect(page).toHaveURL(new RegExp(`/shop/products\\?category=${catId}`));
  await expect(page.getByTestId('shop-category-chips').getByRole('button', { name: CAT })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('shop-product').filter({ hasText: NAME })).toBeVisible();
  await expect(page.getByTestId('shop-nav-products')).toHaveAttribute('aria-current', 'page');

  // a popular word -> search results
  await page.getByTestId('shop-nav-home').click();
  await page.getByTestId('shop-keywords').getByRole('link', { name: WORD }).click();
  await expect(page).toHaveURL(/\/shop\/products\?q=/);
  await expect(page.getByLabel('ค้นหาสินค้า')).toHaveValue(WORD);

  // the header's search button opens the list with the cursor in the search box
  await page.getByTestId('shop-search-link').click();
  await expect(page.getByLabel('ค้นหาสินค้า')).toBeFocused();

  // the home search box
  await page.getByTestId('shop-nav-home').click();
  await expect(page.getByTestId('shop-home')).toBeVisible();
  await page.getByLabel('ค้นหาสินค้า').fill(NAME);
  await page.getByLabel('ค้นหาสินค้า').press('Enter');
  await expect(page).toHaveURL(/\/shop\/products\?q=/);
  const card = page.getByTestId('shop-product').filter({ hasText: NAME });

  // order sheet: two units, quantity, add -> the bottom menu counts it
  await card.getByTestId('shop-card-cart').click();
  const sheet = page.getByTestId('shop-sheet');
  await expect(sheet.getByRole('radiogroup', { name: 'เลือกหน่วย' }).getByRole('radio')).toHaveCount(2);
  await phoneOk(page);
  await page.screenshot({ path: path.join(__dirname, '..', 'test-results', 'shop-home-sheet.png') });
  await sheet.getByRole('button', { name: 'ปิด' }).click();
  await expect(sheet).toHaveCount(0);
  await shopAddToCart(page, card, { unit: /แพ็ค/, qty: 2 });
  await expect(page.getByTestId('shop-cart-count')).toHaveText('1');
  await page.getByTestId('shop-added-note').getByRole('link', { name: 'ดูตะกร้า' }).click();
  await expect(page).toHaveURL(/\/shop\/cart/);
  await expect(page.getByTestId('shop-cart-subtotal')).toHaveText('฿1,300.00');
  await expect(page.getByTestId('shop-nav-cart')).toHaveAttribute('aria-current', 'page');

  // ☰ menu: pages and categories; Esc closes
  await page.getByTestId('shop-nav-home').click();
  await page.getByTestId('shop-menu-button').click();
  const menu = page.getByTestId('shop-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('link', { name: 'ออเดอร์ของฉัน' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.getByTestId('shop-menu-button').click();
  await menu.getByRole('link', { name: new RegExp(CAT) }).click();
  await expect(page).toHaveURL(new RegExp(`category=${catId}`));
  await expect(menu).toHaveCount(0);

  // an old link (before the home page) still opens the list
  await page.goto(`/shop?q=${encodeURIComponent(NAME)}`);
  await expect(page).toHaveURL(/\/shop\/products\?q=/);
  await expect(card).toBeVisible();
  // a banner / link to one product opens its sheet on the home page
  await page.goto(`/shop?product=${productId}`);
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('heading', { name: NAME })).toBeVisible();
  await page.context().close();
});

test('the home page fits the owner\'s 3 window sizes; hidden banners and no words hide those parts', async ({ browser }) => {
  const page = await shopPhone(browser, `homesize${TAG}`);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.goto('/shop');
    await expect(page.getByTestId('shop-banners')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${size.width}x${size.height}`).toBeLessThanOrEqual(0);
    expect(await spacingIssues(page, 'main'), `${size.width}x${size.height}`).toEqual([]);
  }
  const home = await api<{ banners: { id: string }[] }>('GET', '/online-shop/home', adminToken);
  for (const b of home.banners) await api('PATCH', `/online-shop/home/banners/${b.id}`, adminToken, { isActive: false });
  await api('PUT', '/online-shop/home/keywords', adminToken, { keywords: [] });
  await page.goto('/shop');
  await expect(page.getByTestId('shop-categories')).toBeVisible();
  await expect(page.getByTestId('shop-banners')).toHaveCount(0);
  await expect(page.getByTestId('shop-keywords')).toHaveCount(0);
  await page.context().close();
});
