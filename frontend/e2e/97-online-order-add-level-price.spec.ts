import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';

/**
 * Owner 2026-12-29 (docs/online-order-add-level-price.md): "ลูกค้าสั่งออนไลน์มาพอมาแก้ไขบิลเพิ่มสินค้าในหน้าหลังบ้าน
 * ราคาสินค้ากลายเป็นราคาปลีก ไม่ได้ยึดกับระดับราคาของสมาชิกคนที่สั่ง". In the order window, "แก้ไขรายการ" → "เพิ่มสินค้า"
 * priced the new line at ราคา 1 (retail). It now uses the order's price level (the member's), for the base unit and packs.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const ADDED = `ปูนเพิ่มในบิล ${TAG}`;
const FIRST = `ทรายในบิล ${TAG}`;
let A = '';
let orderId = '';
let addedId = '';

test.beforeAll(async () => {
  A = await apiLogin(ADMIN);
  addedId = (await api<{ id: string }>('POST', '/products', A, {
    name: ADDED, unit: 'ถุง', basePrice: 200, priceLevel1: 200, priceLevel2: 180, costPrice: 120,
    packagingUnits: [{ name: 'แพค', qtyPerPrev: 10, priceLevel1: 1900, priceLevel2: 1700 }],
  })).id;
  const first = await api<{ id: string }>('POST', '/products', A, { name: FIRST, unit: 'ถุง', basePrice: 50, priceLevel1: 50, priceLevel2: 45, costPrice: 30 });
  const member = await api<{ id: string }>('POST', '/customers', A, { name: `สมาชิกราคา 2 ${TAG}`, phone: `08${TAG}771`, priceLevel: 2 });
  const o = await api<{ id: string }>('POST', '/online-shop/backoffice-orders', A, {
    customerId: member.id, contactName: `สมาชิกราคา 2 ${TAG}`, fulfillment: 'PICKUP', deliveryFee: 0,
    items: [{ productId: first.id, unitId: null, quantity: 1 }],
  });
  orderId = o.id;
  const d = await api<{ priceLevel: number; items: { unitPrice: number }[] }>('GET', `/online-shop/orders/${orderId}`, A);
  expect(d.priceLevel).toBe(2);
  expect(d.items[0].unitPrice).toBe(45);
});

test('member order (ราคา 2): "เพิ่มสินค้า" prices the base unit and the pack at ราคา 2, saved as shown', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto(`/online-orders?id=${orderId}`);
  const win = page.getByTestId('online-order-detail');
  await expect(win).toContainText(FIRST);
  await win.getByRole('button', { name: 'แก้ไขรายการ' }).click();
  await win.getByRole('button', { name: 'เพิ่มสินค้า' }).click();
  const picker = page.getByRole('dialog').filter({ hasText: 'เพิ่มสินค้าในออเดอร์' });
  await picker.getByLabel('ค้นหาสินค้า').fill(ADDED);
  // the unit buttons show the member's prices (were ฿200.00 / ฿1,900.00)
  await expect(picker.getByRole('button', { name: /^ถุง ฿180\.00$/ })).toBeVisible();
  await expect(picker.getByRole('button', { name: /^แพค ฿1,700\.00$/ })).toBeVisible();
  await picker.getByRole('button', { name: /^ถุง / }).click();
  await win.getByRole('button', { name: 'เพิ่มสินค้า' }).click();
  await picker.getByLabel('ค้นหาสินค้า').fill(ADDED);
  await picker.getByRole('button', { name: /^แพค / }).click();
  await expect(win.getByLabel(`ราคา ${ADDED}`)).toHaveCount(2);
  await expect(win.getByLabel(`ราคา ${ADDED}`).nth(0)).toHaveValue('180');
  await expect(win.getByLabel(`ราคา ${ADDED}`).nth(1)).toHaveValue('1700');
  await win.getByRole('button', { name: /^บันทึก/ }).click();
  await expect(page.getByText('บันทึกแล้ว')).toBeVisible();
  const d = await api<{ priceLevel: number; items: { productId: string; unitName: string; unitPrice: number }[] }>('GET', `/online-shop/orders/${orderId}`, A);
  expect(d.priceLevel).toBe(2);
  expect(d.items.filter((i) => i.productId === addedId).map((i) => [i.unitName, i.unitPrice])).toEqual([['ถุง', 180], ['แพค', 1700]]);
});
