import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';

/**
 * Owner 2026-12-26: the supplier bill's lines show the product name and cost; no separate "received" column (a line
 * received differently shows the ordered figures struck through and the real ones in red); the bills table shows the
 * supplier's document number and bill date (the date typed at receiving was not stored before).
 */
test('payables: bill lines, short receipt in red, supplier document number and date', async ({ page }) => {
  const token = await apiLogin(ADMIN);
  const tag = `PB${Date.now()}`;
  const sup = await api<{ id: string }>('POST', '/suppliers', token, { name: `ผู้ขาย ${tag}` });
  const full = await api<{ id: string }>('POST', '/products', token, { name: `ของครบ ${tag}`, basePrice: 50, priceLevel1: 50, unit: 'ชิ้น' });
  const short = await api<{ id: string }>('POST', '/products', token, { name: `ของขาด ${tag}`, basePrice: 50, priceLevel1: 50, unit: 'ชิ้น' });
  const po = await api<{ id: string; poNumber: string; items: { id: string; productId: string }[] }>('POST', '/purchase-orders', token, {
    supplierId: sup.id, status: 'ISSUED', items: [{ productId: full.id, quantity: 10, unitCost: 12 }, { productId: short.id, quantity: 20, unitCost: 5 }],
  });
  await api('POST', `/purchase-orders/${po.id}/receive`, token, {
    clientReceiptId: crypto.randomUUID(), supplierInvoiceNo: `INV-${tag}`, supplierInvoiceDate: '2026-12-20',
    items: po.items.map((i) => ({ purchaseOrderItemId: i.id, receivedQty: i.productId === full.id ? 10 : 17, unitCost: i.productId === full.id ? 12 : 5 })),
  });

  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);
  await page.goto('/payables');
  await page.getByPlaceholder('ค้นหาเลขที่ PO, ชื่อบริษัทผู้จำหน่าย...').fill(tag);
  const row = page.getByTestId('payable-bills-table').locator('tbody tr', { hasText: po.poNumber });
  await expect(row.getByTestId('bill-supplier-no')).toHaveText(`INV-${tag}`);
  await expect(row.getByTestId('bill-supplier-date')).toContainText('20');

  await row.getByTestId('bill-doc-no').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('columnheader', { name: 'รับเข้าแล้ว' })).toHaveCount(0);
  const okLine = dialog.locator('tbody tr', { hasText: `ของครบ ${tag}` });
  await expect(okLine).toContainText('฿12.00');
  await expect(okLine).toContainText('฿120.00');
  await expect(okLine.getByTestId('line-actual-qty')).toHaveCount(0);
  const shortLine = dialog.locator('tbody tr', { hasText: `ของขาด ${tag}` });
  await expect(shortLine.locator('s').first()).toHaveText('20 ชิ้น');
  await expect(shortLine.getByTestId('line-actual-qty')).toHaveText('17 ชิ้น');
  await expect(shortLine).toContainText('฿85.00');

  // the supplier's number / date can be corrected after the goods were received
  await page.keyboard.press('Escape');
  await row.getByTestId('bill-actions').click();
  await page.getByRole('menuitem', { name: /เลขที่บิลผู้จำหน่าย/ }).click();
  const edit = page.getByRole('dialog');
  await edit.getByTestId('edit-invoice-no').fill(`FIX-${tag}`);
  await edit.getByTestId('edit-invoice-date').fill('2026-12-21');
  await page.keyboard.press('Enter');
  await expect(row.getByTestId('bill-supplier-no')).toHaveText(`FIX-${tag}`);
  await expect(row.getByTestId('bill-supplier-date')).toContainText('21');
});
