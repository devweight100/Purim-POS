import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2027-01-01 (docs/pos-accept-online-order.md): "ทำให้กดรับงานออนไลน์ได้ที่หน้า POS เลย".
 * The red bar's "รับงาน" (Alt+A) opens a window with the oldest new order (items, the customer's line note, total) and
 * accepts it with Enter, right on the sales screen; a delivery order asks for its fee first. The cart is untouched.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAME = `ถังรับงาน ${TAG}`;
let admin = '';
let productId = '';
let shopToken = '';

type Order = { id: string; orderNo: string };
const oldestNew = async () => (await api<{ data: Order[] }>('GET', '/online-shop/orders?status=NEW&limit=1', admin)).data[0];
const detail = (id: string) => api<{ status: string; deliveryFee: number | null; totalAmount: number }>('GET', `/online-shop/orders/${id}`, admin);

async function placeOrder(contactName: string, fulfillment: 'PICKUP' | 'DELIVERY') {
  return api<Order>('POST', '/public/shop/orders', shopToken, {
    contactName, contactPhone: '081-555-7777', fulfillment,
    ...(fulfillment === 'DELIVERY' ? { address: '99 ถนนทดสอบ ตำบลรับงาน' } : {}),
    items: [{ productId, unitId: null, quantity: 2, note: 'ขอสีฟ้า' }],
  });
}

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

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
  await api('PUT', '/online-shop/config', admin, { enabled: true });
  productId = (await api<{ id: string }>('POST', '/products', admin, { name: NAME, unit: 'ใบ', basePrice: 45, priceLevel1: 45 })).id;
  await api('POST', '/inventory/adjust', admin, { productId, type: 'ADD', amount: 20, reason: 'ปรับยอดเริ่มต้น' });
  shopToken = (await api<{ token: string }>('POST', '/public/shop/session', undefined, { dev: { id: `accept${TAG}`, name: 'ลูกค้ารับงาน' } })).token;
  // this spec's orders are the oldest waiting ones
  for (let o = await oldestNew(); o; o = await oldestNew()) await api('POST', `/online-shop/orders/${o.id}/reject`, admin, { reason: 'ล้างก่อนทดสอบรับงาน' });
});

test('รับงาน on the POS: Alt+A shows the order with the line note, Enter accepts; delivery asks for the fee first', async ({ page }) => {
  await uiLogin(page, CASHIER.username, CASHIER.password);
  if (!/\/pos/.test(page.url())) await page.goto('/pos');
  await ensureShift(page);
  const pickup = await placeOrder(`คุณมารับ ${TAG}`, 'PICKUP');
  const delivery = await placeOrder(`คุณให้ส่ง ${TAG}`, 'DELIVERY');
  const alert = page.getByTestId('pos-online-alert');
  await expect(page.getByTestId('pos-online-alert-count')).toHaveText('มีออเดอร์ออนไลน์ใหม่ 2 รายการ รอร้านรับ');
  await expect(page.getByTestId('pos-online-alert-first')).toContainText(pickup.orderNo);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    await expect(page.getByTestId('pos-online-alert-accept')).toBeInViewport();
    await expect(page.getByTestId('pos-online-alert-open')).toBeInViewport();
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // pickup: Alt+A -> the window shows the order; the focus is on รับงาน, Enter accepts
  await page.keyboard.press('Alt+a');
  const dlg = page.getByTestId('pos-accept-online');
  await expect(dlg).toContainText(pickup.orderNo);
  await expect(dlg).toContainText('มารับเอง');
  await expect(page.getByTestId('pos-accept-online-items')).toContainText(NAME);
  await expect(page.getByTestId('pos-accept-online-items')).toContainText('โน้ต: ขอสีฟ้า');
  await expect(page.getByTestId('pos-accept-online-total')).toContainText('90.00');
  await expect(page.getByTestId('pos-accept-online-fee')).toHaveCount(0);
  await expect(page.getByTestId('pos-accept-online-submit')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dlg).toBeHidden();
  await expect(page.getByText(`รับงาน ${pickup.orderNo} แล้ว`)).toBeVisible();
  await expect.poll(async () => (await detail(pickup.id)).status).toBe('ACCEPTED');
  // the bar moves on to the next waiting order
  await expect(page.getByTestId('pos-online-alert-count')).toHaveText('มีออเดอร์ออนไลน์ใหม่ 1 รายการ รอร้านรับ');
  await expect(page.getByTestId('pos-online-alert-first')).toContainText(delivery.orderNo);

  // delivery without a fee: the button, the fee field gets the focus; Enter without a fee says so
  await page.getByTestId('pos-online-alert-accept').click();
  await expect(dlg).toContainText(delivery.orderNo);
  await expect(dlg).toContainText('ให้ร้านไปส่ง');
  await expect(dlg).toContainText('99 ถนนทดสอบ ตำบลรับงาน');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await expect(page.getByTestId('pos-accept-online-submit')).toBeInViewport();
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  const fee = page.getByTestId('pos-accept-online-fee');
  await expect(fee).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dlg.getByRole('alert')).toHaveText('กรุณาใส่ค่าส่งก่อนรับงาน');
  expect((await detail(delivery.id)).status).toBe('NEW');
  await fee.fill('40');
  await expect(page.getByTestId('pos-accept-online-total')).toContainText('130.00');
  await fee.press('Enter');
  await expect(dlg).toBeHidden();
  await expect.poll(async () => (await detail(delivery.id)).status).toBe('ACCEPTED');
  const d = await detail(delivery.id);
  expect(d.deliveryFee).toBe(40);
  expect(d.totalAmount).toBe(130);
  await expect(alert).toHaveCount(0);
});

test('accepted elsewhere while the window is open: the error is shown, nothing changes; "ดูเต็มหน้า" opens the order window', async ({ page }) => {
  await uiLogin(page, CASHIER.username, CASHIER.password);
  if (!/\/pos/.test(page.url())) await page.goto('/pos');
  await ensureShift(page);
  const o = await placeOrder(`คุณแย่งรับ ${TAG}`, 'PICKUP');
  await expect(page.getByTestId('pos-online-alert-first')).toContainText(o.orderNo);
  await page.keyboard.press('Alt+a');
  const dlg = page.getByTestId('pos-accept-online');
  await expect(dlg).toContainText(o.orderNo);
  await api('POST', `/online-shop/orders/${o.id}/accept`, admin, {});
  await page.getByTestId('pos-accept-online-submit').click();
  await expect(dlg.getByRole('alert')).toBeVisible();
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'ดูเต็มหน้า' }).click();
  await expect(page).toHaveURL(/\/online-orders/);
  await expect(page.getByTestId('online-order-detail')).toContainText(o.orderNo);
});
