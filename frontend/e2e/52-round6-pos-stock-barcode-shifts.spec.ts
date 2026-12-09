import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-6);
const TERMINAL = `e2e-r6-${TAG}`;
const VALID_BARCODE = `88599${TAG}11`;
const UNKNOWN_BARCODE = `99988${TAG}77`;
const BANK_ACC_NO = `66${TAG.slice(0, 1)}-9-${TAG.slice(1)}-8`;
const BANK_ACC_NAME = `บจก. ปุริมการค้า ${TAG}`;

let adminToken = '';
let prodId = '';
let prodSku = '';
let closedShiftNumber = '';
let openShiftNumber = '';

test.beforeAll(async () => {
  adminToken = await apiLogin(ADMIN);

  const bank = await api<{ id: string }>('POST', '/bank-accounts', adminToken, {
    bankCode: 'KBANK',
    bankName: 'ธนาคารกสิกรไทย',
    accountNumber: BANK_ACC_NO,
    accountName: BANK_ACC_NAME,
    isDefault: true,
  });

  prodSku = `PD${TAG}01`;
  const p = await api<{ id: string }>('POST', '/products', adminToken, {
    name: `ของเล่นรถตักทราย ${TAG}`,
    sku: prodSku,
    barcodes: [VALID_BARCODE],
    unit: 'คัน',
    costPrice: 50,
    basePrice: 99,
    priceLevel1: 99,
    priceLevel2: 85,
    stockQuantity: 12,
    wholesalePrices: [{ minQuantity: 6, unitPrice: 80 }],
  });
  prodId = p.id;

  // Closed shift with transfer sale + cash movements
  const s1 = (
    await api<{ shift: { id: string; shiftNumber: string } }>('POST', '/shifts/open', adminToken, {
      startingCash: 1000,
      terminalId: `${TERMINAL}-closed`,
    })
  ).shift;
  closedShiftNumber = s1.shiftNumber;

  await api('POST', '/orders/checkout', adminToken, {
    clientOrderId: randomUUID(),
    shiftId: s1.id,
    terminalId: `${TERMINAL}-closed`,
    items: [{ productId: prodId, quantity: 1, unitPrice: 99 }],
    payments: [{ method: 'TRANSFER', amount: 99, bankAccountId: bank.id }],
  });
  await api('POST', `/shifts/${s1.id}/cash-movements`, adminToken, {
    type: 'in',
    amount: 200,
    purpose: 'OTHER',
    reason: 'เติมเหรียญทอนเช้า',
    clientMovementId: randomUUID(),
  });
  await api('POST', `/shifts/${s1.id}/cash-movements`, adminToken, {
    type: 'out',
    amount: 60,
    purpose: 'OTHER',
    reason: 'ซื้อถุงใส่สินค้า',
    clientMovementId: randomUUID(),
  });
  const sum1 = await api<{ expectedCash: number }>('GET', `/shifts/${s1.id}/summary`, adminToken);
  await api('POST', `/shifts/${s1.id}/close`, adminToken, { actualCash: sum1.expectedCash });

  // Open shift on POS terminal
  const s2 = (
    await api<{ shift: { id: string; shiftNumber: string } }>('POST', '/shifts/open', adminToken, {
      startingCash: 1500,
      terminalId: TERMINAL,
    })
  ).shift;
  openShiftNumber = s2.shiftNumber;
});

