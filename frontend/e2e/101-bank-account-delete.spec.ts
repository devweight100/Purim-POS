import { randomUUID } from 'crypto';
import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';

/**
 * Owner 2026-12-29 "ทำให้ลบ บัญชีธนาคารได้ด้วย เพราะมีบัญชีที่เลิกใช้ด้วย" (docs/bank-account-delete.md):
 * a never-used account is deleted; a used one is "เลิกใช้" (kept for old records, not offered for payments).
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);

test('accounts page: never used -> deleted; used -> "เลิกใช้แล้ว" card, then "กลับมาใช้"', async ({ page }) => {
  const A = await apiLogin(ADMIN);
  const unused = await api<{ id: string }>('POST', '/bank-accounts', A, { bankName: 'กรุงไทย', accountName: `ลบได้ ${TAG}`, accountNumber: `801-${TAG}-1` });
  const used = await api<{ id: string }>('POST', '/bank-accounts', A, { bankName: 'ออมสิน', accountName: `เลิกใช้ ${TAG}`, accountNumber: `802-${TAG}-2` });
  const money = (await api<{ id: string; bankAccountId: string | null }[]>('GET', '/finance/accounts', A)).find((a) => a.bankAccountId === used.id)!;
  await api('POST', `/finance/accounts/${money.id}/opening`, A, { clientId: randomUUID(), amount: 0 }); // a ledger row: "used"

  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/accounts');
  const card = (no: string) => page.getByTestId('account-card').filter({ hasText: no });
  const remove = async (no: string) => {
    await card(no).getByRole('button', { name: 'เพิ่มเติม' }).click();
    await page.getByRole('menuitem', { name: 'ลบบัญชีนี้' }).click();
    await expect(page.getByText('ระบบจะ "เลิกใช้" แทนการลบ')).toBeVisible();
    await page.getByRole('button', { name: 'ลบบัญชี', exact: true }).click();
  };

  await remove(`801-${TAG}-1`);
  await expect(page.getByText(`ลบบัญชี กรุงไทย 801-${TAG}-1 แล้ว`)).toBeVisible();
  await expect(card(`801-${TAG}-1`)).toHaveCount(0);
  expect((await api<{ id: string }[]>('GET', '/bank-accounts', A)).some((b) => b.id === unused.id)).toBe(false);

  await remove(`802-${TAG}-2`);
  await expect(page.getByText(`เลิกใช้บัญชี ออมสิน 802-${TAG}-2 แล้ว (เก็บไว้ในประวัติ)`)).toBeVisible();
  await expect(card(`802-${TAG}-2`).getByTestId('account-retired')).toHaveText('เลิกใช้แล้ว');
  await expect(card(`802-${TAG}-2`).getByRole('button', { name: 'เพิ่มเติม' })).toHaveCount(0);
  expect((await api<{ id: string; isActive: boolean }[]>('GET', '/bank-accounts', A)).find((b) => b.id === used.id)?.isActive).toBe(false);

  await card(`802-${TAG}-2`).getByTestId('account-reactivate').click();
  await expect(page.getByText('กลับมาใช้บัญชีนี้แล้ว')).toBeVisible();
  await expect(card(`802-${TAG}-2`).getByTestId('account-retired')).toHaveCount(0);
  // leave it retired so later specs see one in the data
  await api('DELETE', `/bank-accounts/${used.id}`, A);
});
