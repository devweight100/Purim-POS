import { expect, test, type Browser } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-22 (docs/online-shop-line-note.md): "หน้าเว็บในไลน์ต้องมีให้ใส่โน๊ตได้เวลาเลือกสินค้าแต่ละรายการ".
 * The order sheet and the cart take a note per item; the order page, the staff order screen and the picking slip
 * show it. E2E_SHOTS=<dir> also saves the screens.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAME = `ท่อพีวีซีโน้ต ${TAG}`;
const SKU = `NOTE-${TAG}`;
const SHOTS = process.env.E2E_SHOTS || '';
let admin = '';

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  const p = await api<{ id: string }>('POST', '/products', admin, { name: NAME, sku: SKU, unit: 'เส้น', basePrice: 50, priceLevel1: 50 });
  await api('POST', '/inventory/adjust', admin, { productId: p.id, type: 'ADD', amount: 50, reason: 'ปรับยอดเริ่มต้น' });
  await api('PUT', '/online-shop/config', admin, { enabled: true });
});

async function shopPhone(browser: Browser) {
  const s = await api<{ token: string }>('POST', '/public/shop/session', undefined, { dev: { id: `linenote${TAG}`, name: 'ลูกค้าโน้ต' } });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  await ctx.addInitScript((v) => {
    if (!localStorage.getItem('purim-shop-session')) localStorage.setItem('purim-shop-session', v);
  }, JSON.stringify(s));
  return ctx.newPage();
}

test('LINE shop: note per item in the order sheet and the cart; the order, staff screen and picking slip show it', async ({ browser, page: staffPage }) => {
  const page = await shopPhone(browser);
  await page.goto(`/shop/products?q=${encodeURIComponent(SKU)}`);
  await page.getByTestId('shop-product').filter({ hasText: NAME }).getByTestId('shop-card-cart').click();
  const sheet = page.getByTestId('shop-sheet');
  const sheetNote = sheet.getByTestId('shop-sheet-note');
  await expect(sheetNote).toBeVisible();
  await expect(sheet).toContainText('โน้ตถึงร้าน');
  await sheetNote.fill('ตัดยาว 2 เมตร');
  expect(await horizontalOverflow(page)).toEqual([]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/note-shop-sheet.png` });
  await sheet.getByRole('button', { name: /เพิ่มลงตะกร้า/ }).click();
  await expect(sheet).toBeHidden();

  await page.getByTestId('shop-nav-cart').click();
  const line = page.getByTestId('shop-cart-line').filter({ hasText: NAME });
  const cartNote = line.getByTestId('shop-cart-note');
  await expect(cartNote).toHaveValue('ตัดยาว 2 เมตร');
  // edited in the cart; kept after a reload (the cart lives on the phone)
  await cartNote.fill('ตัดยาว 2 เมตร ขอสีเทา');
  await page.reload();
  await expect(page.getByTestId('shop-cart-line').filter({ hasText: NAME }).getByTestId('shop-cart-note')).toHaveValue('ตัดยาว 2 เมตร ขอสีเทา');
  expect(await horizontalOverflow(page)).toEqual([]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/note-shop-cart.png` });

  await page.getByRole('link', { name: 'สั่งซื้อ' }).click();
  await expect(page.getByText('รับของอย่างไร')).toBeVisible();
  await page.getByLabel('ชื่อผู้สั่ง').fill('คุณโน้ต ทดสอบ');
  await page.getByLabel('เบอร์โทร').fill('081-444-5555');
  await page.getByRole('button', { name: 'ยืนยันสั่งซื้อ' }).click();
  await expect(page.getByText('ส่งออเดอร์แล้ว ✓')).toBeVisible();
  await expect(page.getByTestId('shop-order-line-note')).toHaveText('📝 ตัดยาว 2 เมตร ขอสีเทา');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/note-shop-order.png` });
  const orderId = page.url().split('/shop/orders/')[1].split('?')[0];
  const orderNo = (await page.getByTestId('shop-order-no').textContent())!.trim();
  await page.context().close();

  // staff screen shows it under the item, at every window size
  await uiLogin(staffPage, ADMIN.username, ADMIN.password, { start: 'stay' });
  await staffPage.goto('/online-orders');
  const orderRow = staffPage.getByTestId('online-order-row').filter({ hasText: orderNo });
  await orderRow.focus();
  await staffPage.keyboard.press('Enter');
  await expect(staffPage.getByTestId('online-order-detail')).toContainText(orderNo);
  await expect(staffPage.getByTestId('online-item-line-note')).toHaveText('📝 โน้ตลูกค้า: ตัดยาว 2 เมตร ขอสีเทา');
  for (const size of SIZES) {
    await staffPage.setViewportSize(size);
    expect(await horizontalOverflow(staffPage), `${size.width}x${size.height}`).toEqual([]);
  }
  if (SHOTS) await staffPage.screenshot({ path: `${SHOTS}/note-staff-order.png` });

  // the picking slip prints it (after the shop accepts)
  await api('POST', `/online-shop/orders/${orderId}/accept`, admin, {});
  const slip = await api<{ items: { note?: string }[] }>('POST', `/online-shop/orders/${orderId}/picking-slip`, admin, {});
  expect(slip.items[0].note).toBe('หมายเหตุ: ตัดยาว 2 เมตร ขอสีเทา');
});
