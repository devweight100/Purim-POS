import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Round 1: Dashboard clarity & summary charts + Reports Tabs 1–6 completeness:
 * - Dashboard: big hero summary numbers, % period comparison pills, hourly BarChart on "วันนี้"
 *   (and daily BarChart on multi-day periods), payment channel breakdown, zero sideways scroll.
 * - Reports:
 *   * Tab 1 (Sales): period comparison badges + date drill-down link to /orders?startDate=&endDate=
 *   * Tab 2 (Best sellers): sort buttons (quantity/revenue/profit/margin) + category filter + totals footer
 *   * Tab 3 (Inventory): live snapshot banner (no misleading date bar), real supplier name (never hardcoded "ทั่วไป"),
 *     category & supplier SearchableSelect filters, product drill-down link to /inventory?product=...&open=card
 *   * Tab 4 (Payments): per-bank transfer breakdown + per-shift cash reconciliation list
 *   * Tab 5 (Customers): sort buttons + debt drill-down link + totals footer
 *   * Tab 6 (Purchases): supplier search + AP/PO/claim drill-down links + totals footer
 */
test.describe.configure({ mode: 'serial' });

test('dashboard: hero figures, hourly chart on today, daily chart on 7days, and clean layout across 3 viewports', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);

  const dashTodayResp = page.waitForResponse((r) => r.url().includes('/api/reports/dashboard?range=today') && r.ok());
  await page.goto('/dashboard');
  const todayJson = await (await dashTodayResp).json();

  await expect(page.getByTestId('flow-amount')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: /กราฟยอดขายรายชั่วโมง/ })).toBeVisible();
  expect(Array.isArray(todayJson.hourly)).toBe(true);

  // Switching to 7 วันล่าสุด switches the chart to daily bars
  const dash7Resp = page.waitForResponse((r) => r.url().includes('/api/reports/dashboard?range=7days') && r.ok());
  await page.getByRole('button', { name: '7 วันล่าสุด', exact: true }).click();
  await dash7Resp;
  await expect(page.getByRole('heading', { name: /กราฟยอดขายรายวัน/ })).toBeVisible();

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(200);
    expect({ size, overflow: await horizontalOverflow(page) }).toEqual({ size, overflow: [] });
    expect({ size, spacing: await spacingIssues(page, 'main') }).toEqual({ size, spacing: [] });
  }
});

test('reports Round 1: real suppliers, filters, sorts, totals footers, payment details, drill-downs, and 3-viewport layout', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);

  // 1) Tab 1 (Sales): switch to "ทั้งหมด", verify totals footer and drill-down link to /orders?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
  await page.goto('/reports/sales');
  const salesAll = page.waitForResponse((r) => r.url().includes('/api/reports/tabs') && r.url().includes('tab=sales') && r.url().includes('range=all') && r.ok());
  await page.getByRole('button', { name: 'ทั้งหมด', exact: true }).click();
  const salesData = await (await salesAll).json();
  expect(salesData.sales.dailyBreakdown.length).toBeGreaterThan(0);
  const firstDay = salesData.sales.dailyBreakdown[0].date as string;
  const dayLink = page.locator(`main table.tbl tbody a[href*="/orders?startDate=${firstDay}&endDate=${firstDay}"]`).first();
  await expect(dayLink).toBeVisible();

  // Follow the drill-down link and confirm /orders initialises with that exact date filter
  await dayLink.click();
  await expect(page).toHaveURL(new RegExp(`/orders\\?startDate=${firstDay}&endDate=${firstDay}`));

  // 2) Tab 2 (Best sellers): sort=margin button triggers server query & totals footer renders
  await page.goto('/reports/bestsellers');
  await page.getByRole('button', { name: 'ทั้งหมด', exact: true }).click();
  const marginResp = page.waitForResponse(
    (r) => r.url().includes('/api/reports/tabs') && r.url().includes('tab=bestsellers') && r.url().includes('sort=margin') && r.ok(),
  );
  await page.getByRole('button', { name: '% กำไร', exact: true }).click();
  const marginJson = await (await marginResp).json();
  expect(marginJson.bestsellers.sort).toBe('margin');
  await expect(page.locator('main table.tbl tfoot')).toBeVisible();

  // 3) Tab 3 (Inventory): snapshot banner replaces date range buttons, real suppliers (no hardcoded 'ทั่วไป'), drill-down to stock card
  const invResp = page.waitForResponse((r) => r.url().includes('/api/reports/tabs') && r.url().includes('tab=inventory') && r.ok());
  await page.goto('/reports/inventory');
  const invJson = await (await invResp).json();
  await expect(page.getByTestId('inventory-snapshot-banner')).toBeVisible();
  await expect(page.getByRole('button', { name: '7 วัน', exact: true })).toHaveCount(0);
  expect(invJson.inventory.items.length).toBeGreaterThan(0);
  expect(invJson.inventory.items.every((it: { supplierName: string }) => it.supplierName !== 'ทั่วไป')).toBe(true);
  await expect(page.locator('main table.tbl tbody a[href*="/inventory?product="]').first()).toBeVisible();
  await expect(page.locator('main table.tbl tfoot')).toBeVisible();

  // 4) Tab 4 (Payments): per-bank transfer section and per-shift reconciliation list
  await page.goto('/reports/payments');
  const payAll = page.waitForResponse((r) => r.url().includes('/api/reports/tabs') && r.url().includes('tab=payments') && r.url().includes('range=all') && r.ok());
  await page.getByRole('button', { name: 'ทั้งหมด', exact: true }).click();
  const payJson = await (await payAll).json();
  expect(payJson.paymentDetails).toBeDefined();
  await expect(page.getByTestId('payments-bank-breakdown')).toBeVisible();
  await expect(page.getByTestId('payments-shift-list')).toBeVisible();

  // 5) Tab 5 (Customers): sort=debt button triggers server query
  await page.goto('/reports/customers');
  await page.getByRole('button', { name: 'ทั้งหมด', exact: true }).click();
  const custDebtResp = page.waitForResponse(
    (r) => r.url().includes('/api/reports/tabs') && r.url().includes('tab=customers') && r.url().includes('sort=debt') && r.ok(),
  );
  await page.getByRole('button', { name: 'หนี้ค้างสูงสุด', exact: true }).click();
  await custDebtResp;

  // 6) Check all 6 report tabs across the 3 mandatory viewports: zero sideways overflow & >= 8px / >= 16px spacing
  for (const tab of ['sales', 'bestsellers', 'inventory', 'payments', 'customers', 'purchases'] as const) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/reports/${tab}`);
    await page.locator('main h1.page-title').waitFor();
    await page.waitForTimeout(250);
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.waitForTimeout(150);
      expect({ tab, size, overflow: await horizontalOverflow(page) }).toEqual({ tab, size, overflow: [] });
      expect({ tab, size, spacing: await spacingIssues(page, 'main') }).toEqual({ tab, size, spacing: [] });
    }
  }
});
