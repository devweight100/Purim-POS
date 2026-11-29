import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Multi-bank transfer breakdown & combined sales + debt-collection transfer total on Shift Summary
 * (docs/shift-transfer-breakdown.md):
 * 1. Sales paid by QR PromptPay / bank transfer into multiple receiving bank accounts are listed separately per bank
 *    account on both the mid-shift summary (`/shifts`) and the closed-shift slip (`ShiftSummaryPdfModal`), never merged
 *    under the first bank account.
 * 2. Customer debt settlements paid by QR / transfer and assigned to this shift (`shiftId`) are broken down by bank
 *    account AND summed together with POS transfer sales in "สรุปเงินโอนเข้าบัญชีในกะนี้" ("รวมเงินโอนเข้ากะนี้ทั้งหมด"),
 *    while debt settlements NOT assigned to any shift (`NO_SHIFT`) or cancelled are excluded.
 * 3. `CloseShiftModal` shows the live per-bank transfer breakdown and combined transfer total without affecting
 *    `expectedCash` in the cash drawer, and passes layout/overflow/spacing checks at all 3 standard sizes.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-6);
const TERMINAL = `e2e-shift-tr-${TAG}`;
const BANK_A_NO = `71${TAG.slice(0, 1)}-${TAG.slice(1, 2)}-${TAG.slice(1)}-1`;
const BANK_B_NO = `42${TAG.slice(0, 1)}-${TAG.slice(1, 2)}-${TAG.slice(1)}-2`;

let adminToken = '';
let bankAId = '';
let bankBId = '';
let prodId = '';
let custId = '';
let shiftId = '';
let shiftNumber = '';

test.beforeAll(async () => {
  adminToken = await apiLogin(ADMIN);

  const bankA = await api<{ id: string }>('POST', '/bank-accounts', adminToken, {
    bankName: `ธนาคารกสิกรไทย (KBANK)`,
    bankCode: 'KBANK',
    accountName: `ร้านปุริมวัสดุ บัญชีหลัก ${TAG}`,
    accountNumber: BANK_A_NO,
    isDefault: true,
  });
  bankAId = bankA.id;

  const bankB = await api<{ id: string }>('POST', '/bank-accounts', adminToken, {
    bankName: `ธนาคารไทยพาณิชย์ (SCB)`,
    bankCode: 'SCB',
    accountName: `นายปุริม ใจดี บัญชีสอง ${TAG}`,
    accountNumber: BANK_B_NO,
  });
  bankBId = bankB.id;

  const prod = await api<{ id: string }>('POST', '/products', adminToken, {
    name: `สีทาภายใน 5 แกลลอน ${TAG}`,
    sku: `88566${TAG}01`,
    barcodes: [`88566${TAG}99`],
    unit: 'ถัง',
    costPrice: 100,
    basePrice: 150,
    priceLevel1: 150,
  });
  prodId = prod.id;
  await api('POST', '/inventory/adjust', adminToken, {
    productId: prodId,
    type: 'ADD',
    amount: 200,
    reason: 'สต็อกตั้งต้นทดสอบสรุปกะ',
  });

  const cust = await api<{ id: string }>('POST', '/customers', adminToken, {
    name: `ช่างเกรียงไกร รับเหมา ${TAG}`,
    phone: `086${TAG}9`.slice(0, 10),
    creditLimit: 50000,
    creditTerms: 15,
  });
  custId = cust.id;

  const opened = await api<{ shift: { id: string; shiftNumber: string } }>('POST', '/shifts/open', adminToken, {
    startingCash: 1000,
    terminalId: TERMINAL,
  });
  shiftId = opened.shift.id;
  shiftNumber = opened.shift.shiftNumber;

  const checkout = (qty: number, payments: unknown[], extra: Record<string, unknown> = {}) =>
    api<{ id: string; orderNumber: string }>('POST', '/orders/checkout', adminToken, {
      clientOrderId: randomUUID(),
      shiftId,
      terminalId: TERMINAL,
      items: [{ productId: prodId, quantity: qty, unitPrice: 150 }],
      payments,
      ...extra,
    });

  // Cash sale: 300
  await checkout(2, [{ method: 'CASH', amount: 300 }]);
  // QR sale -> Bank A (KBANK): 450
  await checkout(3, [{ method: 'QR_PROMPTPAY', amount: 450, bankAccountId: bankAId }]);
  // QR sale -> Bank B (SCB): 600
  await checkout(4, [{ method: 'QR_PROMPTPAY', amount: 600, bankAccountId: bankBId }]);
  // Transfer sale -> Bank B (SCB): 150 (total Bank B sales = 750; total transfer sales = 1,200)
  await checkout(1, [{ method: 'TRANSFER', amount: 150, bankAccountId: bankBId }]);
  // Credit sale: 1,500
  const creditOrder = await checkout(10, [{ method: 'CREDIT_DEBT', amount: 1500 }], { customerId: custId });

  // Debt collections in this shift:
  // - 500 TRANSFER -> Bank B (SCB)
  // - 200 QR_PROMPTPAY -> Bank A (KBANK)
  // - 100 CASH -> drawer
  // Plus 150 TRANSFER with NO_SHIFT (must NOT appear in this shift's transfer summary)
  await api('POST', `/debts/${creditOrder.id}/pay`, adminToken, {
    amount: 500,
    paymentMethod: 'TRANSFER',
    bankAccountId: bankBId,
    clientPaymentId: randomUUID(),
    shiftId,
    shiftChoice: 'POS',
  });
  await api('POST', `/debts/${creditOrder.id}/pay`, adminToken, {
    amount: 200,
    paymentMethod: 'QR_PROMPTPAY',
    bankAccountId: bankAId,
    clientPaymentId: randomUUID(),
    shiftId,
    shiftChoice: 'POS',
  });
  await api('POST', `/debts/${creditOrder.id}/pay`, adminToken, {
    amount: 100,
    paymentMethod: 'CASH',
    clientPaymentId: randomUUID(),
    shiftId,
    shiftChoice: 'POS',
  });
  await api('POST', `/debts/${creditOrder.id}/pay`, adminToken, {
    amount: 150,
    paymentMethod: 'TRANSFER',
    bankAccountId: bankAId,
    clientPaymentId: randomUUID(),
    shiftChoice: 'NONE',
  });
});

