import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, scan, uiLogin, cartItems } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * เช็คของ: type the count, tick = full count (owner 2026-12-22, docs/picking-check-count.md):
 * "หน้าเช็คของ ต้องสามารถคีย์จำนวนเองได้ เพราะบางทียิงเกิน บางทียิงไม่ได้เพราะสินค้าชิ้นใหญ่ แล้วเวลาติ๊กถูกหน้ารายการเอง ก็ให้ขึ้นจำนวนว่าครบด้วย"
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString(36).slice(-5);
const num = String(Date.now()).slice(-7);
const SMALL = { name: `ข้อต่อเช็คจำนวน ${TAG}`, barcode: `886${num}1`, price: 15 };
const BIG = { name: `ถังน้ำใหญ่เช็คจำนวน ${TAG}`, barcode: `886${num}2`, price: 900 };

test.beforeAll(async () => {
  const A = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  for (const p of [SMALL, BIG]) {
    const r = await api<{ id: string }>('POST', '/products', A, { name: p.name, barcodes: [p.barcode], unit: 'ชิ้น', basePrice: p.price, priceLevel1: p.price, costPrice: 1 });
    await api('POST', '/inventory/adjust', A, { productId: r.id, type: 'ADD', amount: 50, reason: 'e2e เช็คจำนวน' });
  }
});

async function ensureShift(page: Page) {
  const dlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await dlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor();
  if (await dlg.isVisible()) {
    await dlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true }).fill('500');
    await dlg.getByRole('button', { name: 'ตกลง' }).click();
    await expect(dlg).toBeHidden();
  }
}

test('POS เช็คของ: − takes back one scan too many, F2 types the count, a tick shows the full count, untick gives it back', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('pos_screen_mode', 'list_view'));
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  await page.reload();
  await ensureShift(page);
  for (let i = 0; i < 3; i++) await scan(page, SMALL.barcode);
  await scan(page, BIG.barcode);
  await scan(page, BIG.barcode);
  await expect.poll(async () => (await cartItems(page)).map((i) => [i.name, i.quantity])).toEqual([[SMALL.name, 3], [BIG.name, 2]]);

  await page.keyboard.press('F6');
  const dlg = page.getByTestId('picking-check-dialog');
  const box = page.getByTestId('picking-check-scan');
  await expect(box).toBeFocused();
  const rows = dlg.getByTestId('picking-check-line');
  const count = (i: number) => rows.nth(i).getByTestId('picking-check-count');
  const state = (i: number) => rows.nth(i).getByTestId('picking-check-state');
  const progress = page.getByTestId('picking-check-progress');

  // scanned once too many: red notice, − on the selected line takes one back
  for (let i = 0; i < 4; i++) {
    await page.keyboard.type(SMALL.barcode, { delay: 5 });
    await page.keyboard.press('Enter');
  }
  await expect(count(0)).toHaveValue('4');
  await expect(state(0)).toHaveText('เกิน');
  await expect(page.getByTestId('picking-check-over')).toBeVisible();
  await page.keyboard.press('Escape'); // closes only the notice
  await expect(dlg).toBeVisible();
  await page.keyboard.press('-');
  await expect(count(0)).toHaveValue('3');
  await expect(state(0)).toHaveText('ครบ');
  await expect(rows.nth(0).getByTestId('picking-check-tick')).toBeChecked();
  await expect(progress).toHaveText('ครบ 1/2 รายการ');
  // + adds one back (and − again)
  await page.keyboard.press('+');
  await expect(count(0)).toHaveValue('4');
  await page.keyboard.press('Escape');
  await page.keyboard.press('-');
  await expect(count(0)).toHaveValue('3');

  // the big one cannot be scanned: ↓ selects it, F2 types its count, Enter goes back to the scan box
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('F2');
  await expect(count(1)).toBeFocused();
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await expect(box).toBeFocused();
  await expect(count(1)).toHaveValue('1');
  await expect(state(1)).toHaveText('ยังไม่ครบ');
  await expect(rows.nth(1)).toContainText('/2 ชิ้น');

  // Space ticks it: the count shows the full quantity, ครบ (ติ๊ก), every line done
  await page.keyboard.press(' ');
  await expect(count(1)).toHaveValue('2');
  await expect(state(1)).toHaveText('ครบ (ติ๊ก)');
  await expect(progress).toHaveText('ครบ 2/2 รายการ');
  await expect(page.getByTestId('picking-check-complete')).toBeVisible();
  // untick: back to the count from before the tick
  await page.keyboard.press('Escape'); // the notice
  await page.keyboard.press(' ');
  await expect(count(1)).toHaveValue('1');
  await expect(progress).toHaveText('ครบ 1/2 รายการ');
  // click the checkbox: full again
  await rows.nth(1).getByTestId('picking-check-tick').click();
  await expect(count(1)).toHaveValue('2');
  await expect(page.getByTestId('picking-check-complete')).toBeVisible();
  await expect(box).toBeFocused(); // back in the scan box: Esc closes only the notice
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('picking-check-complete')).toBeHidden();
  // a line ครบ by scans: clicking its box keeps the scans
  await rows.nth(0).getByTestId('picking-check-tick').click();
  await expect(count(0)).toHaveValue('3');
  await expect(box).toBeFocused();

  // typed with the mouse: Esc in the box puts the old count back and does not close the window
  await count(0).click();
  await page.keyboard.type('9');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeVisible();
  await expect(count(0)).toHaveValue('3');
  await expect(box).toBeFocused();

  // the cart is never changed by the check
  expect((await cartItems(page)).map((i) => i.quantity)).toEqual([3, 2]);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect({ size, overflow: await horizontalOverflow(page) }).toEqual({ size, overflow: [] });
  }
});
