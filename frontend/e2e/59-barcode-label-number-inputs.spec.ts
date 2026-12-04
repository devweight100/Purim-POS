import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * /barcode-labels number fields (docs/barcode-label-printing.md, "number fields"): the owner could not
 * clear "2" and type "5" — every keystroke was clamped / replaced by a default. Fields now keep the
 * typed text and commit on blur, Enter (moves to the next field) or a typing pause; preview and the
 * saved layout change only on commit; Esc puts the last value back.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-6);
let productId = '';
const NAME = `ของเล่นรถตักทรายสีเหลืองคันใหญ่พร้อมพลั่ว ${TAG}`;

const sizeLine = (page: Page) => page.getByText(/^ขนาดต่อดวง /);
const savedConfig = (page: Page) =>
  page.evaluate(() => JSON.parse(window.localStorage.getItem('purim_barcode_label_config_v1') || '{}') as Record<string, unknown>);

async function openStudio(page: Page) {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto(`/barcode-labels?productId=${encodeURIComponent(productId)}`);
  await expect(page.getByTestId('barcode-queue-row').first()).toContainText(NAME);
  await page.locator('#barcode-preset-select').selectOption('32x25x3');
  await expect(sizeLine(page)).toContainText('ขนาดต่อดวง 32×25 มม.');
}

test.beforeAll(async () => {
  const token = await apiLogin(ADMIN);
  const p = await api<{ id: string }>('POST', '/products', token, {
    name: NAME,
    sku: `LN${TAG}`,
    barcodes: [`88513${TAG}11`],
    unit: 'ชิ้น',
    costPrice: 50,
    basePrice: 129,
    priceLevel1: 129,
    priceLevel2: 109,
    stockQuantity: 20,
  });
  productId = p.id;
});

test('screenshots while editing a number (LABEL_SHOTS_DIR)', async ({ browser }) => {
  const dir = process.env.LABEL_SHOTS_DIR;
  test.skip(!dir, 'screenshots only on request');
  const tag = process.env.LABEL_SHOTS_TAG || 'after';
  for (const s of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: 2, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
    const page = await ctx.newPage();
    await openStudio(page);
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 12_000 });
    // the owner's case: clear the gap "2" and type "5"; and the width 32 -> 4(5) half way
    const width = page.getByLabel('ความกว้างสติ๊กเกอร์ (มม.)');
    await width.scrollIntoViewIfNeeded();
    await width.click();
    await width.press('ControlOrMeta+a');
    await width.press('Backspace');
    await page.keyboard.type('4', { delay: 90 });
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      el?.closest('section, .rounded-2xl')?.scrollIntoView({ block: 'start' });
    });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${dir}/${tag}-editing-${s.width}x${s.height}.png` });
    // finish typing and commit, then the preview
    await page.keyboard.type('5', { delay: 90 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(700);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByText(/^ขนาดต่อดวง /).scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${dir}/${tag}-preview-${s.width}x${s.height}.png` });
    await ctx.close();
  }
});

test('clear a field and type a new value: "2" -> "5" (gap) and 32 -> 45 (width), committed on Enter', async ({ page }) => {
  await openStudio(page);
  const gap = page.getByLabel('ระยะห่างระหว่างดวง (มม.)');
  await gap.click();
  await expect(gap).toHaveValue('2');
  await gap.press('ControlOrMeta+a');
  await gap.press('Backspace');
  await expect(gap).toHaveValue(''); // stays empty while editing (used to snap back to 0)
  await page.waitForTimeout(700); // a pause does not refill it either
  await expect(gap).toHaveValue('');
  await page.keyboard.type('5', { delay: 90 });
  await page.keyboard.press('Enter');
  await expect(gap).toHaveValue('5');
  await expect(page.getByLabel('ขอบด้านในดวง (มม.)')).toBeFocused(); // Enter moves to the next field
  await expect(sizeLine(page)).toContainText('หน้ากว้างรวม 106 มม.');
  expect((await savedConfig(page)).gapMm).toBe(5);

  const width = page.getByLabel('ความกว้างสติ๊กเกอร์ (มม.)');
  await width.click();
  await width.press('ControlOrMeta+a');
  await page.keyboard.type('4', { delay: 90 });
  // "4" is below the minimum (20): kept as typed, neither clamped nor sent to the preview
  await page.waitForTimeout(800);
  await expect(width).toHaveValue('4');
  await expect(sizeLine(page)).toContainText('ขนาดต่อดวง 32×25 มม.');
  expect((await savedConfig(page)).widthMm).toBe(32);
  await page.keyboard.type('5', { delay: 90 });
  await page.keyboard.press('Enter');
  await expect(width).toHaveValue('45');
  await expect(page.getByLabel('ความสูงสติ๊กเกอร์ (มม.)')).toBeFocused();
  await expect(sizeLine(page)).toContainText('ขนาดต่อดวง 45×25 มม.');
  expect((await savedConfig(page)).widthMm).toBe(45);
});

