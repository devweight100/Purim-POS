import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-24 (docs/po-new-product.md): "หน้าทำเอกสาร PO ตอนที่กำลังคีย์รายการสินค้า ทำให้สามารถเพิ่มสินค้าใหม่ในหน้านั้น
 * ได้เลยด้วย ใช้หน้าต่างรายละเอียดสินค้าเดียวกับที่ใช้เพิ่มสินค้าปกติเมื่อสร้างแล้วกดบันทึกให้ถามว่าจะเพิ่มรายการสินค้านี้ลงในตาราง
 * เลยไหมด้วย". E2E_SHOTS=<dir> also saves the screens.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const SUPPLIER = `ร้านวัสดุใหม่ ${TAG}`;
const NEW_NAME = `ปูนกาวใหม่ ${TAG}`;
const SHOTS = process.env.E2E_SHOTS || '';
let admin = '';
let supplierId = '';

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  supplierId = (await api<{ id: string }>('POST', '/suppliers', admin, { name: SUPPLIER })).id;
});

async function openPo(page: Page) {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/purchase-orders');
  await page.getByRole('button', { name: /เปิดใบสั่งซื้อใหม่/ }).click();
  await page.getByPlaceholder('ค้นหาชื่อผู้จำหน่าย หรือ เบอร์โทร...').fill(TAG);
  await page.getByRole('button', { name: new RegExp(SUPPLIER) }).click();
  await expect(page.getByTestId('po-cell-code-0')).toBeVisible();
}

test('not found in the grid search: Alt+N opens the product window with the typed name and the PO supplier; saved = asked, yes = in the row', async ({ page }) => {
  await openPo(page);
  const code0 = page.getByTestId('po-cell-code-0');
  await code0.fill(NEW_NAME);
  await code0.press('Enter');
  const popup = page.getByTestId('po-search-dialog');
  await expect(popup).toContainText(`ไม่พบสินค้า "${NEW_NAME}"`);
  await expect(popup.getByTestId('po-search-create')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/po-new-search.png` });
  await page.keyboard.press('Alt+n');
  await expect(popup).toBeHidden();

  // the same window as the products page, with the typed name and the PO's supplier filled in
  const form = page.getByTestId('product-form-dialog');
  await expect(form).toContainText('เพิ่มสินค้าใหม่');
  await expect(form.getByLabel('ชื่อสินค้า *', { exact: true })).toHaveValue(NEW_NAME);
  await expect(form.getByLabel('ชื่อสินค้า *', { exact: true })).toBeFocused();
  await expect(form.getByLabel('ผู้จำหน่าย 1', { exact: true })).toHaveValue(SUPPLIER);
  await form.getByLabel('ต้นทุน', { exact: true }).fill('85');
  await form.getByLabel('ราคา 1', { exact: true }).fill('120');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/po-new-form.png` });
  // Ctrl+S here does not save the PO behind the window
  await page.keyboard.press('Control+s');
  await expect(form).toBeVisible();
  // Enter = save the product (as on the products page), then the question
  await form.getByLabel('ราคา 1', { exact: true }).press('Enter');
  const ask = page.getByTestId('po-new-product-confirm');
  await expect(ask).toContainText('เพิ่มสินค้านี้ลงในตารางเลยไหม?');
  await expect(ask).toContainText(NEW_NAME);
  if (SHOTS) {
    await page.waitForTimeout(400); // the product window has finished closing
    await page.screenshot({ path: `${SHOTS}/po-new-ask.png` });
  }
  await ask.getByRole('button', { name: 'เพิ่มลงตาราง' }).click();
  await expect(ask).toBeHidden();

  // the row has the new product, cost as the price; the cursor is on its quantity
  await expect(page.getByTestId('po-cell-qty-0')).toBeFocused();
  await expect(page.getByTestId('po-line-name').first()).toContainText(NEW_NAME);
  await expect(page.getByTestId('po-cell-price-0')).toHaveValue('85');
  await page.keyboard.type('6');
  await expect(page.getByTestId('po-total')).toContainText('510');

  // saved on the server, bound to the PO's supplier
  const list = await api<{ data: { id: string }[] }>('GET', `/products/page?page=1&limit=5&q=${encodeURIComponent(NEW_NAME)}`, admin);
  const saved = await api<{ supplierEntries: { supplierId: string }[] }>('GET', `/products/${list.data[0].id}`, admin);
  expect(saved.supplierEntries.map((s) => s.supplierId)).toContain(supplierId);
  // and the PO saves with it
  await page.keyboard.press('Control+s');
  await expect(page.getByText('สร้างใบสั่งซื้อสำเร็จ')).toBeVisible();
});

test('header "สินค้าใหม่": an empty add form; "ไม่เพิ่ม" leaves the grid as it was, the product is created', async ({ page }) => {
  await openPo(page);
  await page.getByTestId('po-new-product').click();
  const form = page.getByTestId('product-form-dialog');
  await expect(form.getByLabel('ชื่อสินค้า *', { exact: true })).toHaveValue('');
  const name = `น้ำยากันซึม ${TAG}`;
  await form.getByLabel('ชื่อสินค้า *', { exact: true }).fill(name);
  await form.getByRole('button', { name: 'บันทึกสินค้า' }).click();
  const ask = page.getByTestId('po-new-product-confirm');
  await ask.getByRole('button', { name: 'ไม่เพิ่ม' }).click();
  await expect(ask).toBeHidden();
  await expect(page.getByTestId('po-line-count')).toHaveText('0 รายการ');
  await expect(page.getByTestId('po-cell-code-0')).toBeFocused();
  // the product exists and the grid search finds it now
  await page.getByTestId('po-cell-code-0').fill(name);
  await page.getByTestId('po-cell-code-0').press('Enter');
  await expect(page.getByTestId('po-search-dialog').getByTestId('po-search-option').filter({ hasText: name })).toBeVisible();
});

test('a typed barcode goes to the barcode field; Esc closes the window and returns to the row', async ({ page }) => {
  await openPo(page);
  const code0 = page.getByTestId('po-cell-code-0');
  const barcode = `885${TAG}0123`;
  await code0.fill(barcode);
  await code0.press('Enter');
  await page.getByTestId('po-search-dialog').getByTestId('po-search-create').click();
  const form = page.getByTestId('product-form-dialog');
  await expect(form.getByLabel('ชื่อสินค้า *', { exact: true })).toHaveValue('');
  await expect(form.locator('#product-form-barcode')).toHaveValue(barcode);
  await page.keyboard.press('Escape');
  await expect(form).toBeHidden();
  await expect(code0).toBeFocused();
});