test('1. POS unknown barcode pops centered sticky alert while subsequent valid scans still add to cart', async ({
  page,
}) => {
  await page.addInitScript((term) => {
    localStorage.setItem('pos-terminal-id', term);
  }, TERMINAL);
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'pos' });

  const shiftDlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  // wait until the POS knows the shift (the "ปิดกะ" button) or asks for one: the scan box exists before the shift
  // check answers, and the open-shift dialog opening in the middle of the first scan cut that scan in two (the
  // "first keys of the next scan are lost" flake, docs/pos-scan-focus-and-start-member.md)
  await shiftDlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor({ timeout: 20_000 });
  if (await shiftDlg.isVisible()) {
    // an earlier spec may have left this admin's shift open on another terminal: reuse it, else open one
    const reuse = shiftDlg.getByRole('button', { name: 'ใช้กะนี้ต่อที่เครื่องนี้' }).first();
    if (await reuse.isVisible()) {
      await reuse.click();
    } else {
      const total = shiftDlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true });
      await total.fill('500');
      await total.press('Enter');
    }
    await expect(shiftDlg).toBeHidden();
  }

  // the catalogue is on screen (a scan before it would only say "not found")
  await expect(page.getByTestId('pos-product-card').first()).toBeVisible({ timeout: 20_000 });

  // Scan an unknown barcode -> centered sticky alert appears
  const scanBox = page.locator('input[data-barcode-input]').first();
  await scanBox.focus();
  await page.keyboard.type(UNKNOWN_BARCODE, { delay: 0 });
  await page.keyboard.press('Enter');

  const alertBox = page.getByTestId('pos-unknown-scan-alert');
  await expect(alertBox).toBeVisible();
  await expect(page.getByTestId('pos-unknown-scan-code')).toHaveText(UNKNOWN_BARCODE);

  // Immediately scan a valid barcode WITHOUT dismissing or clicking anything -> item added, alert stays open!
  await page.keyboard.type(VALID_BARCODE, { delay: 0 });
  await page.keyboard.press('Enter');

  await expect(page.locator('#pos-cart')).toContainText(`ของเล่นรถตักทราย ${TAG}`);
  await expect(alertBox).toBeVisible();
  await expect(page.getByTestId('pos-unknown-scan-code')).toHaveText(UNKNOWN_BARCODE);

  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await horizontalOverflow(page), `pos unknown alert overflow @ ${s.width}x${s.height}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // Escape dismisses the sticky alert
  await page.keyboard.press('Escape');
  await expect(alertBox).toBeHidden();
});

test('2 & 3. Product edit preserves all 5 wholesale step slots and saves per-product minStockAlert', async ({
  page,
}) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/products');

  const search = page.getByPlaceholder(/ค้นหาชื่อ/);
  await search.fill(TAG);
  const row = page.locator('[data-testid="product-row"]', { hasText: `ของเล่นรถตักทราย ${TAG}` }).first();
  await expect(row).toBeVisible({ timeout: 15_000 });

  await row.getByTestId('product-actions').click();
  await page.getByTestId('product-action-edit').click();

  const dlg = page.getByRole('dialog').filter({ hasText: 'แก้ไขสินค้า' });
  await expect(dlg).toBeVisible();

  // Item 3: Product has 1 saved wholesale step, yet all 5 step boxes must still be rendered!
  for (let stepNo = 1; stepNo <= 5; stepNo++) {
    await expect(dlg.getByLabel(`ราคาส่งขั้น ${stepNo} จำนวนตั้งแต่`)).toBeVisible();
  }
  await expect(dlg.getByLabel('ราคาส่งขั้น 1 จำนวนตั้งแต่')).toHaveValue('6');
  await dlg.getByLabel('ราคาส่งขั้น 2 จำนวนตั้งแต่').fill('12');
  await dlg.getByLabel('ราคาส่งขั้น 2 ราคา').fill('75');

  // Item 2: Set custom per-product minStockAlert = 15 (stock is 11 after 1 sold, > global 5)
  const minInput = dlg.locator('#product-form-min-stock');
  await minInput.fill('15');

  await dlg.getByRole('button', { name: 'บันทึกการแก้ไข' }).click();
  await expect(dlg).toBeHidden({ timeout: 15_000 });

  // Reopen edit dialog and verify minStockAlert=15 and wholesale steps 1..5 persisted!
  await row.getByTestId('product-actions').click();
  await page.getByTestId('product-action-edit').click();
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('#product-form-min-stock')).toHaveValue('15');
  await expect(dlg.getByLabel('ราคาส่งขั้น 1 จำนวนตั้งแต่')).toHaveValue('6');
  await expect(dlg.getByLabel('ราคาส่งขั้น 2 จำนวนตั้งแต่')).toHaveValue('12');
  await expect(dlg.getByLabel('ราคาส่งขั้น 3 จำนวนตั้งแต่')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();

  // Filter by "ใกล้หมด" on /products -> must include this product because stock (11) <= minStockAlert (15)
  await page.getByRole('button', { name: /ใกล้หมด/ }).first().click();
  await expect(page.locator('[data-testid="product-row"]', { hasText: `ของเล่นรถตักทราย ${TAG}` })).toBeVisible();
});

test('4. Thermal barcode label studio (/barcode-labels) supports BARCODE/SKU, retail & wholesale prices, live preview & 3 sizes', async ({
  page,
}) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto(`/barcode-labels?productId=${encodeURIComponent(prodId)}`);

  await expect(page.getByTestId('barcode-labels-page')).toBeVisible();
  await expect(page.getByTestId('barcode-queue-row')).toContainText(`ของเล่นรถตักทราย ${TAG}`);

  const previewCard = page.getByTestId('barcode-sticker-card').first();
  await expect(previewCard).toContainText(`ของเล่นรถตักทราย ${TAG}`);
  await expect(previewCard).toContainText('ปลีก ฿99');
  await expect(previewCard).toContainText('ส่ง ฿85');
  await expect(previewCard).toContainText('6+ คัน ฿80');

  // Switch code source from BARCODE to SKU -> live preview updates barcode text immediately
  await page.getByLabel(`ที่มาบาร์โค้ด ของเล่นรถตักทราย ${TAG}`).selectOption('SKU');
  await expect(previewCard).toContainText(prodSku);

  // Switch preset to 32x25mm (3 columns per row)
  await page.locator('#barcode-preset-select').selectOption('32x25x3');
  await expect(page.getByLabel('จำนวนดวงต่อแถว')).toHaveValue('3');

  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await horizontalOverflow(page), `barcode-labels overflow @ ${s.width}x${s.height}`).toEqual([]);
    expect(await spacingIssues(page, 'main'), `barcode-labels spacing @ ${s.width}x${s.height}`).toEqual([]);
  }
});

test('5 & 6. Sales shifts (/shifts) shows open & closed status, cash movement details, and unified slip with accountName only', async ({
  page,
}) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/shifts');

  await expect(page.getByRole('heading', { name: /กะการขาย/ })).toBeVisible();
  await expect(page.getByTestId('open-shifts-banner')).toContainText(openShiftNumber);

  const openRow = page.locator('table.tbl tbody tr', { hasText: openShiftNumber }).first();
  await expect(openRow).toContainText('กำลังเปิดอยู่');
  await expect(openRow).toContainText('ยังไม่ปิดกะ');

  const closedRow = page.locator('table.tbl tbody tr', { hasText: closedShiftNumber }).first();
  await expect(closedRow).toContainText('ปิดแล้ว · ตรง');

  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await horizontalOverflow(page), `/shifts overflow @ ${s.width}x${s.height}`).toEqual([]);
    expect(await spacingIssues(page, 'main'), `/shifts spacing @ ${s.width}x${s.height}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // Open ShiftDetailDialog on closed shift -> verify cash in/out drawer movements
  await closedRow.getByTestId('shift-detail-btn').click();
  const detailDlg = page.getByTestId('shift-detail-dialog');
  await expect(detailDlg).toBeVisible();
  await expect(detailDlg.getByTestId('shift-cash-movements-table')).toContainText('เติมเหรียญทอนเช้า');
  await expect(detailDlg.getByTestId('shift-cash-movements-table')).toContainText('ซื้อถุงใส่สินค้า');

  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await horizontalOverflow(page), `shift detail overflow @ ${s.width}x${s.height}`).toEqual([]);
    expect(await spacingIssues(page, '[role="dialog"]'), `shift detail spacing @ ${s.width}x${s.height}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // Click พิมพ์ใบสรุปกะ from detail dialog -> opens redesigned ShiftSummaryPdfModal
  await detailDlg.getByRole('button', { name: 'พิมพ์ใบสรุปกะ' }).click();
  const slipDlg = page.getByRole('dialog').filter({ hasText: 'ใบสรุปปิดกะ' });
  await expect(slipDlg).toBeVisible();
  const slipText = (await slipDlg.innerText()).replace(/\s+/g, ' ');
  expect(slipText).toContain('เงินโอนเข้าบัญชีรวม');
  expect(slipText).toContain(`${BANK_ACC_NAME} 99.00`);
  expect(slipText).toContain('รวมเงินโอนทั้งหมด 99.00');
  expect(slipText).not.toContain(BANK_ACC_NO);
});
