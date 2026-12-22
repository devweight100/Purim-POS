import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, expectCartQty, scan, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-21 (docs/product-variant-options.md): "สินค้าบางอย่างที่บาร์โค้ดเดียวกันแต่มีหลายสี หรือลาย ต้องให้มีตัวเลือก
 * ... เลือกในหน้าขายออนไลน์ และหน้าขายหน้าบ้าน พอเลือกแล้วให้แสดงลายหรือสีเป็นเหมือนโน๊ตพร้อมจำนวนแต่ละสีหรือลาย
 * ถ้าไม่เลือกคือคละสีคละลาย". E2E_SHOTS=<dir> also saves the screens.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAME = `ลูกบอลหลายสี ${TAG}`;
const SKU = `VAR-${TAG}`;
const SHOTS = process.env.E2E_SHOTS || '';
let admin = '';
let productId = '';

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
  productId = (await api<{ id: string }>('POST', '/products', admin, { name: NAME, sku: SKU, unit: 'ลูก', basePrice: 20, priceLevel1: 20 })).id;
  await api('POST', '/inventory/adjust', admin, { productId, type: 'ADD', amount: 50, reason: 'ปรับยอดเริ่มต้น' });
  await api('PUT', '/online-shop/config', admin, { enabled: true });
});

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

