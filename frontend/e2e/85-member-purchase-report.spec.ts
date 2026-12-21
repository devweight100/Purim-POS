import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Member purchase report (owner 2026-12-21: "เพิ่มรายงานที่สามารถดูยอดซื้อของสมาชิกแต่ละคน", docs/member-purchase-report.md):
 * Reports > 5. วิเคราะห์ลูกค้า gets "แสดง: ลูกค้าทั้งหมด / เฉพาะสมาชิก", and a member's name opens their purchases for the
 * chosen period: bills, net spending, products bought, bill list and monthly totals (keys 1 / 2 / 3, Esc closes).
 */
test.describe.configure({ mode: 'serial' });

const TAG = `MP${String(Date.now()).slice(-6)}`;
const PHONE = `09${String(Date.now()).slice(-8)}`;
const MEMBER = `ร้านวัสดุก่อสร้างทดสอบรายงานยอดซื้อสมาชิก ${TAG}`;
const PIPE = `ท่อพีวีซีรายงานสมาชิก ${TAG}`;
const GLUE = `กาวทาท่อรายงานสมาชิก ${TAG}`;
let memberId = '';

test.beforeAll(async () => {
  const token = await apiLogin(ADMIN);
  const pipe = await api<{ id: string }>('POST', '/products', token, { name: PIPE, sku: `${TAG}-P`, basePrice: 85, priceLevel1: 85, costPrice: 60, unit: 'เส้น' });
  const glue = await api<{ id: string }>('POST', '/products', token, { name: GLUE, sku: `${TAG}-G`, basePrice: 45, priceLevel1: 45, costPrice: 30, unit: 'กระป๋อง' });
  for (const p of [pipe, glue]) await api('POST', '/inventory/adjust', token, { productId: p.id, type: 'SET', amount: 50, reason: 'ยอดยกมา' });
  memberId = (await api<{ id: string }>('POST', '/customers', token, { name: MEMBER, phone: PHONE })).id;
  const cur = await api<{ id?: string; shift?: { id: string } } | null>('GET', '/shifts/current', token).catch(() => null);
  const shiftId = cur?.id || cur?.shift?.id || (await api<{ shift: { id: string } }>('POST', '/shifts/open', token, { startingCash: 0, terminalId: `e2e-${TAG}` })).shift.id;
  const sell = (items: { productId: string; quantity: number; unitPrice: number }[], method: string) => {
    const total = items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);
    return api('POST', '/orders/checkout', token, { clientOrderId: randomUUID(), shiftId, customerId: memberId, items, payments: [{ method, amount: total }] });
  };
  await sell([{ productId: pipe.id, quantity: 4, unitPrice: 85 }, { productId: glue.id, quantity: 1, unitPrice: 45 }], 'CASH'); // 385
  await sell([{ productId: pipe.id, quantity: 2, unitPrice: 85 }], 'TRANSFER'); // 170
});

test('members-only list, a member opens their bills / products / monthly totals, keyboard and 3 screen sizes', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/reports/customers');
  await expect(page.getByRole('group', { name: 'แสดงลูกค้า' })).toBeVisible();

  // members only: the server is asked with list=members and the walk-in row is gone
  const membersResp = page.waitForResponse((r) => r.url().includes('/api/reports/tabs') && r.url().includes('tab=customers') && r.url().includes('list=members') && r.ok());
  await page.getByRole('button', { name: 'เฉพาะสมาชิก', exact: true }).click();
  const members = (await (await membersResp).json()).customers;
  expect(members.list).toBe('members');
  expect(members.allCustomers.some((c: { id: string }) => c.id === 'GENERAL')).toBe(false);
  await expect(page.getByRole('button', { name: 'เฉพาะสมาชิก', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await page.getByPlaceholder('ค้นหาชื่อ / รหัส / เบอร์โทรลูกค้า').fill(PHONE);
  const open = page.getByTestId('member-purchases-open').filter({ hasText: MEMBER });
  await expect(open).toHaveCount(1);

  // keyboard: focus the name and press Enter
  const detailResp = page.waitForResponse((r) => r.url().includes(`/api/reports/member-purchases?customerId=${memberId}`) && r.url().includes('range=today') && r.ok());
  await open.focus();
  await page.keyboard.press('Enter');
  const detail = await (await detailResp).json();
  expect(detail.summary).toMatchObject({ orderCount: 2, totalSpent: 555, returnedAmount: 0 });

  const dlg = page.getByTestId('member-purchases');
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('heading')).toContainText(MEMBER);
  await expect(dlg.getByTestId('member-bill-count')).toContainText('2');
  await expect(dlg.getByTestId('member-total-spent')).toContainText('555');
  // products: pipe 6 เส้น 510 first, glue 1 กระป๋อง 45
  const prodRows = dlg.getByTestId('member-products').locator('tbody tr');
  await expect(prodRows).toHaveCount(2);
  await expect(prodRows.nth(0)).toContainText(PIPE);
  await expect(prodRows.nth(0)).toContainText('6 เส้น');
  await expect(prodRows.nth(0)).toContainText('510');
  await expect(prodRows.nth(1)).toContainText(GLUE);

  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect({ size, overflow: await horizontalOverflow(page) }).toEqual({ size, overflow: [] });
    expect({ size, spacing: await spacingIssues(page, '[data-testid="member-purchases"]') }).toEqual({ size, spacing: [] });
  }

  // 2 = bills (newest first, payment labels), 3 = monthly totals with the footer equal to the summary
  await page.keyboard.press('2');
  const billRows = dlg.getByTestId('member-bills').locator('tbody tr');
  await expect(billRows).toHaveCount(2);
  await expect(billRows.nth(0)).toContainText('170');
  await expect(billRows.nth(1)).toContainText('385');
  await page.keyboard.press('3');
  await expect(dlg.getByTestId('member-monthly').locator('tbody tr')).toHaveCount(1);
  await expect(dlg.getByTestId('member-monthly').locator('tfoot')).toContainText('555');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.keyboard.press('2');
    expect({ size, overflow: await horizontalOverflow(page) }).toEqual({ size, overflow: [] });
  }

  // Esc closes and gives the focus back to the member's name
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await expect(open).toBeFocused();

  // the period is the page's: yesterday has no bill of this member
  const token = await apiLogin(ADMIN);
  const y = await api<{ summary: { orderCount: number; totalSpent: number } }>('GET', `/reports/member-purchases?customerId=${memberId}&range=yesterday`, token);
  expect(y.summary).toMatchObject({ orderCount: 0, totalSpent: 0 });
});
