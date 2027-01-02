import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ADMIN, FRONTEND_URL } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Sales bill history visual priority (docs/bill-history-priority.md):
 * Customer name, total amount, and date/time lead prominently across all 3 sales-history views
 * (/m Bills tab, back-office /orders, and POS Ctrl+H OrderHistoryModal), while bill number stays
 * visible in a de-emphasized trailing/bottom position.
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString(36).slice(-5);
const CUST_NAME = `เจ๊พร ร้านวัสดุก่อสร้าง ${TAG}`;
let orderNo = '';

test.beforeAll(async () => {
  const token = await apiLogin(ADMIN);
  const prod = await api<{ id: string }>('POST', '/products', token, {
    name: `สินค้าทดสอบลำดับบิล ${TAG}`,
    basePrice: 450,
    priceLevel1: 450,
    unit: 'ชิ้น',
    stockQuantity: 30,
  });
  const cust = await api<{ id: string }>('POST', '/customers', token, {
    name: CUST_NAME,
    phone: `08${String(Date.now()).slice(-8)}`,
    creditLimit: 50000,
    creditTerms: 15,
  });

  let shiftId = '';
  try {
    shiftId = (await api<{ shift: { id: string } }>('POST', '/shifts/open', token, { startingCash: 500, terminalId: `pw-bh-${TAG}` })).shift.id;
  } catch {
    shiftId = (await api<{ shift?: { id: string } } | null>('GET', `/shifts/current?terminalId=pw-bh-${TAG}`, token))?.shift?.id || '';
  }

  const created = await api<{ orderNumber: string }>('POST', '/orders/checkout', token, {
    clientOrderId: randomUUID(),
    shiftId,
    customerId: cust.id,
    items: [{ productId: prod.id, quantity: 2, unitPrice: 450 }],
    payments: [{ method: 'CREDIT_DEBT', amount: 900 }],
  });
  orderNo = created.orderNumber;
});

test('/m Bills tab: customer name, total amount, and date/time lead above de-emphasized bill number', async ({ browser }) => {
  const ctx = await browser.newContext({
    baseURL: FRONTEND_URL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();

  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/m$/);
  await page.getByTestId('tab-bills').click();

  const row = page.getByTestId('bill-row').filter({ hasText: CUST_NAME }).first();
  await expect(row).toBeVisible();
  await expect(row.getByTestId('bill-customer')).toHaveText(CUST_NAME);
  await expect(row.getByTestId('bill-total')).toHaveText('฿900.00');
  await expect(row.getByTestId('bill-number')).toContainText(orderNo);

  const metrics = await row.evaluate((el) => {
    const c = el.querySelector('[data-testid="bill-customer"]')!;
    const dt = el.querySelector('[data-testid="bill-datetime"]')!;
    const num = el.querySelector('[data-testid="bill-number"]')!;
    const tot = el.querySelector('[data-testid="bill-total"]')!;
    return {
      custTop: c.getBoundingClientRect().top,
      dtTop: dt.getBoundingClientRect().top,
      numTop: num.getBoundingClientRect().top,
      custSize: parseFloat(getComputedStyle(c).fontSize),
      totSize: parseFloat(getComputedStyle(tot).fontSize),
      dtSize: parseFloat(getComputedStyle(dt).fontSize),
      numSize: parseFloat(getComputedStyle(num).fontSize),
    };
  });
  // Top-to-bottom order: customer -> date/time -> muted bill number
  expect(metrics.custTop).toBeLessThan(metrics.dtTop);
  expect(metrics.dtTop).toBeLessThan(metrics.numTop);
  expect(metrics.custSize).toBeGreaterThanOrEqual(17);
  expect(metrics.totSize).toBeGreaterThanOrEqual(19);
  expect(metrics.dtSize).toBeGreaterThan(metrics.numSize);
  expect(metrics.numSize).toBeLessThanOrEqual(13);

  for (const vp of [{ width: 360, height: 740 }, { width: 390, height: 844 }, { width: 820, height: 1180 }, ...SIZES]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `/m bills overflow at ${vp.width}`).toEqual([]);
  }
  await ctx.close();
});

test('/orders and POS Ctrl+H: Customer, Total, and Date/Time lead columns; Bill Number is trailing & muted; no overflow', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);

  // 1. POS Ctrl+H OrderHistoryModal
  const shiftDlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  // wait for the shift check itself (the scan box exists before it answers; the open-shift dialog may come later and
  // would cover the history dialog)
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
  await page.keyboard.press('Control+h');
  const hist = page.getByRole('dialog').filter({ hasText: 'ประวัติการขาย' });
  await expect(hist).toBeVisible();
  await expect(hist.locator('thead th').first()).toBeVisible();

  const posHeaders = await hist.locator('thead th').evaluateAll((ths) =>
    ths.filter((t) => (t as HTMLElement).offsetParent !== null).map((t) => t.textContent?.trim() || ''),
  );
  expect(posHeaders.slice(0, 3)).toEqual(['ลูกค้า', 'รวมทั้งสิ้น', 'วันที่ / เวลา']);
  expect(posHeaders[posHeaders.length - 2]).toBe('เลขที่บิล');

  const posRow = hist.locator('tbody tr').filter({ hasText: CUST_NAME }).first();
  await expect(posRow).toBeVisible();
  await expect(posRow).toContainText('฿900.00');
  await expect(posRow).toContainText('เงินเชื่อ');
  await expect(posRow.getByTestId('pos-hist-col-number')).toContainText(orderNo);

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `POS Ctrl+H overflow at ${size.width}`).toEqual([]);
  }
  // the search is cleared when the window closes (owner 2027-01-02, docs/pos-history-search-reset.md)
  await page.setViewportSize(SIZES[0]);
  const histSearch = hist.getByPlaceholder('ค้นหาชื่อลูกค้า, ค้นหาเลขที่บิล...');
  await histSearch.fill('ไม่มีบิลนี้แน่นอน');
  await expect(posRow).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(hist).toBeHidden();
  await page.keyboard.press('Control+h');
  await expect(hist).toBeVisible();
  await expect(histSearch).toHaveValue('');
  await expect(posRow).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(hist).toBeHidden();

  // 2. Back-office /orders
  await page.setViewportSize(SIZES[0]);
  await page.goto('/orders');
  const table = page.locator('main table.tbl');
  await expect(table).toBeVisible();

  const officeHeaders = await table.locator('thead th').evaluateAll((ths) =>
    ths
      .filter((t) => (t as HTMLElement).offsetParent !== null)
      .map((t) => t.textContent?.trim() || '')
      .filter((t) => t !== '#'),
  );
  expect(officeHeaders.slice(0, 3)).toEqual(['ลูกค้า / ผู้ซื้อ', 'ยอดสุทธิ', 'วันที่ / เวลา']);
  expect(officeHeaders[officeHeaders.length - 2]).toBe('เลขที่บิล');

  const officeRow = table.locator('tbody tr').filter({ hasText: CUST_NAME }).first();
  await expect(officeRow).toBeVisible();
  await expect(officeRow.getByTestId('orders-col-total')).toHaveText('฿900.00');
  await expect(officeRow.getByTestId('orders-col-number')).toHaveText(orderNo);

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `/orders overflow at ${size.width}`).toEqual([]);
  }
});
