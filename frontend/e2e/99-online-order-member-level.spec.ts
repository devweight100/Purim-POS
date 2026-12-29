import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, cartItems, uiLogin } from './helpers';

/**
 * Owner 2026-12-29 (docs/online-order-member-level.md): "ระดับราคาที่ตั้งไว้ก็ไม่ทำงานตอนลูกค้าสั่งออนไลน์ พอมาเปิดบิล
 * หน้า pos ระดับราคาก็ยังไม่ทำงานเหมือนกัน". An order is priced at the level its LINE account had when ordering;
 * linked later / member chosen by staff / level changed = it stayed at retail, and the POS opened it at those
 * prices. The order window now shows the order's level and offers "คิดราคาสมาชิกใหม่"; the POS asks when opening.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const SKU = `LVL-${TAG}`;
let A = '';
let memberId = '';
let productId = '';

async function retailOrderOfMember(qty: number) {
  // keyed without a member (ราคา 1), then the member chosen keeping the prices (as the order window saves)
  const o = await api<{ id: string; orderNo: string }>('POST', '/online-shop/backoffice-orders', A, {
    contactName: `ลูกค้าระดับ ${TAG}`, fulfillment: 'PICKUP', deliveryFee: 0, items: [{ productId, unitId: null, quantity: qty }],
  });
  await api('PATCH', `/online-shop/orders/${o.id}`, A, { customerId: memberId, usePriceLevel: false });
  await api('POST', `/online-shop/orders/${o.id}/release`, A).catch(() => undefined);
  const d = await api<{ priceLevel: number; customer: { priceLevel: number }; items: { unitPrice: number }[] }>('GET', `/online-shop/orders/${o.id}`, A);
  expect([d.priceLevel, d.customer.priceLevel, d.items[0].unitPrice]).toEqual([1, 2, 120]);
  return o;
}

test.beforeAll(async () => {
  A = await apiLogin(ADMIN);
  productId = (await api<{ id: string }>('POST', '/products', A, { sku: SKU, name: `กาวระดับราคา ${TAG}`, unit: 'หลอด', basePrice: 120, priceLevel1: 120, priceLevel2: 95, costPrice: 60 })).id;
  await api('POST', '/inventory/adjust', A, { productId, type: 'ADD', amount: 50, reason: 'ปรับยอดเริ่มต้น' });
  memberId = (await api<{ id: string }>('POST', '/customers', A, { name: `สมาชิกระดับ 2 ${TAG}`, phone: `08${TAG}773`, priceLevel: 2 })).id;
});

test('order window: the order level is shown; "คิดราคาสมาชิกใหม่" re-prices at the member level', async ({ page }) => {
  const o = await retailOrderOfMember(2);
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto(`/online-orders?id=${o.id}`);
  const win = page.getByTestId('online-order-detail');
  await expect(win.getByTestId('order-level')).toContainText('ราคาของออเดอร์');
  const bar = win.getByTestId('member-level-mismatch');
  await expect(bar).toContainText('สมาชิกตอนนี้เป็นราคาระดับ 2');
  await bar.getByRole('button', { name: 'คิดราคาสมาชิกใหม่' }).click();
  await expect(page.getByText('คิดราคาใหม่เป็นราคาสมาชิกแล้ว')).toBeVisible();
  await expect(bar).toHaveCount(0);
  const d = await api<{ priceLevel: number; totalAmount: number; items: { unitPrice: number }[] }>('GET', `/online-shop/orders/${o.id}`, A);
  expect([d.priceLevel, d.items[0].unitPrice, d.totalAmount]).toEqual([2, 95, 190]);
  await api('POST', `/online-shop/orders/${o.id}/reject`, A, { reason: 'ทดสอบ' });
});

test('POS "เปิดบิล": asks to use the member price; yes = the cart at ราคา 2, no = the order prices', async ({ page }) => {
  const yes = await retailOrderOfMember(3);
  const no = await retailOrderOfMember(1);
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  await page.reload();
  const skip = page.getByRole('button', { name: 'ข้ามการเปิดกะ' });
  await skip.waitFor({ timeout: 5000 }).then(() => skip.click(), () => undefined);
  const openOrder = async (orderNo: string) => {
    await page.getByTestId('pos-held-btn').click();
    const sheet = page.getByRole('dialog').filter({ hasText: 'ออเดอร์ออนไลน์ (LINE) รอชำระ' });
    await sheet.getByTestId('pos-online-order').filter({ hasText: orderNo }).getByRole('button', { name: 'เปิดบิล' }).click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: 'ใช้ราคาสมาชิก?' });
    await expect(ask).toContainText(orderNo);
    return ask;
  };
  // yes
  const ask = await openOrder(yes.orderNo);
  await ask.getByRole('button', { name: /^ใช้ราคา(?!เดิม)/ }).click();
  await expect.poll(async () => (await cartItems(page)).find((i) => i.sku === SKU)).toMatchObject({ quantity: 3, originalPrice: 95 });
  const d = await api<{ priceLevel: number; items: { unitPrice: number }[] }>('GET', `/online-shop/orders/${yes.id}`, A);
  expect([d.priceLevel, d.items[0].unitPrice]).toEqual([2, 95]);
  // no: the order's own prices
  await page.getByRole('button', { name: /ล้างตะกร้า/ }).first().click();
  const confirmClear = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: 'ล้าง' }).getByRole('button', { name: /ยืนยัน|ล้าง/ });
  if (await confirmClear.count()) await confirmClear.first().click();
  await expect.poll(async () => (await cartItems(page)).length).toBe(0);
  const ask2 = await openOrder(no.orderNo);
  await ask2.getByRole('button', { name: 'ใช้ราคาเดิมของออเดอร์' }).click();
  await expect.poll(async () => (await cartItems(page)).find((i) => i.sku === SKU)).toMatchObject({ quantity: 1, originalPrice: 120 });
  for (const o of [yes, no]) await api('POST', `/online-shop/orders/${o.id}/reject`, A, { reason: 'ทดสอบ' }).catch(() => undefined);
});