test('back office: "ตัวเลือกสี / ลาย" boxes on the product form (5 to start, Enter = next box, เพิ่มช่อง up to 15, × clears, repeats ignored)', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/products');
  await page.getByLabel(/^ค้นหาสินค้า/).fill(SKU);
  const row = page.locator('[data-row-nav]').filter({ hasText: NAME });
  await expect(row).toHaveCount(1);
  await row.focus();
  await page.keyboard.press('Enter');
  const form = page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' });
  const slots = form.getByTestId('product-variant-slot');
  // owner 2026-12-22: 5 small boxes to start
  await expect(slots).toHaveCount(5);
  await slots.nth(0).fill('แดง');
  await slots.nth(0).press('Enter');
  await expect(slots.nth(1)).toBeFocused();
  // names with commas fill the next boxes
  await page.keyboard.insertText('น้ำเงิน, เขียว');
  await expect(slots.nth(1)).toHaveValue('น้ำเงิน');
  await expect(slots.nth(2)).toHaveValue('เขียว');
  await slots.nth(3).fill('แดง'); // repeat: not counted
  await slots.nth(4).fill('ม่วง');
  await expect(form.getByTestId('product-variant-count')).toHaveText('ใส่แล้ว 4/15');
  // Enter in the last box adds one more box
  await slots.nth(4).press('Enter');
  await expect(slots).toHaveCount(6);
  await expect(slots.nth(5)).toBeFocused();
  // เพิ่มช่อง up to 15, then the button is off
  const add = form.getByTestId('product-variant-add');
  for (let i = 6; i < 15; i++) await add.click();
  await expect(slots).toHaveCount(15);
  await expect(add).toBeDisabled();
  await expect(add).toHaveText(/ครบ 15 ช่องแล้ว/);
  // × clears a box
  await form.getByRole('button', { name: 'ลบตัวเลือก ม่วง' }).click();
  await form.getByRole('button', { name: 'ลบตัวเลือก แดง' }).last().click();
  await expect(form.getByTestId('product-variant-count')).toHaveText('ใส่แล้ว 3/15');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  if (SHOTS) {
    await form.getByTestId('product-variant-options').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/variant-product-form.png` });
  }
  await form.getByRole('button', { name: /^บันทึก/ }).last().click();
  await expect(form).toBeHidden();
  const saved = await api<{ variantOptions: string[] }>('GET', `/products/${productId}`, admin);
  expect(saved.variantOptions).toEqual(['แดง', 'น้ำเงิน', 'เขียว']);
});

test('POS: Shift+F2 picks colours for the line, the note shows on the line and the receipt; rest = คละ', async ({ page }) => {
  await uiLogin(page, CASHIER.username, CASHIER.password);
  if (!/\/pos/.test(page.url())) await page.goto('/pos');
  await ensureShift(page);
  for (let i = 0; i < 3; i++) await scan(page, SKU);
  await expectCartQty(page, SKU, 3);
  // no pick yet = mixed
  const note = page.getByTestId('pos-line-variant-note').first();
  await expect(note).toContainText('คละสี/ลาย');

  await page.keyboard.press('Shift+F2');
  const dlg = page.getByTestId('variant-pick-dialog');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByTestId('variant-pick-row')).toHaveCount(3);
  await dlg.getByRole('button', { name: 'เพิ่ม แดง' }).click();
  await dlg.getByRole('button', { name: 'เพิ่ม แดง' }).click();
  // keyboard: ↓ to น้ำเงิน, + adds one
  await dlg.getByLabel('จำนวน แดง').focus();
  await page.keyboard.press('ArrowDown');
  await expect(dlg.getByLabel('จำนวน น้ำเงิน')).toBeFocused();
  await page.keyboard.press('+');
  await expect(dlg.getByTestId('variant-pick-summary')).toContainText('แดง 2 · น้ำเงิน 1');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/variant-pos-dialog.png` });
  await page.keyboard.press('Enter');
  await expect(dlg).toBeHidden();
  await expect(note).toContainText('แดง 2 · น้ำเงิน 1');
  expect((await page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart')!).state.items[0].variantPicks))).toEqual([
    { name: 'แดง', qty: 2 },
    { name: 'น้ำเงิน', qty: 1 },
  ]);

  // the button opens it too; picking more than the line raises the quantity
  await page.getByTestId('pos-line-variant-button').first().click();
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'เพิ่ม เขียว' }).click();
  await dlg.getByTestId('variant-pick-save').click();
  await expectCartQty(page, SKU, 4);
  await expect(note).toContainText('แดง 2 · น้ำเงิน 1 · เขียว 1');
  // one more scan = one more mixed
  await scan(page, SKU);
  await expectCartQty(page, SKU, 5);
  await expect(note).toContainText('แดง 2 · น้ำเงิน 1 · เขียว 1 · คละ 1');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/variant-pos-line.png` });

  await page.getByRole('button', { name: 'ชำระเงิน' }).click();
  const pay = page.getByRole('dialog');
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).click();
  await pay.getByRole('button', { name: '฿500', exact: true }).click();
  await pay.getByRole('button', { name: 'ยืนยันรับเงินสด' }).click();
  await expect(pay).toContainText('ชำระเงินสำเร็จ!');
  await pay.getByRole('button', { name: 'ดูตัวอย่าง / PDF' }).click();
  const receipt = page.getByRole('dialog').filter({ hasText: 'ตัวอย่างใบเสร็จรับเงิน' });
  await expect(receipt).toBeVisible();
  const text = (await receipt.innerText()).replace(/\s+/g, ' ');
  expect(text).toContain('สี/ลาย: แดง 2 · น้ำเงิน 1 · เขียว 1 · คละ 1');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/variant-receipt.png` });
});

test('POS: a product without options says where to set them', async ({ page }) => {
  const plain = `SKU-PLAIN-${TAG}`;
  await api('POST', '/products', admin, { name: `ของไม่มีสี ${TAG}`, sku: plain, unit: 'ชิ้น', basePrice: 10, priceLevel1: 10, stockQuantity: 5 });
  await uiLogin(page, CASHIER.username, CASHIER.password);
  if (!/\/pos/.test(page.url())) await page.goto('/pos');
  await ensureShift(page);
  await scan(page, plain);
  await expectCartQty(page, plain, 1);
  await expect(page.getByTestId('pos-line-variant-button')).toHaveCount(0);
  await page.keyboard.press('Shift+F2');
  await expect(page.getByText(/ไม่มีตัวเลือกสี\/ลาย \(ตั้งได้ที่หน้าสินค้า\)/)).toBeVisible();
  await expect(page.getByTestId('variant-pick-dialog')).toHaveCount(0);
});

async function shopPhone(browser: Browser) {
  const s = await api<{ token: string }>('POST', '/public/shop/session', undefined, { dev: { id: `variant${TAG}`, name: 'ลูกค้าสี' } });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  await ctx.addInitScript((v) => {
    if (!localStorage.getItem('purim-shop-session')) localStorage.setItem('purim-shop-session', v);
  }, JSON.stringify(s));
  return ctx.newPage();
}

