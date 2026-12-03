import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { SIZES, horizontalOverflow, spacingIssues } from './layout';

/**
 * Claim stock page (สต๊อกของเสีย, docs/claim-stock-supplier-and-adjust.md):
 * - a claim made like the POS makes it (no supplier, or a fake 'UNKNOWN') shows the product's own supplier,
 *   never "ไม่ระบุผู้จำหน่าย" and never the first supplier of the list;
 * - the defective stock adjustment dialog works with the keyboard only and the history tab shows it;
 * - the supplier of a row can be changed with the searchable select;
 * - no sideways scroll and the button spacing rule at the owner's 3 window sizes.
 */
test('claim stock: real supplier, keyboard adjust dialog, history, supplier change', async ({ page }) => {
  test.setTimeout(120_000);
  const token = await apiLogin(ADMIN);
  const tag = `CSA${Date.now()}`;
  const supA = await api<{ id: string; name: string }>('POST', '/suppliers', token, { name: `ผู้จำหน่ายจริง ${tag}` });
  const supB = await api<{ id: string; name: string }>('POST', '/suppliers', token, { name: `ผู้จำหน่ายใหม่ ${tag}` });
  const product = await api<{ id: string; sku: string }>('POST', '/products', token, {
    name: `ของเสีย ${tag}`, basePrice: 90, priceLevel1: 90, costPrice: 40, unit: 'ชิ้น',
    supplierEntries: [{ supplierId: supA.id, unitCost: 40, isPreferred: true }],
  });
  // like the POS: a fake supplier id (the old POS sent 'UNKNOWN' or the first supplier of its list)
  for (let i = 0; i < 2; i++) {
    await api('POST', '/claims', token, {
      productId: product.id, quantity: 1, claimType: 'WARRANTY', resolutionType: 'SUPPLIER_RMA',
      problemDescription: `ชำรุด ${tag} ${i}`, supplierId: 'UNKNOWN', supplierName: 'ไม่ระบุผู้จำหน่าย',
    });
  }

  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto('/claim-inventory');
  await page.getByPlaceholder(/ค้นหาชื่อสินค้า/).fill(tag);
  const row = page.locator('tbody tr', { hasText: `ของเสีย ${tag}` });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(supA.name);
  await expect(row).not.toContainText('ไม่ระบุผู้จำหน่าย');
  await expect(row).toContainText('2 ชิ้น');

  // adjust dialog by keyboard: focus starts on the type; → = ปรับลด; Enter walks the fields; Enter on the last confirms
  await row.getByRole('button', { name: 'ปรับสต๊อก', exact: true }).click();
  const dialog = page.getByTestId('claim-stock-adjust-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'ปรับเพิ่ม' })).toBeFocused();
  await expect(dialog.locator('#adj-supplier')).toHaveValue(supA.name);
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('radio', { name: 'ปรับลด' })).toBeChecked();
  await page.keyboard.press('Enter'); // -> supplier
  await expect(dialog.locator('#adj-supplier')).toBeFocused();
  await page.keyboard.press('Enter'); // -> quantity
  await expect(dialog.getByTestId('adj-qty')).toBeFocused();
  await page.keyboard.type('5');
  await expect(dialog.getByTestId('adj-preview')).toContainText('สต๊อกของเสียไม่พอให้ปรับลด'); // never below 0
  await expect(dialog.getByTestId('adj-save')).toBeDisabled();
  await page.keyboard.press('Backspace');
  await page.keyboard.type('1');
  await expect(dialog.getByTestId('adj-preview')).toContainText('2 ➔ 1');
  await page.keyboard.press('Enter'); // -> unit
  await expect(dialog.locator('#adj-unit')).toBeFocused();
  await page.keyboard.press('Enter'); // -> reason
  await expect(dialog.locator('#adj-reason')).toBeFocused();
  await dialog.locator('#adj-reason').selectOption({ label: 'อื่นๆ (พิมพ์เหตุผลเอง)' });
  await page.keyboard.press('Enter'); // -> free text
  await expect(dialog.getByTestId('adj-reason-text')).toBeFocused();
  await page.keyboard.type(`ทิ้ง ${tag}`);
  await page.keyboard.press('Enter'); // last field: confirm
  await expect(dialog).toBeHidden();
  await expect(row).toContainText('1 ชิ้น');
  await expect(row).toContainText('ปรับสต๊อก 1 ครั้ง');

  // Esc closes the dialog without saving
  await page.getByTestId('claim-stock-adjust-open').click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // history tab: user, date, type, quantity, reason
  await page.getByRole('tab', { name: /ประวัติปรับสต๊อก/ }).click();
  const hist = page.getByTestId('claim-stock-adjust-history').locator('tbody tr', { hasText: `ทิ้ง ${tag}` });
  await expect(hist).toHaveCount(1);
  await expect(hist).toContainText('ปรับลด');
  await expect(hist).toContainText('-1');
  await expect(hist).toContainText('2 ➔ 1');
  await expect(hist).toContainText(/DA\d{4}-\d{4}/);
  await expect(hist).toContainText('โดย');
  await expect(hist).toContainText(supA.name);

  // layout at the owner's sizes (products / history tabs, the dialog)
  for (const size of SIZES) {
    await page.setViewportSize(size);
    for (const tab of [/สรุปรายสินค้าเคลม/, /ประวัติปรับสต๊อก/]) {
      await page.getByRole('tab', { name: tab }).click();
      await page.waitForTimeout(300);
      expect(await horizontalOverflow(page), `${size.width}x${size.height} ${tab}`).toEqual([]);
    }
    await page.getByTestId('claim-stock-adjust-open').click();
    await expect(dialog).toBeVisible();
    expect(await spacingIssues(page, '[data-testid="claim-stock-adjust-dialog"]'), `${size.width}x${size.height} dialog`).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }

  // change the supplier of the row with the searchable select (type, ↓, Enter picks, Enter confirms)
  await page.getByRole('tab', { name: /สรุปรายสินค้าเคลม/ }).click();
  await row.getByRole('button', { name: 'เปลี่ยนผู้จำหน่าย' }).click();
  const supDialog = page.getByTestId('claim-stock-supplier-dialog');
  await expect(supDialog).toBeVisible();
  await expect(supDialog.locator('#claim-supplier-select')).toBeFocused();
  await page.keyboard.type(`ใหม่ ${tag}`);
  await page.keyboard.press('Enter'); // picks the match
  await expect(supDialog.locator('#claim-supplier-select')).toHaveValue(supB.name);
  await page.keyboard.press('Enter'); // confirms
  await expect(supDialog).toBeHidden();
  await expect(row).toContainText(supB.name);
  await expect(row).toContainText('1 ชิ้น');
});
