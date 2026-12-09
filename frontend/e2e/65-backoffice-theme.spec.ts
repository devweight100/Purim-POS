import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { uiLogin } from './helpers';

/**
 * Back-office readability round (owner 2026-12-09, docs/ui-style.md):
 * - back-office routes mark <html data-area="backoffice"> from the first paint; POS / shop / login are not marked;
 * - in the back office: blue brand (#2563eb) and the larger type scale; POS keeps indigo and its sizes.
 */
test.describe.configure({ mode: 'serial' });

async function login(page: Page) {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);
}

test('area marker: set before the first paint on a back-office page, removed on the way to POS', async ({ page }) => {
  await login(page);
  // record the marker as soon as the DOM is parsed (before hydration)
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      (window as unknown as { __areaAtDcl?: string }).__areaAtDcl = document.documentElement.dataset.area || 'none';
    });
  });
  await page.goto('/products');
  expect(await page.evaluate(() => (window as unknown as { __areaAtDcl?: string }).__areaAtDcl)).toBe('backoffice');
  await expect(page.locator('main h1').first()).toBeVisible();
  // client-side navigation to POS through the sidebar POS button
  await page.getByRole('link', { name: /หน้าขายหน้าร้าน \(POS\)/ }).first().click();
  await expect(page).toHaveURL(/\/pos/);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.area ?? null)).toBeNull();
});

async function tableStyle(page: Page) {
  await page.locator('main table.tbl > tbody > tr').first().waitFor();
  return page.evaluate(() => {
    const fs = (sel: string) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).fontSize : null;
    };
    return { td: fs('main table.tbl > tbody > tr > td:nth-child(3)'), th: fs('main table.tbl > thead > tr > th:nth-child(3)'), title: fs('main h1.page-title') };
  });
}

test('back office: larger type scale and blue brand; smaller step below 1280 px', async ({ page }) => {
  await login(page);
  await page.goto('/products');
  expect(await tableStyle(page)).toEqual({ td: '16px', th: '14.5px', title: '25px' });
  const add = page.getByRole('button', { name: /เพิ่มสินค้าใหม่/ }).first();
  await expect(add).toHaveCSS('background-color', 'rgb(37, 99, 235)');
  await page.setViewportSize({ width: 1093, height: 614 });
  await page.waitForTimeout(200);
  expect(await tableStyle(page)).toEqual({ td: '15px', th: '14px', title: '25px' });
});

test('POS keeps indigo and its type scale', async ({ page }) => {
  await login(page);
  await page.goto('/pos');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.area ?? null)).toBeNull();
  const tokens = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const probe = document.createElement('div');
    probe.className = 'bg-indigo-600 text-body';
    document.body.appendChild(probe);
    const p = getComputedStyle(probe);
    const out = { primary: cs.getPropertyValue('--primary').trim(), indigo: p.backgroundColor, body: p.fontSize };
    probe.remove();
    return out;
  });
  expect(tokens).toEqual({ primary: '#4f46e5', indigo: tokens.indigo, body: '14px' });
  expect(tokens.indigo).not.toBe('rgb(37, 99, 235)');
});
