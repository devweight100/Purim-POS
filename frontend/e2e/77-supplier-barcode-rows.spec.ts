import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner bug 2026-12-17 (docs/product-supplier-excel.md, "One barcode per row"): two barcodes of one supplier typed
 * as "111, 222" showed as one row "111, 222" plus a stray row "111,222" (stored as ONE code), and the sticker page
 * printed that joined text. Now: one row per barcode, "111, 222" splits into rows, the server never keeps it joined.
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString().slice(-7);
const BC1 = `69${TAG}0001`;
const BC2 = `69${TAG}0002`;
const BC3 = `69${TAG}0003`;
const NAME = `ของเล่นหลายบาร์โค้ด ${TAG}`;
const SUP = `บริษัท ETC ${TAG}`;
let admin = '';
let productId = '';
let supId = '';

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  supId = (await api<{ id: string }>('POST', '/suppliers', admin, { name: SUP })).id;
  productId = (await api<{ id: string }>('POST', '/products', admin, {
    name: NAME, unit: 'ชิ้น', basePrice: 50, priceLevel1: 50,
    supplierEntries: [{ supplierId: supId, barcodes: [BC1], unitCost: 40, supplierSku: 'ETC-1' }],
  })).id;
});

test('supplier section: one row per barcode; typing "a, b" splits into rows of the same supplier; saved as separate codes; stickers list each code', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/products');
  await page.getByPlaceholder('ค้นหาชื่อ, รหัส, บาร์โค้ด...').fill(NAME);
  await page.locator('tr', { hasText: NAME }).getByRole('button', { name: `จัดการสินค้า ${NAME}` }).click();
  await page.getByRole('menuitem', { name: 'แก้ไข' }).click();
  const dlg = page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' });
  await expect(dlg.getByTestId('supplier-entry')).toHaveCount(1);

  // the owner's exact input: two codes typed into one supplier barcode field
  await dlg.getByLabel('บาร์โค้ด ผู้จำหน่าย 1').fill(`${BC1}, ${BC2}`);
  await expect(dlg.getByTestId('supplier-entry')).toHaveCount(2);
  await expect(dlg.getByLabel('บาร์โค้ด ผู้จำหน่าย 1')).toHaveValue(BC1);
  await expect(dlg.getByLabel('บาร์โค้ด ผู้จำหน่าย 2')).toHaveValue(BC2);
  // same supplier, cost and invoice code on the new row
  await expect(dlg.getByLabel('ผู้จำหน่าย 2', { exact: true })).toHaveValue(SUP);
  await expect(dlg.getByLabel('ต้นทุน/ชิ้น ผู้จำหน่าย 2')).toHaveValue('40');
  await expect(dlg.getByLabel('รหัสสินค้าของผู้ขาย 2')).toHaveValue('ETC-1');
  // cost is one value per supplier: editing one row keeps the other in step
  await dlg.getByLabel('ต้นทุน/ชิ้น ผู้จำหน่าย 2').fill('42');
  await expect(dlg.getByLabel('ต้นทุน/ชิ้น ผู้จำหน่าย 1')).toHaveValue('42');
  await expect(dlg).toContainText('1 ผู้จำหน่าย');

  // "+ อีกบาร์โค้ด" adds an empty row of the same supplier, focused for the scanner
  await dlg.getByTestId('supplier-entry').nth(1).getByTestId('supplier-add-barcode').click();
  await expect(dlg.getByTestId('supplier-entry')).toHaveCount(3);
  await expect(dlg.getByLabel('บาร์โค้ด ผู้จำหน่าย 3')).toBeFocused();
  await page.keyboard.type(BC3);
  await expect(dlg.getByLabel('ผู้จำหน่าย 3', { exact: true })).toHaveValue(SUP);

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `edit dialog overflow at ${size.width}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  await dlg.getByRole('button', { name: 'บันทึกการแก้ไข' }).click();
  await expect(dlg).toBeHidden();

  const saved = await api<{ barcodes: { barcode: string }[]; supplierEntries: { supplierId: string; barcodes: string[]; unitCost: number }[] }>(
    'GET', `/products/${productId}`, admin,
  );
  expect(saved.barcodes.map((b) => b.barcode).sort()).toEqual([BC1, BC2, BC3].sort());
  expect(saved.supplierEntries.map((s) => [s.supplierId, s.barcodes, Number(s.unitCost)])).toEqual([[supId, [BC1, BC2, BC3], 42]]);

  // reopened: still 3 rows, no stray "waiting for supplier" row with joined text
  await page.locator('tr', { hasText: NAME }).getByRole('button', { name: `จัดการสินค้า ${NAME}` }).click();
  await page.getByRole('menuitem', { name: 'แก้ไข' }).click();
  await expect(dlg.getByTestId('supplier-entry')).toHaveCount(3);
  await expect(dlg).not.toContainText('รอระบุผู้จำหน่าย');
  await page.keyboard.press('Escape');

  // sticker page: each code is its own choice, never the joined text
  await page.goto('/barcode-labels');
  await page.getByTestId('barcode-product-search').fill(NAME);
  await page.getByTestId('barcode-add-product').first().click();
  const row = page.getByTestId('barcode-queue-row').first();
  const codeSelect = row.locator('select').filter({ has: page.locator(`option[value="${BC2}"]`) });
  await expect(codeSelect.locator('option')).toHaveText([BC1, BC2, BC3]);
  await pickOptionValue(codeSelect, BC2);
});

async function pickOptionValue(sel: import('@playwright/test').Locator, value: string) {
  await sel.selectOption(value);
  await expect(sel).toHaveValue(value);
}
