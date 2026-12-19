import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner bug 2026-12-19 (docs/po-over-receive.md): receiving more than the PO left a yellow bar for good
 * ("ใบรับสินค้ารอฐานข้อมูล ... จำนวนรับเกินยอดคงเหลือ"). Now the screen asks at once (keep the PO / change it to
 * what arrived), the server receives with that choice, and a rejected receipt never stays in the status bar.
 * E2E_SHOTS=<dir> also saves the screens at the owner's 3 window sizes.
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString().slice(-7);
const NAME = `ปูนรับเกิน ${TAG}`;
const SHOTS = process.env.E2E_SHOTS || '';
let admin = '';
let productId = '';
let supId = '';

type Po = { id: string; poNumber: string; status: string; totalAmount: number | string; remainingPayable: number | string; items: { id: string; quantity: number | string; receivedQty: number | string }[] };

async function newPo(qty: number): Promise<Po> {
  return api<Po>('POST', '/purchase-orders', admin, { supplierId: supId, status: 'ISSUED', items: [{ productId, quantity: qty, unitCost: 20 }] });
}

async function shoot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await horizontalOverflow(page); // waits until the layout is at rest after the resize
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/${name}-${size.width}x${size.height}.png` });
  }
  await page.setViewportSize(SIZES[0]);
}

/** The dialog's confirm button is fully inside the window at the owner's 3 sizes (footer was cut off on 1093x614). */
async function expectButtonInWindow(page: Page, button: ReturnType<Page['getByRole']>) {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await horizontalOverflow(page);
    await page.waitForTimeout(300);
    const box = await button.boundingBox();
    expect(box, `${size.width}x${size.height}`).not.toBeNull();
    expect(box!.y + box!.height, `${size.width}x${size.height} bottom`).toBeLessThanOrEqual(size.height);
    expect(box!.x + box!.width, `${size.width}x${size.height} right`).toBeLessThanOrEqual(size.width);
  }
  await page.setViewportSize(SIZES[0]);
}

async function openReceive(page: Page, po: Po) {
  await page.goto('/purchase-orders');
  await page.locator('tr', { hasText: po.poNumber }).getByTitle('รับสินค้าเข้าคลัง (GRN)').click();
  const dlg = page.getByRole('dialog').filter({ hasText: 'ตรวจนับและรับสินค้าเข้าคลัง' });
  await expect(dlg).toBeVisible();
  return dlg;
}

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  supId = (await api<{ id: string }>('POST', '/suppliers', admin, { name: `ร้านวัสดุรับเกิน ${TAG}` })).id;
  productId = (await api<{ id: string }>('POST', '/products', admin, { name: NAME, unit: 'ถุง', basePrice: 30, priceLevel1: 30 })).id;
});

test('receiving more than the PO: warning at once, "keep the PO" receives all goods and leaves no stuck bar', async ({ page }) => {
  const po = await newPo(10);
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  // a receipt rejected under the old version, still in this browser: removed when the page loads
  await page.evaluate((id) => {
    localStorage.setItem('purim-pending-po-receipt:' + id, JSON.stringify({ poId: id, ownerId: JSON.parse(localStorage.getItem('auth-storage') || '{}').state?.user?.id, body: { items: [] }, failed: true, error: 'รายการรับไม่อยู่ในใบสั่งซื้อหรือจำนวนรับเกินยอดคงเหลือ' }));
  }, 'd15af356-016d-46f7-b6ac-3df23d07dad8');
  const dlg = await openReceive(page, po);
  await expect(page.getByText('ใบรับสินค้ารอฐานข้อมูล')).toHaveCount(0);

  const qty = dlg.locator('input[type="number"]').first();
  await qty.fill('12');
  await expect(dlg.getByTestId('po-over-hint')).toHaveText('เกินใบสั่งซื้อ +2');
  await expectButtonInWindow(page, dlg.getByRole('button', { name: /ยืนยันรับสินค้าและปรับสต็อกเข้าคลัง/ }));
  await shoot(page, 'receive-form-over');
  await dlg.getByRole('button', { name: /ยืนยันรับสินค้าและปรับสต็อกเข้าคลัง/ }).click();

  const over = page.getByTestId('po-over-receive-dialog');
  await expect(over).toBeVisible();
  await expect(over).toContainText('รับสินค้าเกินจำนวนในใบสั่งซื้อ');
  await expect(over).toContainText(NAME);
  await expect(over.getByTestId('po-over-extra')).toHaveText('+2 ถุง');
  // keyboard: the first choice (keep the PO) is selected and focused; ↓ / ↑ move the choice
  await expect(over.getByRole('radio', { name: /คงใบสั่งซื้อเดิม/ })).toBeChecked();
  await expect(over.getByRole('radio', { name: /คงใบสั่งซื้อเดิม/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(over.getByRole('radio', { name: /แก้ใบสั่งซื้อให้ตรงกับที่รับจริง/ })).toBeChecked();
  await page.keyboard.press('ArrowUp');
  await expect(over.getByRole('radio', { name: /คงใบสั่งซื้อเดิม/ })).toBeChecked();
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  await page.setViewportSize(SIZES[0]);
  await expectButtonInWindow(page, over.getByRole('button', { name: 'คงใบสั่งซื้อและรับสินค้า' }));
  await shoot(page, 'over-dialog');
  await page.keyboard.press('Enter');

  await expect(over).toBeHidden();
  await expect(page.getByText('ฐานข้อมูลยืนยันรับสินค้าและปรับสต็อกเรียบร้อยแล้ว')).toBeVisible();
  await expect(page.getByText('ใบรับสินค้ารอฐานข้อมูล')).toHaveCount(0);
  const saved = await api<Po>('GET', `/purchase-orders/${po.id}`, admin);
  expect(saved.status).toBe('COMPLETED');
  expect(Number(saved.items[0].quantity)).toBe(10);
  expect(Number(saved.items[0].receivedQty)).toBe(12);
  expect(Number(saved.totalAmount)).toBe(200);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('purim-pending-po-receipt:')))).toEqual([]);
});

test('"change the PO" makes the PO what arrived; "back" returns to the form without receiving', async ({ page }) => {
  const po = await newPo(5);
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  const dlg = await openReceive(page, po);
  await dlg.locator('input[type="number"]').first().fill('8');
  await dlg.getByRole('button', { name: /ยืนยันรับสินค้าและปรับสต็อกเข้าคลัง/ }).click();
  const over = page.getByTestId('po-over-receive-dialog');
  await over.getByRole('button', { name: 'ย้อนกลับไปแก้ไขจำนวน' }).click();
  await expect(over).toBeHidden();
  await expect(dlg).toBeVisible();
  expect(Number((await api<Po>('GET', `/purchase-orders/${po.id}`, admin)).items[0].receivedQty)).toBe(0);

  await dlg.getByRole('button', { name: /ยืนยันรับสินค้าและปรับสต็อกเข้าคลัง/ }).click();
  await over.getByText('แก้ใบสั่งซื้อให้ตรงกับที่รับจริง').click();
  await over.getByRole('button', { name: 'แก้ใบสั่งซื้อและรับสินค้า' }).click();
  await expect(page.getByText('ฐานข้อมูลยืนยันรับสินค้าและปรับสต็อกเรียบร้อยแล้ว')).toBeVisible();
  const saved = await api<Po>('GET', `/purchase-orders/${po.id}`, admin);
  expect(Number(saved.items[0].quantity)).toBe(8);
  expect(Number(saved.items[0].receivedQty)).toBe(8);
  expect(Number(saved.totalAmount)).toBe(160);
  expect(Number(saved.remainingPayable)).toBe(160);
  expect(saved.status).toBe('COMPLETED');
});
