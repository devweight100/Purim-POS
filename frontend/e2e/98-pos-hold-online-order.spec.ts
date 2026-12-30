import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, cartItems, expectCartQty, scan, uiLogin } from './helpers';

/**
 * Owner 2026-12-29 (docs/pos-hold-online-order.md): "เวลาเรียกบิลออนไลน์มาเปิดหน้า POS พอแก้ไขรายการแล้วกดพักบิล
 * กลายเป็นเพิ่มมาอีกบิลนึงไม่ได้บันทึกทับอันเก่า". Holding a cart opened from an online order kept it as a second,
 * local held bill while the order (listed under บิลพัก → ออเดอร์ออนไลน์) stayed unchanged. Holding now saves the
 * edits back to that order, at the cart's prices, and adds no local held bill.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const FIRST = `HOLD-A-${TAG}`;
const ADDED = `HOLD-B-${TAG}`;
let A = '';
let orderId = '';
let orderNo = '';
let firstId = '';
let addedId = '';

test.beforeAll(async () => {
  A = await apiLogin(ADMIN);
  firstId = (await api<{ id: string }>('POST', '/products', A, { sku: FIRST, name: `สีพักบิล ${TAG}`, unit: 'กระป๋อง', basePrice: 300, priceLevel1: 300, priceLevel2: 270, costPrice: 200 })).id;
  addedId = (await api<{ id: string }>('POST', '/products', A, { sku: ADDED, name: `แปรงพักบิล ${TAG}`, unit: 'อัน', basePrice: 60, priceLevel1: 60, priceLevel2: 50, costPrice: 30 })).id;
  for (const id of [firstId, addedId]) await api('POST', '/inventory/adjust', A, { productId: id, type: 'ADD', amount: 50, reason: 'ปรับยอดเริ่มต้น' });
  const member = await api<{ id: string }>('POST', '/customers', A, { name: `สมาชิกพักบิล ${TAG}`, phone: `08${TAG}772`, priceLevel: 2 });
  const o = await api<{ id: string; orderNo: string }>('POST', '/online-shop/backoffice-orders', A, {
    customerId: member.id, contactName: `สมาชิกพักบิล ${TAG}`, fulfillment: 'PICKUP', deliveryFee: 0,
    items: [{ productId: firstId, unitId: null, quantity: 2, note: 'สีขาวด้าน' }],
  });
  orderId = o.id;
  orderNo = o.orderNo;
});

test('open an online order in the POS, add a line, hold: the order is updated, no second held bill', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  await page.reload();
  // a fresh database has no open shift: skip the drawer count (not part of this check)
  const skip = page.getByRole('button', { name: 'ข้ามการเปิดกะ' });
  await skip.waitFor({ timeout: 5000 }).then(() => skip.click(), () => undefined);
  // empty cart: the held-bills button opens the sheet with the online orders waiting for payment
  await page.getByTestId('pos-held-btn').click();
  const sheet = page.getByRole('dialog').filter({ hasText: 'ออเดอร์ออนไลน์ (LINE) รอชำระ' });
  await sheet.getByTestId('pos-online-order').filter({ hasText: orderNo }).getByRole('button', { name: 'เปิดบิล' }).click();
  await expectCartQty(page, FIRST, 2);
  await scan(page, ADDED);
  await expectCartQty(page, ADDED, 1);
  await page.keyboard.press('F10'); // hold
  await expect(page.getByText(`บันทึกการแก้ไขลงออเดอร์ ${orderNo} แล้ว`)).toBeVisible();
  expect(await cartItems(page)).toEqual([]);
  // no local held bill (was: a second bill beside the order)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.heldBills?.length ?? 0)).toBe(0);
  const d = await api<{ priceLevel: number; totalAmount: number; items: { productId: string; quantity: number; unitPrice: number; note?: string }[] }>('GET', `/online-shop/orders/${orderId}`, A);
  expect(d.priceLevel).toBe(2);
  expect(d.items.map((i) => [i.productId, i.quantity, i.unitPrice, i.note ?? null])).toEqual([
    [firstId, 2, 270, 'สีขาวด้าน'], // the customer's line note is kept
    [addedId, 1, 50, null], // added at the member's price
  ]);
  expect(d.totalAmount).toBe(590);

  // opened again: the saved lines come back, one order in the list
  await page.getByTestId('pos-held-btn').click();
  const rows = sheet.getByTestId('pos-online-order').filter({ hasText: orderNo });
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('฿590');
  await rows.getByRole('button', { name: 'เปิดบิล' }).click();
  await expectCartQty(page, ADDED, 1);
  // held again unchanged: nothing to write, still no local held bill
  await page.keyboard.press('F10');
  await expect(page.getByText(`พักออเดอร์ ${orderNo} แล้ว`)).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.heldBills?.length ?? 0)).toBe(0);
});

/**
 * Owner 2026-12-30 (docs/pos-stale-build-and-online-hold.md): after v1.5.44 the hold still made a second bill when
 * someone else held the picking claim (the edit was refused, the POS kept a local copy), and a held copy of an order
 * that was then cancelled could not be paid ("ถูกยกเลิกแล้ว").
 */
