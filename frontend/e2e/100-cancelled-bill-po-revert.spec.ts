import { randomUUID } from 'crypto';
import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, cartItems, uiLogin } from './helpers';

/**
 * Owner 2026-12-29 (docs/po-revert-copy.md):
 * - "เวลายกเลิกบิลแล้วอ่ะขอให้สามารถดึงรายการกลับมาใส่ตะกร้าซ้ำได้อีก": a cancelled bill's lines go back into the cart.
 * - "ใบ po ถ้าออกไปแล้วให้สามารถย้อนสถานะกลับได้เพื่อแก้ไขข้อมูลแต่ถ้ารับของแล้วย้อนกลับไม่ได้ต้องยกเลิกอย่างเดียว
 *   แต่ก็ทำให้คัดลอกรายการได้ด้วยนะ": issued PO -> back to a draft to edit; received = no; any PO copied to a new one.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const SKU = `CXL-${TAG}`;
let A = '';
let productId = '';

test.beforeAll(async () => {
  A = await apiLogin(ADMIN);
  productId = (await api<{ id: string }>('POST', '/products', A, { sku: SKU, name: `ท่อยกเลิกบิล ${TAG}`, unit: 'เส้น', basePrice: 80, priceLevel1: 80, costPrice: 50 })).id;
  await api('POST', '/inventory/adjust', A, { productId, type: 'ADD', amount: 50, reason: 'ปรับยอดเริ่มต้น' });
});

test('POS history: a cancelled bill -> "ดึงรายการกลับใส่ตะกร้า" puts its lines back in the cart', async ({ page }) => {
  const shift = (await api<{ shift: { id: string } }>('POST', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-cxl-' + TAG })).shift;
  const sale = await api<{ id: string; orderNumber: string }>('POST', '/orders/checkout', A, {
    clientOrderId: randomUUID(), shiftId: shift.id, items: [{ productId, quantity: 3, unitPrice: 80 }], payments: [{ method: 'CASH', amount: 240 }],
  });
  await api('POST', `/orders/${sale.id}/void`, A, { reason: 'ลูกค้าเปลี่ยนของ' });

  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  await page.reload();
  const skip = page.getByRole('button', { name: 'ข้ามการเปิดกะ' });
  await skip.waitFor({ timeout: 5000 }).then(() => skip.click(), () => undefined);
  await page.getByRole('button', { name: /ประวัติ/ }).first().click();
  await page.getByRole('button', { name: /^ยกเลิก \(\d+\)$/ }).click();
  const row = page.locator('tr', { hasText: sale.orderNumber }).first();
  await row.getByText('เครื่องมือ').click();
  await page.getByTestId('pos-history-repeat').click();
  await expect(page.getByText(`ดึงรายการบิล #${sale.orderNumber} ลงในตะกร้าแล้ว`)).toBeVisible();
  await expect.poll(async () => (await cartItems(page)).find((i) => i.sku === SKU)?.quantity).toBe(3);
});

test('PO: issued -> "ย้อนเป็นร่างเพื่อแก้ไข" opens the edit screen; received = no revert; "คัดลอกเป็นใบใหม่" makes a new draft', async ({ page }) => {
  const sup = await api<{ id: string }>('POST', '/suppliers', A, { name: `ผู้จำหน่ายย้อน ${TAG}`, creditTerms: 30 });
  const po = await api<{ id: string; poNumber: string }>('POST', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', items: [{ productId, quantity: 10, unitCost: 50 }] });
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/purchase-orders');
  await page.locator('tr', { hasText: po.poNumber }).first().click();
  await page.getByTestId('po-revert-draft').click();
  await expect(page.getByText(`ย้อนใบสั่งซื้อ ${po.poNumber} เป็นร่างแล้ว`)).toBeVisible();
  await expect(page.getByText(`แก้ไข ${po.poNumber}`)).toBeVisible(); // the edit screen
  expect((await api<{ status: string }>('GET', `/purchase-orders/${po.id}`, A)).status).toBe('DRAFT');

  // received: no revert button; copy makes a new PO from its lines
  await api('POST', `/purchase-orders/${po.id}/issue`, A);
  const full = await api<{ items: { id: string }[] }>('GET', `/purchase-orders/${po.id}`, A);
  await api('POST', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: full.items[0].id, receivedQty: 10, unitCost: 50 }] });
  await page.goto('/purchase-orders');
  await page.locator('tr', { hasText: po.poNumber }).first().click();
  await expect(page.getByTestId('po-revert-draft')).toHaveCount(0);
  await page.getByTestId('po-copy-new').click();
  await expect(page.getByTestId('po-copy-from')).toContainText(`คัดลอกจาก ${po.poNumber}`);
  await page.keyboard.press('Control+s');
  await expect(page.getByText('สร้างใบสั่งซื้อสำเร็จ')).toBeVisible();
  const list = await api<{ data: { id: string; status: string; items?: unknown[] }[] }>('GET', `/purchase-orders?supplierId=${sup.id}`, A);
  const copy = list.data.find((x) => x.id !== po.id)!;
  expect(copy.status).toBe('DRAFT');
  const c = await api<{ items: { productId: string; quantity: number; unitCost: number }[] }>('GET', `/purchase-orders/${copy.id}`, A);
  expect(c.items.map((i) => [i.productId, Number(i.quantity), Number(i.unitCost)])).toEqual([[productId, 10, 50]]);
});

// owner 2026-12-29 "ทำยกเลิก PO ด้วย" (docs/po-cancel-received.md): a received PO can be cancelled
test('PO: a received PO -> "ยกเลิกใบสั่งซื้อ" warns, takes its stock out again and leaves the payables', async ({ page }) => {
  const sup = await api<{ id: string }>('POST', '/suppliers', A, { name: `ผู้จำหน่ายยกเลิกรับ ${TAG}`, creditTerms: 30 });
  const po = await api<{ id: string; poNumber: string; items: { id: string }[] }>('POST', '/purchase-orders', A, { supplierId: sup.id, status: 'ISSUED', items: [{ productId, quantity: 4, unitCost: 50 }] });
  const stockOf = async () => Number((await api<{ stock: number }>('GET', `/products/${productId}`, A)).stock);
  const before = await stockOf();
  await api('POST', `/purchase-orders/${po.id}/receive`, A, { clientReceiptId: randomUUID(), items: [{ purchaseOrderItemId: po.items[0].id, receivedQty: 4, unitCost: 50 }] });
  expect(await stockOf()).toBe(before + 4);
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/purchase-orders');
  await page.locator('tr', { hasText: po.poNumber }).first().click();
  await page.getByTestId('po-cancel').click();
  await expect(page.getByTestId('po-cancel-received-warning')).toContainText('ตัดสินค้าที่รับเข้าจากใบนี้ออกจากสต็อก');
  await page.getByRole('button', { name: 'ยืนยันยกเลิกใบสั่งซื้อ' }).click();
  await expect(page.getByText(`ยกเลิกใบสั่งซื้อ ${po.poNumber} เรียบร้อยแล้ว`)).toBeVisible();
  expect((await api<{ status: string }>('GET', `/purchase-orders/${po.id}`, A)).status).toBe('CANCELLED');
  expect(await stockOf()).toBe(before);
  const bills = await api<{ data?: { poId: string }[] } | { poId: string }[]>('GET', `/payables/bills?supplierId=${sup.id}`, A);
  expect((Array.isArray(bills) ? bills : bills.data || []).some((b) => b.poId === po.id)).toBe(false);
});
