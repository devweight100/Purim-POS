import { expect, test, type Browser } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, pickOption, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-23 (docs/online-shop-photos-home-visibility.md): "ภาพที่แสดงในเว็บขายของไลน์ไม่ชัดเลย … จัดเองได้ไหมว่า
 * ในหน้าแรกจะให้โชว์สินค้าหมวดหมู่ไหน หรือสินค้าเข้าใหม่ … เพิ่มตัวเลือกในรายละเอียดสินค้าด้วยว่าจะแสดงในหน้าเว็บขายหรือไม่".
 * E2E_SHOTS=<dir> also saves the screens.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const CAT = `หมวดหน้าแรก ${TAG}`;
const SHOWN = `กระเบื้องโชว์ ${TAG}`;
const HIDDEN = `กระเบื้องหน้าร้าน ${TAG}`;
const SHOTS = process.env.E2E_SHOTS || '';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let admin = '';
let catId = '';

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  catId = (await api<{ id: string }>('POST', '/categories', admin, { name: CAT })).id;
  for (const name of [SHOWN, HIDDEN]) {
    const photo = `data:image/png;base64,${PNG}`;
    const p = await api<{ id: string }>('POST', '/products', admin, {
      name, unit: 'แผ่น', categoryId: catId, basePrice: 40, priceLevel1: 40,
      images: [{ dataUrl: photo, thumbDataUrl: photo, name: 'p.png', isCover: true }],
    });
    await api('POST', '/inventory/adjust', admin, { productId: p.id, type: 'ADD', amount: 30, reason: 'ปรับยอดเริ่มต้น' });
  }
  await api('PUT', '/online-shop/config', admin, { enabled: true });
});

test.afterAll(async () => {
  await api('PUT', '/online-shop/home/sections', admin, { sections: null });
});

async function shopPhone(browser: Browser) {
  const s = await api<{ token: string }>('POST', '/public/shop/session', undefined, { dev: { id: `homevis${TAG}`, name: 'ลูกค้าหน้าแรก' } });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  await ctx.addInitScript((v) => {
    if (!localStorage.getItem('purim-shop-session')) localStorage.setItem('purim-shop-session', v);
  }, JSON.stringify(s));
  return ctx.newPage();
}

test('product form: "แสดงในหน้าเว็บขาย LINE" (on by default); off = gone from the shop', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/products');
  await page.getByPlaceholder('ค้นหาชื่อ, รหัส, บาร์โค้ด...').fill(HIDDEN);
  const row = page.locator('tr', { hasText: HIDDEN });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: `จัดการสินค้า ${HIDDEN}` }).click();
  await page.getByRole('menuitem', { name: 'แก้ไข' }).click();
  const edit = page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' });
  const box = edit.getByRole('checkbox', { name: /แสดงในหน้าเว็บขาย LINE/ });
  await expect(box).toBeChecked();
  // keyboard: Space toggles it
  await box.focus();
  await page.keyboard.press('Space');
  await expect(box).not.toBeChecked();
  await expect(edit.getByTestId('product-show-online')).toContainText('ยังขายหน้าร้าน (POS) ได้ตามปกติ');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  if (SHOTS) {
    await edit.getByTestId('product-show-online').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/vis-product-form.png` });
  }
  await edit.getByRole('button', { name: 'บันทึกการแก้ไข' }).click();
  await expect(edit).toBeHidden();

  const list = await api<{ items: { name: string }[] }>('GET', `/public/shop/products?categoryId=${catId}`);
  expect(list.items.map((i) => i.name)).toEqual([SHOWN]);
});

test('back office: the owner picks the home categories and where สินค้าใหม่ goes; keyboard + Ctrl+S; no sideways scroll', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/online-shop-home');
  const card = page.getByTestId('home-sections');
  await expect(card.getByTestId('home-cats-auto')).toBeChecked();
  await expect(card.getByTestId('home-newest-bottom')).toBeChecked();
  await card.getByTestId('home-cats-custom').check();
  await expect(card).toContainText('ยังไม่ได้เลือก = ไม่แสดงแถวหมวดหมู่');
  await pickOption(card.getByLabel('เพิ่มหมวดหมู่ในหน้าแรก'), CAT);
  await expect(card.getByTestId('home-cats-list')).toContainText(CAT);
  await card.getByTestId('home-newest-top').check();
  await expect(card).toContainText('ยังไม่ได้บันทึก');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  if (SHOTS) {
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/vis-home-sections.png` });
  }
  // Ctrl+S with the focus inside the card saves the card
  await card.getByTestId('home-newest-top').focus();
  await page.keyboard.press('Control+s');
  await expect(card).toContainText('บันทึกแล้ว');
  const saved = await api<{ homeSections: unknown }>('GET', '/online-shop/home', admin);
  expect(saved.homeSections).toEqual({ categories: [catId], newest: 'top' });
});

test('LINE shop home follows the setting; the hidden product is not there; photos come in two sizes (sharp on phones)', async ({ browser }) => {
  const page = await shopPhone(browser);
  await page.goto('/shop');
  await expect(page.getByTestId('shop-home')).toBeVisible();
  // only the chosen category gets a row; สินค้าใหม่ is a row at the top and the long grid is gone
  const rows = page.getByTestId('shop-category-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('aria-label', CAT);
  await expect(page.getByTestId('shop-newest-row')).toBeVisible();
  await expect(page.getByTestId('shop-newest')).toHaveCount(0);
  await expect(rows.first().getByTestId('shop-product')).toHaveCount(1);
  await expect(rows.first()).toContainText(SHOWN);
  await expect(page.getByText(HIDDEN)).toHaveCount(0);

  // the card offers the 240 px thumbnail and the 900 px photo; on a 2x phone the browser takes the full photo
  const img = rows.first().getByTestId('shop-product').first().locator('img');
  await expect(img).toHaveAttribute('srcset', /240w, .*\?size=full 900w/);
  await expect(img).toHaveAttribute('sizes', 'min(44vw, 13rem)');
  await img.scrollIntoViewIfNeeded();
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).currentSrc)).toContain('size=full');
  expect(await horizontalOverflow(page)).toEqual([]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/vis-shop-home.png` });

  // the search does not find the hidden one either
  await page.goto(`/shop/products?q=${encodeURIComponent(TAG)}`);
  await expect(page.getByTestId('shop-product')).toHaveCount(1);
  await expect(page.getByTestId('shop-product')).toContainText(SHOWN);
  const gridImg = page.getByTestId('shop-product').first().locator('img');
  await expect(gridImg).toHaveAttribute('sizes', /50vw$/);
  await page.context().close();
});
