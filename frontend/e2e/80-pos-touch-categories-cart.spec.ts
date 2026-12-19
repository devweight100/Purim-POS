import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-19 (docs/pos-touch-categories-cart.md):
 * - touch POS: the categories wrapped onto two rows -> one row + "หมวดหมู่ทั้งหมด (N)" picker;
 * - phone: the cart was at the very bottom of the page -> a floating cart button opens it from anywhere.
 * E2E_SHOTS=<dir> also saves the screens.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const CATS = ['เครื่องมือช่าง', 'สีและอุปกรณ์ทาสี', 'ไฟฟ้าและสายไฟ', 'ประปา', 'ของเล่นเด็ก', 'ตุ๊กตา', 'รถของเล่น', 'เครื่องเขียน', 'อุปกรณ์ทำความสะอาด', 'ปูนและวัสดุก่อสร้าง', 'กาวและเทป', 'ตะปูและน็อต', 'อุปกรณ์สวน', 'เครื่องครัว', 'พลาสติก', 'กุญแจ', 'หลอดไฟ LED', 'ท่อ PVC', 'ไม้และแผ่นไม้', 'อุปกรณ์ความปลอดภัย', 'ของใช้ในบ้าน', 'แบตเตอรี่', 'บันได', 'ล้อและลูกล้อ'].map((n) => `${n} ${TAG}`);
const DOLL = CATS[5];
const DOLL_PRODUCT = `ตุ๊กตาหมีขาว ${TAG}`;
const SHOTS = process.env.E2E_SHOTS || '';
let admin = '';

async function ensureShift(page: Page) {
  const dlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await dlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).or(page.getByTestId('pos-start-dialog')).first().waitFor();
  if (await dlg.isVisible()) {
    const total = dlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true });
    await total.fill('500');
    await total.press('Enter');
    await expect(dlg).toBeHidden();
  }
}

async function touchPos(browser: Browser, viewport: { width: number; height: number }, mobile = false) {
  const ctx = await browser.newContext({
    viewport, locale: 'th-TH', timezoneId: 'Asia/Bangkok',
    ...(mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('pos_screen_mode', 'touch'));
  await uiLogin(page, CASHIER.username, CASHIER.password);
  if (!/\/pos/.test(page.url())) await page.goto('/pos');
  await ensureShift(page);
  await expect(page.getByTestId('pos-product-card').first()).toBeVisible();
  return { ctx, page };
}

async function settle(page: Page) {
  await horizontalOverflow(page); // waits for the layout to rest
  await page.waitForTimeout(250);
}

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
  const ids: string[] = [];
  for (const name of CATS) ids.push((await api<{ id: string }>('POST', '/categories', admin, { name })).id);
  await api('POST', '/products', admin, { name: DOLL_PRODUCT, unit: 'ตัว', basePrice: 199, priceLevel1: 199, categoryId: ids[5] });
});

