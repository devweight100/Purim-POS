import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2027-01-02 (docs/online-orders-accept-then-pay.md): "เมื่อลูกค้าสั่ง ให้เด้งเข้าบิลพักของ POS ทันที พร้อมปุ่มกดรับงาน
 * เพื่อจัดการทุกอย่างจนจบที่หน้า POS" + "มีแค่รับออเดอร์ หลังจากนั้นรอรับชำระเลย".
 * A new online order is in the POS held bills (บิลพัก) with รับงาน; once accepted it waits there for payment (เปิดบิล);
 * the payment closes it, delivery included.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAME = `ถังบิลพัก ${TAG}`;
let admin = '';
let productId = '';
let shopToken = '';

type Order = { id: string; orderNo: string };
const oldestNew = async () => (await api<{ data: Order[] }>('GET', '/online-shop/orders?status=NEW&limit=1', admin)).data[0];
const detail = (id: string) => api<{ status: string; deliveryFee: number | null; totalAmount: number; posOrder: { id: string } | null }>('GET', `/online-shop/orders/${id}`, admin);

async function placeOrder(contactName: string, fulfillment: 'PICKUP' | 'DELIVERY') {
  return api<Order>('POST', '/public/shop/orders', shopToken, {
    contactName, contactPhone: '081-555-8888', fulfillment,
    ...(fulfillment === 'DELIVERY' ? { address: '7 ถนนบิลพัก' } : {}),
    items: [{ productId, unitId: null, quantity: 2 }],
  });
}

async function ensureShift(page: Page) {
  const dlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await dlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).or(page.getByTestId('pos-start-dialog')).first().waitFor();
  if (await dlg.isVisible()) {
    const reuse = dlg.getByRole('button', { name: 'ใช้กะนี้ต่อที่เครื่องนี้' }).first();
    if (await reuse.isVisible()) {
      await reuse.click();
    } else {
      const total = dlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true });
      await total.fill('500');
      await total.press('Enter');
    }
    await expect(dlg).toBeHidden();
  }
}

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
  await api('PUT', '/online-shop/config', admin, { enabled: true });
  productId = (await api<{ id: string }>('POST', '/products', admin, { name: NAME, unit: 'ใบ', basePrice: 45, priceLevel1: 45 })).id;
  await api('POST', '/inventory/adjust', admin, { productId, type: 'ADD', amount: 20, reason: 'ปรับยอดเริ่มต้น' });
  shopToken = (await api<{ token: string }>('POST', '/public/shop/session', undefined, { dev: { id: `held${TAG}`, name: 'ลูกค้าบิลพัก' } })).token;
  for (let o = await oldestNew(); o; o = await oldestNew()) await api('POST', `/online-shop/orders/${o.id}/reject`, admin, { reason: 'ล้างก่อนทดสอบบิลพัก' });
});

// the pickup order stays NEW: rejected afterwards, so the POS red "new online order" bar does not follow into later specs
// (it takes 60 px off the sales screen: e2e/17 measures the cart list at 1366x768)
test.afterAll(async () => {
  for (let o = await oldestNew(); o; o = await oldestNew()) await api('POST', `/online-shop/orders/${o.id}/reject`, admin, { reason: 'ล้างหลังทดสอบบิลพัก' });
});

test('a new order is in the held bills with รับงาน; accepted, it waits there for payment; paying closes it (delivery too)', async ({ page }) => {
  await uiLogin(page, CASHIER.username, CASHIER.password);
  if (!/\/pos/.test(page.url())) await page.goto('/pos');
  await ensureShift(page);
  const delivery = await placeOrder(`คุณส่งบ้าน ${TAG}`, 'DELIVERY');

  // the held-bills button counts new + waiting-for-payment orders
  await expect
    .poll(async () => {
      const c = await api<{ new: number; payable: number }>('GET', '/online-shop/counts', admin);
      const text = (await page.getByTestId('pos-held-btn').innerText()).replace(/\s+/g, ' ');
      return text.includes(`ออนไลน์ ${c.new + c.payable}`) && c.new >= 1;
    }, { timeout: 20_000 })
    .toBe(true);

  await page.getByRole('button', { name: /^บิลพัก/ }).click();
  const sheet = page.getByTestId('held-bills-sheet');
  const newRow = sheet.getByTestId('pos-online-new-order').filter({ hasText: delivery.orderNo });
  await expect(newRow).toContainText(`คุณส่งบ้าน ${TAG}`);
  await expect(newRow).toContainText('ส่งของ');
  await expect(newRow.getByTestId('pos-online-new-accept')).toBeVisible();
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    await expect(newRow.getByTestId('pos-online-new-accept')).toBeInViewport();
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // an order placed while the sheet is open shows up without reopening it
  const pickup = await placeOrder(`คุณมารับเอง ${TAG}`, 'PICKUP');
  await expect(sheet.getByTestId('pos-online-new-order').filter({ hasText: pickup.orderNo })).toBeVisible({ timeout: 20_000 });

  // รับงาน: the accept window (delivery asks for the fee), Enter accepts; the order moves to รอชำระ
  await newRow.getByTestId('pos-online-new-accept').click();
  const dlg = page.getByTestId('pos-accept-online');
  await expect(dlg).toContainText(delivery.orderNo);
  const fee = page.getByTestId('pos-accept-online-fee');
  await expect(fee).toBeFocused();
  await fee.fill('40');
  await fee.press('Enter');
  await expect(dlg).toBeHidden();
  await expect.poll(async () => (await detail(delivery.id)).status).toBe('ACCEPTED');
  await expect(newRow).toHaveCount(0);
  const payRow = sheet.getByTestId('pos-online-order').filter({ hasText: delivery.orderNo });
  await expect(payRow).toContainText('฿130');
  await expect(payRow.getByTestId('pos-online-step')).toContainText('รอรับชำระ');

  // เปิดบิล -> cash -> the delivery order is done at once
  await payRow.getByRole('button', { name: 'เปิดบิล' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('#pos-cart')).toContainText('ค่าส่ง');
  await page.getByRole('button', { name: 'ชำระเงิน' }).last().click();
  const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await expect(pay).toContainText('130');
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).click();
  const cash = page.getByRole('dialog').filter({ hasText: 'รับชำระด้วยเงินสด' });
  await page.keyboard.type('130');
  await cash.getByRole('button', { name: /ยืนยันรับเงินสด/ }).click();
  await expect(page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' })).toBeVisible();
  const done = await detail(delivery.id);
  expect(done.status).toBe('DONE');
  expect(done.posOrder).not.toBeNull();
});