test('preview changes only on commit; a typing pause commits a valid value; clamp on blur; Esc reverts', async ({ page }) => {
  await openStudio(page);
  const height = page.getByLabel('ความสูงสติ๊กเกอร์ (มม.)');
  await height.click();
  await height.press('ControlOrMeta+a');
  await page.keyboard.type('30', { delay: 90 });
  // right after typing: not yet committed
  await expect(sizeLine(page)).toContainText('ขนาดต่อดวง 32×25 มม.');
  // after the ~500 ms pause a valid value is committed while the field keeps focus and text
  await expect(sizeLine(page)).toContainText('ขนาดต่อดวง 32×30 มม.');
  await expect(height).toBeFocused();
  await expect(height).toHaveValue('30');

  // out of range: clamped when leaving the field, and the clamped value is shown
  await height.press('ControlOrMeta+a');
  await page.keyboard.type('999', { delay: 90 });
  await page.waitForTimeout(700);
  await expect(sizeLine(page)).toContainText('ขนาดต่อดวง 32×30 มม.');
  await page.keyboard.press('Tab');
  await expect(height).toHaveValue('150');
  await expect(sizeLine(page)).toContainText('ขนาดต่อดวง 32×150 มม.');

  // Esc puts the last committed value back
  await height.click();
  await height.press('ControlOrMeta+a');
  await page.keyboard.type('2', { delay: 90 });
  await page.keyboard.press('Escape');
  await expect(height).toHaveValue('150');
  await page.keyboard.press('Tab');
  await expect(sizeLine(page)).toContainText('ขนาดต่อดวง 32×150 มม.');

  // decimals: "1." stays while typing the bar width
  const bar = page.getByLabel('ความกว้างแท่งบาร์โค้ด');
  await bar.click();
  await bar.press('ControlOrMeta+a');
  await page.keyboard.type('1.', { delay: 90 });
  await page.waitForTimeout(700);
  await expect(bar).toHaveValue('1.');
  await page.keyboard.type('3', { delay: 90 });
  await page.keyboard.press('Enter');
  await expect(bar).toHaveValue('1.3');
  expect((await savedConfig(page)).barcodeBarWidth).toBe(1.3);
});

test('copies in the queue can be cleared and retyped; every number field is a draft field', async ({ page }) => {
  await openStudio(page);
  const copies = page.getByLabel(`จำนวนดวง ${NAME}`);
  await copies.click();
  await copies.press('ControlOrMeta+a');
  await copies.press('Backspace');
  await expect(copies).toHaveValue(''); // used to snap back to 1
  await page.keyboard.type('12', { delay: 90 });
  await page.keyboard.press('Enter');
  await expect(copies).toHaveValue('12');
  await expect(page.getByTestId('barcode-print-panel-btn')).toContainText('12 ดวง');
  await copies.click();
  await copies.press('ControlOrMeta+a');
  await page.keyboard.type('0', { delay: 90 });
  await copies.blur();
  await expect(copies).toHaveValue('1');

  // no number field on the page is a browser number input any more (they clamp per keystroke)
  expect(await page.locator('main input[type="number"]').count()).toBe(0);
  for (const label of ['ขนาดตัวอักษรชื่อสินค้า', 'ขนาดตัวอักษรราคาปลีก', 'ขนาดตัวอักษรราคาส่ง', 'ความสูงแท่งบาร์โค้ด', 'ขนาดตัวเลขใต้บาร์โค้ด']) {
    const f = page.getByLabel(label);
    await f.scrollIntoViewIfNeeded();
    await f.click();
    await f.press('ControlOrMeta+a');
    await f.press('Backspace');
    await expect(f, label).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(f, label).not.toHaveValue('');
  }
  expect(await horizontalOverflow(page)).toEqual([]);
});