test('mid-shift summary on /shifts and POS close-shift flow show per-bank transfers and combined transfer total at all 3 sizes', async ({
  page,
}) => {
  await page.addInitScript((term) => {
    localStorage.setItem('pos-terminal-id', term);
  }, TERMINAL);
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });

  // 1. Back-office /shifts -> open mid-shift slip
  await page.goto('/shifts');
  const row = page.locator('table tbody tr').filter({ hasText: shiftNumber }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.getByRole('button').last().click();

  const midSlip = page.getByRole('dialog').filter({ hasText: 'ใบสรุปปิดกะ' });
  await expect(midSlip).toBeVisible();
  const midText = (await midSlip.innerText()).replace(/\s+/g, ' ');
  // Sales breakdown per bank: KBANK 450.00, SCB 750.00
  expect(midText).toContain(`ธนาคารกสิกรไทย (KBANK) (${BANK_A_NO}) 450.00`);
  expect(midText).toContain(`ธนาคารไทยพาณิชย์ (SCB) (${BANK_B_NO}) 750.00`);
  // Debt transfer breakdown per bank: KBANK 200.00, SCB 500.00
  expect(midText).toContain(`ธนาคารกสิกรไทย (KBANK) (${BANK_A_NO}) 200.00`);
  expect(midText).toContain(`ธนาคารไทยพาณิชย์ (SCB) (${BANK_B_NO}) 500.00`);
  // Combined transfer summary section: 1,200.00 sales + 700.00 debt = 1,900.00 grand total (KBANK 650.00 + SCB 1,250.00)
  expect(midText).toContain('สรุปเงินโอนเข้าบัญชีในกะนี้');
  expect(midText).toContain('โอนจากการขายหน้าร้าน 1,200.00');
  expect(midText).toContain('โอนรับชำระลูกหนี้เข้ากะนี้ 700.00');
  expect(midText).toContain(`ธนาคารกสิกรไทย (KBANK) (${BANK_A_NO}) 650.00`);
  expect(midText).toContain('(ขาย 450.00 + รับหนี้ 200.00)');
  expect(midText).toContain(`ธนาคารไทยพาณิชย์ (SCB) (${BANK_B_NO}) 1,250.00`);
  expect(midText).toContain('(ขาย 750.00 + รับหนี้ 500.00)');
  expect(midText).toContain('รวมเงินโอนเข้ากะนี้ทั้งหมด 1,900.00');
  // Cash drawer section on /shifts also cleanly separates + รับชำระหนี้เงินสด 100.00
  expect(midText).toContain('+ รับชำระหนี้เงินสด 100.00');
  expect(midText).toContain('เงินสดที่ควรมี 1,400.00');

  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await horizontalOverflow(page), `mid-shift slip overflow @ ${s.width}x${s.height}`).toEqual([]);
    expect(await spacingIssues(page, '[role="dialog"]'), `mid-shift slip spacing @ ${s.width}x${s.height}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.keyboard.press('Escape');
  await expect(midSlip).toBeHidden();

  // 2. POS -> CloseShiftModal shows live transfer summary card + expected cash 1,400.00, then closed slip preserves per-bank breakdown
  await page.goto('/pos');
  const shiftDlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await shiftDlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor({ timeout: 20_000 });
  if (await shiftDlg.isVisible()) {
    await shiftDlg.getByRole('button', { name: 'ใช้กะนี้ต่อที่เครื่องนี้' }).first().click();
    await expect(shiftDlg).toBeHidden();
  }

  await page.getByRole('button', { name: 'ปิดกะ' }).first().click();
  const closeDlg = page.getByRole('dialog').filter({ hasText: 'ปิดกะการขาย (Close Shift)' });
  await expect(closeDlg).toBeVisible();
  await expect(closeDlg).toContainText('฿1,400.00');

  const trCard = closeDlg.getByTestId('close-shift-transfer-summary');
  await expect(trCard).toBeVisible();
  await expect(trCard).toContainText('฿1,900.00');
  await expect(trCard).toContainText('฿1,200.00');
  await expect(trCard).toContainText('฿700.00');
  await expect(trCard).toContainText(BANK_A_NO);
  await expect(trCard).toContainText('฿650.00');
  await expect(trCard).toContainText(BANK_B_NO);
  await expect(trCard).toContainText('฿1,250.00');

  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await horizontalOverflow(page), `close-shift dialog overflow @ ${s.width}x${s.height}`).toEqual([]);
    expect(await spacingIssues(page, '[role="dialog"]'), `close-shift dialog spacing @ ${s.width}x${s.height}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // Count cash = 1400 and press Enter (keyboard-first submit)
  const cashInput = closeDlg.getByLabel('ยอดเงินสดที่นับได้จริง');
  await cashInput.fill('1400');
  await cashInput.press('Enter');
  await expect(closeDlg).toBeHidden();

  const closedSlip = page.getByRole('dialog').filter({ hasText: 'ใบสรุปปิดกะ' });
  await expect(closedSlip).toBeVisible();
  const closedText = (await closedSlip.innerText()).replace(/\s+/g, ' ');
  expect(closedText).toContain(`ธนาคารกสิกรไทย (KBANK) (${BANK_A_NO}) 450.00`);
  expect(closedText).toContain(`ธนาคารไทยพาณิชย์ (SCB) (${BANK_B_NO}) 750.00`);
  expect(closedText).toContain(`ธนาคารกสิกรไทย (KBANK) (${BANK_A_NO}) 650.00`);
  expect(closedText).toContain(`ธนาคารไทยพาณิชย์ (SCB) (${BANK_B_NO}) 1,250.00`);
  expect(closedText).toContain('รวมเงินโอนเข้ากะนี้ทั้งหมด 1,900.00');
  expect(closedText).toContain('ผลต่าง (ครบพอดี) 0.00');

  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await horizontalOverflow(page), `closed-shift slip overflow @ ${s.width}x${s.height}`).toEqual([]);
    expect(await spacingIssues(page, '[role="dialog"]'), `closed-shift slip spacing @ ${s.width}x${s.height}`).toEqual([]);
  }
});
