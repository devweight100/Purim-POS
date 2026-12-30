import { randomUUID } from 'crypto';
import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { SIZES, horizontalOverflow } from './layout';

/**
 * Owner 2026-12-30 (docs/transfer-receipts-report.md): "ทำรายงานรับเงินตามช่องทางชำระ แสดงมาเลยว่าลูกค้าคนไหนโอนเงินเข้า
 * บัญชีไหนบ้าง ในเอกสารรับชำระหนี้ก็ให้ระบุเลขบัญชีด้วยว่าโอนเข้าบัญชีไหน".
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-6);
const CUSTOMER = `ลูกค้าโอนเข้าบัญชี ${TAG}`;
let ACCOUNT_NO = '';
let BANK_NAME = '';
let A = '';
let receiptNo = '';

test.beforeAll(async () => {
  A = await apiLogin(ADMIN);
  // the shop's default account (one is made only on an empty database): a second active account would make the
  // POS ask which account for every QR, which later specs (14, 32) do not expect
  type Bank = { id: string; bankName: string; accountNumber: string; isDefault: boolean; isActive?: boolean };
  const banks = (await api<Bank[]>('GET', '/bank-accounts', A)).filter((b) => b.isActive !== false);
  const bank = banks.find((b) => b.isDefault) ?? banks[0] ?? (await api<Bank>('POST', '/bank-accounts', A, { bankName: 'ไทยพาณิชย์', accountName: `ร้านรับโอน ${TAG}`, accountNumber: `903-${TAG}-7` }));
  ACCOUNT_NO = bank.accountNumber;
  BANK_NAME = bank.bankName;
  const product = await api<{ id: string }>('POST', '/products', A, { name: `สินค้าโอน ${TAG}`, unit: 'ชิ้น', basePrice: 250, priceLevel1: 250, costPrice: 100 });
  await api('POST', '/inventory/adjust', A, { productId: product.id, type: 'ADD', amount: 20, reason: 'ปรับยอดเริ่มต้น' });
  const cust = await api<{ id: string }>('POST', '/customers', A, { name: CUSTOMER, phone: `087${TAG}1`, creditLimit: 10000, creditTerms: 30 });
  const shift = await api<{ shift?: { id: string }; id?: string }>('POST', '/shifts/open', A, { startingCash: 0, terminalId: `e2e-transfer-${TAG}` });
  const order = await api<{ id: string }>('POST', '/orders/checkout', A, {
    clientOrderId: randomUUID(), shiftId: shift.shift?.id || shift.id!, customerId: cust.id,
    items: [{ productId: product.id, quantity: 4, unitPrice: 250 }], payments: [{ method: 'CREDIT_DEBT', amount: 1000 }],
  });
  const paid = await api<{ payment: { receiptNo: string } }>('POST', `/debts/${order.id}/pay`, A, {
    clientPaymentId: randomUUID(), amount: 400, paymentMethod: 'TRANSFER', bankAccountId: bank.id, shiftChoice: 'NONE',
  });
  receiptNo = paid.payment.receiptNo;
});

test('debt receipt (slip and A4) says which account the transfer went into', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/debts');
  await page.getByPlaceholder(/ค้นหาตามเลขที่บิล/).fill(CUSTOMER);
  await page.getByRole('row').filter({ hasText: CUSTOMER }).getByRole('button', { name: 'ประวัติ' }).click();
  const history = page.getByRole('dialog');
  await history.getByRole('button', { name: 'สลิป' }).first().click();
  const slip = page.getByRole('dialog').filter({ hasText: receiptNo });
  await expect(slip).toContainText('บัญชีรับเงิน');
  await expect(slip).toContainText(`${BANK_NAME} ${ACCOUNT_NO}`);
  await slip.getByTestId('debt-receipt-a4-btn').click();
  await expect(page.getByTestId('a4-receiving-account').first()).toContainText(`เข้าบัญชี ${BANK_NAME} ${ACCOUNT_NO}`);
});

test('payments report: who transferred into which account, filter by account, no sideways scroll', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/reports/payments');
  const box = page.getByTestId('transfer-receipts');
  const row = box.getByTestId('transfer-receipt-row').filter({ hasText: receiptNo });
  await expect(row).toContainText(CUSTOMER);
  await expect(row).toContainText(ACCOUNT_NO);
  await expect(row).toContainText('รับชำระหนี้');
  await expect(row).toContainText('400.00');
  // only this account: only its lines, the total is theirs
  const select = box.getByTestId('transfer-receipts-account');
  const value = await select.locator('option', { hasText: ACCOUNT_NO }).getAttribute('value');
  await select.selectOption(value!);
  const rows = box.getByTestId('transfer-receipt-row');
  await expect(rows.filter({ hasText: receiptNo })).toHaveCount(1);
  const n = await rows.count();
  for (let i = 0; i < n; i++) await expect(rows.nth(i)).toContainText(ACCOUNT_NO);
  // search by customer
  await select.selectOption('');
  await box.getByTestId('transfer-receipts-search').fill(CUSTOMER);
  await expect(box.getByTestId('transfer-receipt-row')).toHaveCount(1);
  await expect(box.getByTestId('transfer-receipts-total')).toContainText('400.00');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
});