test('LINE shop: pick colours in the order sheet and the cart; the order shows them; staff see them', async ({ browser, page: staffPage }) => {
  const page = await shopPhone(browser);
  await page.goto(`/shop/products?q=${encodeURIComponent(SKU)}`);
  const card = page.getByTestId('shop-product').filter({ hasText: NAME });
  await card.getByTestId('shop-card-cart').click();
  const sheet = page.getByTestId('shop-sheet');
  const picker = sheet.getByTestId('shop-variant-picker');
  await expect(picker).toBeVisible();
  await expect(picker).toContainText('ไม่เลือก = คละสีคละลาย');
  const red = picker.getByTestId('shop-variant-row').filter({ hasText: 'แดง' });
  await red.getByRole('button', { name: 'เพิ่มจำนวน' }).click();
  await red.getByRole('button', { name: 'เพิ่มจำนวน' }).click();
  await expect(picker.getByTestId('shop-variant-summary')).toContainText('แดง 2');
  expect(await horizontalOverflow(page)).toEqual([]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/variant-shop-sheet.png` });
  await sheet.getByRole('button', { name: /เพิ่มลงตะกร้า/ }).click();
  await expect(sheet).toBeHidden();

  await page.getByTestId('shop-nav-cart').click();
  const line = page.getByTestId('shop-cart-line').filter({ hasText: NAME });
  await expect(line.getByTestId('shop-cart-variant-note')).toContainText('แดง 2');
  // the cart can change them: one blue more raises the quantity to 3
  await line.getByTestId('shop-cart-variant-toggle').click();
  await line.getByTestId('shop-variant-row').filter({ hasText: 'น้ำเงิน' }).getByRole('button', { name: 'เพิ่มจำนวน' }).click();
  await line.getByTestId('shop-cart-variant-toggle').click();
  await expect(line.getByTestId('shop-cart-variant-note')).toContainText('แดง 2 · น้ำเงิน 1');
  await expect(page.getByTestId('shop-cart-subtotal')).toHaveText('฿60.00');
  expect(await horizontalOverflow(page)).toEqual([]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/variant-shop-cart.png` });

  await page.getByRole('link', { name: 'สั่งซื้อ' }).click();
  await expect(page.getByText('รับของอย่างไร')).toBeVisible();
  await page.getByLabel('ชื่อผู้สั่ง').fill('คุณสี ทดสอบ');
  await page.getByLabel('เบอร์โทร').fill('081-222-3333');
  await page.getByRole('button', { name: 'ยืนยันสั่งซื้อ' }).click();
  await expect(page.getByText('ส่งออเดอร์แล้ว ✓')).toBeVisible();
  await expect(page.getByTestId('shop-order-variant-note').first()).toContainText('แดง 2 · น้ำเงิน 1');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/variant-shop-order.png` });
  const orderId = page.url().split('/shop/orders/')[1].split('?')[0];
  const orderNo = (await page.getByTestId('shop-order-no').textContent())!.trim();
  await page.context().close();

  const staff = await api<{ items: { variantPicks?: unknown }[] }>('GET', `/online-shop/orders/${orderId}`, admin);
  expect(staff.items[0].variantPicks).toEqual([{ name: 'แดง', qty: 2 }, { name: 'น้ำเงิน', qty: 1 }]);
  // the staff order screen shows the note under the item
  await uiLogin(staffPage, ADMIN.username, ADMIN.password, { start: 'stay' });
  await staffPage.goto('/online-orders');
  const orderRow = staffPage.getByTestId('online-order-row').filter({ hasText: orderNo });
  await orderRow.focus();
  await staffPage.keyboard.press('Enter');
  await expect(staffPage.getByTestId('online-order-detail')).toContainText(orderNo);
  await expect(staffPage.getByTestId('online-item-variant-note').first()).toContainText('แดง 2 · น้ำเงิน 1');
  if (SHOTS) await staffPage.screenshot({ path: `${SHOTS}/variant-staff-order.png` });
});
