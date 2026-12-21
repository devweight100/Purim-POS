import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-21 (docs/pos-online-order-alert.md): "เพิ่มแจ้งเตือนเมื่อมีออเดอร์ออนไลน์ให้หน้าขายเห็นด้วย".
 * The POS shows a bar while online orders wait in "ใหม่": count + oldest order, Alt+O / "เปิดออเดอร์" opens it,
 * × hides it until the next order, it goes away once they are accepted. E2E_SHOTS=<dir> also saves the screens.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAME = `แก้วแจ้งเตือน ${TAG}`;
const SHOTS = process.env.E2E_SHOTS || '';
let admin = '';
let productId = '';
let shopToken = '';

type Counts = { new: number };
const newCount = async () => (await api<Counts>('GET', '/online-shop/counts', admin)).new;
const oldestNew = async () => (await api<{ data: { id: string; orderNo: string }[] }>('GET', '/online-shop/orders?status=NEW&limit=1', admin)).data[0];

async function placeOrder(contactName: string) {
  return api<{ id: string; orderNo: string }>('POST', '/public/shop/orders', shopToken, {
    contactName, contactPhone: '081-555-6666', fulfillment: 'PICKUP',
    items: [{ productId, unitId: null, quantity: 1 }],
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
  productId = (await api<{ id: string }>('POST', '/products', admin, { name: NAME, unit: 'ใบ', basePrice: 35, priceLevel1: 35 })).id;
  await api('POST', '/inventory/adjust', admin, { productId, type: 'ADD', amount: 20, reason: 'ปรับยอดเริ่มต้น' });
  shopToken = (await api<{ token: string }>('POST', '/public/shop/session', undefined, { dev: { id: `alert${TAG}`, name: 'ลูกค้าแจ้งเตือน' } })).token;
});

test('a new online order shows a bar on the POS at once; × hides it until the next one; Alt+O opens the oldest', async ({ page }) => {
  await uiLogin(page, CASHIER.username, CASHIER.password);
  if (!/\/pos/.test(page.url())) await page.goto('/pos');
  await ensureShift(page);
  const alert = page.getByTestId('pos-online-alert');
  const before = await newCount();
  if (before === 0) await expect(alert).toHaveCount(0);

  // an order arrives while the POS is open: the bar appears (realtime), with the count and the oldest order
  await placeOrder(`คุณแจ้งเตือน ${TAG}`);
  await expect(alert).toBeVisible();
  await expect(page.getByTestId('pos-online-alert-count')).toHaveText(`มีออเดอร์ออนไลน์ใหม่ ${before + 1} รายการ รอร้านรับ`);
  const oldest = await oldestNew();
  await expect(page.getByTestId('pos-online-alert-first')).toContainText(oldest.orderNo);
  await expect(page).toHaveTitle(new RegExp(`^\\(${before + 1}\\) ออเดอร์ออนไลน์ใหม่ · `));
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    await expect(page.getByTestId('pos-online-alert-open')).toBeInViewport();
    await expect(page.getByRole('button', { name: 'ชำระเงิน' }).first()).toBeInViewport();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/pos-online-alert-${size.width}x${size.height}.png` });
  }

  // × hides it; the next order brings it back
  await page.getByTestId('pos-online-alert-close').click();
  await expect(alert).toHaveCount(0);
  await placeOrder(`คุณแจ้งเตือนสอง ${TAG}`);
  await expect(alert).toBeVisible();
  await expect(page.getByTestId('pos-online-alert-count')).toHaveText(`มีออเดอร์ออนไลน์ใหม่ ${before + 2} รายการ รอร้านรับ`);

  // Alt+O opens the oldest waiting order in ออเดอร์ออนไลน์
  await page.keyboard.press('Alt+o');
  await expect(page).toHaveURL(/\/online-orders/);
  await expect(page.getByTestId('online-order-detail')).toContainText(oldest.orderNo);
});

test('accepting every new order (on any machine) clears the bar; the button opens the order too', async ({ page }) => {
  await uiLogin(page, CASHIER.username, CASHIER.password);
  if (!/\/pos/.test(page.url())) await page.goto('/pos');
  await ensureShift(page);
  const alert = page.getByTestId('pos-online-alert');
  await expect(alert).toBeVisible();
  const oldest = await oldestNew();
  await page.getByTestId('pos-online-alert-open').click();
  await expect(page.getByTestId('online-order-detail')).toContainText(oldest.orderNo);
  await page.goto('/pos');
  await expect(alert).toBeVisible();

  // another machine rejects every waiting order: the bar goes away by itself
  for (;;) {
    const o = await oldestNew();
    if (!o) break;
    await api('POST', `/online-shop/orders/${o.id}/reject`, admin, { reason: 'ทดสอบแจ้งเตือน' });
  }
  await expect(alert).toHaveCount(0);
  await expect(page).not.toHaveTitle(/ออเดอร์ออนไลน์ใหม่/);
});