test('touch POS: categories on one row at the 3 sizes; the picker lists every category (search, keys, tap)', async ({ browser }) => {
  const { ctx, page } = await touchPos(browser, SIZES[0]);
  try {
    const bar = page.getByTestId('pos-category-bar');
    const more = page.getByTestId('pos-category-more');
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await settle(page);
      expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
      const box = (await bar.boundingBox())!;
      expect(box.height, `one row at ${size.width}`).toBeLessThan(56);
      await expect(more, `${size.width}`).toBeInViewport();
      await expect(more).toContainText(/หมวดหมู่ทั้งหมด \(\d+\)/);
      // every chip on the row is whole (nothing cut off at the right)
      const cut = await bar.evaluate((el) => {
        const right = el.getBoundingClientRect().right + 0.5;
        return Array.from(el.querySelectorAll('button')).filter((b) => b.getBoundingClientRect().right > right).length;
      });
      expect(cut, `chips cut off at ${size.width}`).toBe(0);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/touch-${size.width}x${size.height}.png` });
    }
    await page.setViewportSize(SIZES[0]);
    await settle(page);

    // picker: every category, type to search, Enter picks the first
    await more.click();
    const picker = page.getByTestId('pos-category-picker');
    await expect(picker).toBeVisible();
    for (const name of CATS) await expect(picker.getByRole('button', { name: new RegExp(name) })).toHaveCount(1);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/picker-1366x768.png` });
    await picker.getByLabel('ค้นหาหมวดหมู่').fill(`ตุ๊กตา ${TAG}`);
    await expect(picker.getByTestId('pos-category-tile')).toHaveCount(1);
    await expect(picker.getByTestId('pos-category-tile')).toContainText('1 รายการ');
    await page.keyboard.press('Enter');
    await expect(picker).toBeHidden();
    // the chosen category is not on the row: the picker button shows it, pressed
    await expect(more).toHaveAttribute('aria-pressed', 'true');
    await expect(more).toContainText(DOLL);
    await expect(page.getByTestId('pos-product-card')).toHaveCount(1);
    await expect(page.getByTestId('pos-product-card')).toContainText(DOLL_PRODUCT);

    // keyboard: ↓ from the search box to the tiles, → moves, Enter picks; Esc closes without a change
    await more.click();
    await expect(picker).toBeVisible();
    await picker.getByLabel('ค้นหาหมวดหมู่').focus();
    await page.keyboard.press('ArrowDown');
    await expect(picker.getByTestId('pos-category-tile').first()).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(picker.getByTestId('pos-category-tile').nth(1)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(more).toContainText(DOLL);

    // "ทั้งหมด" on the row resets
    await bar.getByRole('button', { name: 'ทั้งหมด', exact: true }).click();
    await expect(bar.getByRole('button', { name: 'ทั้งหมด', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(more).toHaveAttribute('aria-pressed', 'false');
    expect(await page.getByTestId('pos-product-card').count()).toBeGreaterThan(1);

    // a chip on the row filters directly
    const firstChip = bar.getByTestId('pos-category-chip').first();
    await firstChip.click();
    await expect(firstChip).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await ctx.close();
  }
});

test('phone: the floating cart button opens the cart from anywhere; back to the products; no sideways scroll', async ({ browser }) => {
  const { ctx, page } = await touchPos(browser, { width: 390, height: 844 }, true);
  try {
    const fab = page.getByTestId('pos-mobile-cart-fab');
    await expect(fab).toBeInViewport();
    await expect(page.locator('#pos-cart')).toBeHidden();
    expect(await horizontalOverflow(page)).toEqual([]);

    await page.getByTestId('pos-category-more').click();
    const picker = page.getByTestId('pos-category-picker');
    await picker.getByLabel('ค้นหาหมวดหมู่').fill(`ตุ๊กตา ${TAG}`);
    await picker.getByTestId('pos-category-tile').click();
    await page.getByTestId('pos-product-card').first().click();
    await expect(page.getByTestId('pos-mobile-cart-count')).toHaveText('1');
    await expect(fab).toContainText('199.00');
    // the "added" toast is shown above the button, never over it
    // (polled: the toast slides in from below)
    const fabTop = (await fab.boundingBox())!.y;
    await expect.poll(async () => {
      const t = await page.locator('[data-sonner-toast]').last().boundingBox();
      return t ? t.y + t.height : Infinity;
    }).toBeLessThanOrEqual(fabTop);

    // far down the page: the button is still there
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(fab).toBeInViewport();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/phone-fab.png` });

    await fab.click();
    const sheet = page.getByTestId('pos-mobile-cart-sheet');
    await expect(page.locator('#pos-cart')).toBeInViewport();
    await expect(sheet).toContainText(DOLL_PRODUCT);
    await expect(fab).toBeHidden();
    expect(await horizontalOverflow(page)).toEqual([]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/phone-cart.png` });

    // choosing a customer works from the open cart (the dialog is above it)
    await sheet.getByRole('button', { name: 'เลือกลูกค้า' }).click();
    const cust = page.getByRole('dialog').first();
    await expect(cust).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(cust).toBeHidden();
    await expect(page.locator('#pos-cart')).toBeInViewport();

    await page.getByTestId('pos-mobile-cart-back').click();
    await expect(page.locator('#pos-cart')).toBeHidden();
    await expect(fab).toBeInViewport();

    // emptying the cart closes it (next customer starts on the products)
    await fab.click();
    await page.locator('#pos-cart').getByRole('button', { name: /ล้างตะกร้า/ }).click();
    const confirm = page.getByRole('dialog').filter({ hasText: /ล้างตะกร้า|ยืนยัน/ });
    if (await confirm.isVisible().catch(() => false)) await confirm.getByRole('button', { name: /ยืนยัน|ล้าง/ }).last().click();
    await expect(page.locator('#pos-cart')).toBeHidden();
    await expect(page.getByTestId('pos-mobile-cart-count')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});