test('hold saves even when another user is picking the order; a cancelled order can be sold as a normal bill', async ({ page }) => {
  const tag2 = `${TAG}2`;
  const picker = { username: `pick${tag2}`, defaultPassword: `Pk#Pw${tag2}`, password: `Pk#Pw2${tag2}`, pin: String(5000 + (Number(TAG) % 4000)) };
  await api('POST', '/auth/register', A, { username: picker.username, password: picker.defaultPassword, fullName: `คนจัด ${tag2}`, role: 'CASHIER', pinCode: String(4000 + (Number(TAG) % 5000)), permissions: ['POS_SELL'] });
  const P = await apiLogin(picker);
  const mk = async () => api<{ id: string; orderNo: string }>('POST', '/online-shop/backoffice-orders', A, {
    contactName: `ลูกค้าจัดของ ${tag2}`, fulfillment: 'PICKUP', deliveryFee: 0, items: [{ productId: firstId, unitId: null, quantity: 1 }],
  });
  const picked = await mk();
  await api('POST', `/online-shop/orders/${picked.id}/claim`, P, {}); // the picker holds it
  expect((await api<{ claim: { userId: string } | null }>('GET', `/online-shop/orders/${picked.id}`, A)).claim).not.toBeNull();

  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  await page.reload();
  const skip = page.getByRole('button', { name: 'ข้ามการเปิดกะ' });
  await skip.waitFor({ timeout: 5000 }).then(() => skip.click(), () => undefined);
  const openOrder = async (no: string) => {
    await page.getByTestId('pos-held-btn').click();
    const sheet = page.getByRole('dialog').filter({ hasText: 'ออเดอร์ออนไลน์ (LINE) รอชำระ' });
    await sheet.getByTestId('pos-online-order').filter({ hasText: no }).getByRole('button', { name: 'เปิดบิล' }).click();
    await expectCartQty(page, FIRST, 1);
  };

  await openOrder(picked.orderNo);
  await scan(page, ADDED);
  await expectCartQty(page, ADDED, 1);
  await page.keyboard.press('F10');
  await expect(page.getByText(`บันทึกการแก้ไขลงออเดอร์ ${picked.orderNo} แล้ว`)).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.heldBills?.length ?? 0)).toBe(0);
  const after = await api<{ items: { productId: string }[]; claim: { userId: string } | null }>('GET', `/online-shop/orders/${picked.id}`, A);
  expect(after.items.map((i) => i.productId)).toEqual([firstId, addedId]);
  expect(after.claim).not.toBeNull(); // the picker keeps it

  // cancelled while it waits in this cart: paying offers a normal bill
  const gone = await mk();
  await openOrder(gone.orderNo);
  await api('POST', `/online-shop/orders/${gone.id}/reject`, A, { reason: 'ลูกค้ายกเลิก' });
  await page.keyboard.press('F12');
  const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await expect(pay).toBeVisible();
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).focus();
  await page.keyboard.press('Enter');
  const cash = page.locator('#pos-cash-received');
  await cash.fill('1000');
  await cash.press('Enter');
  await expect(page.getByText(`ออเดอร์ออนไลน์ ${gone.orderNo} ถูกยกเลิกไปแล้ว — ขายบิลนี้เป็นบิลปกติไหม?`)).toBeVisible();
  await page.getByRole('button', { name: 'ขายเป็นบิลปกติ' }).click();
  await expect(page.getByText('ตัดการผูกออเดอร์ออนไลน์แล้ว — กดชำระเงินอีกครั้ง')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.onlineOrderId ?? null)).toBeNull();
  await expectCartQty(page, FIRST, 1); // the cart is kept
});
