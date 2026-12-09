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
