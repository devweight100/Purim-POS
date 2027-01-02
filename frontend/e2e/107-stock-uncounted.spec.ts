import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2027-01-02 (docs/stock-uncounted.md): the stock of most products was typed as 999 until they are counted;
 * "ยังไม่ได้นับ" replaces that. A button on the ยังไม่ได้นับ list shows the 999 products first (the owner unticks one that
 * really has 999), then marks them; the first count is the opening stock.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAMES = { a: `สีรองพื้นยังไม่นับ ${TAG}`, b: `แปรงทาสียังไม่นับ ${TAG}`, real: `ตะปูมี999จริง ${TAG}` };
let admin = '';
const ids: Record<string, string> = {};

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  for (const [k, name] of Object.entries(NAMES)) {
    ids[k] = (await api<{ id: string }>('POST', '/products', admin, { name, unit: 'ชิ้น', basePrice: 30, priceLevel1: 30, costPrice: 10 })).id;
    await api('POST', '/inventory/adjust', admin, { productId: ids[k], type: 'SET', amount: 999, reason: 'ตั้งไว้ก่อน' });
  }
});

test('ยังไม่ได้นับ: review the 999 products, untick one, mark; chip on the row; the first count is ยอดตั้งต้น', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/products');
  await page.getByRole('button', { name: 'ยังไม่ได้นับ', exact: true }).click();
  await page.getByTestId('uncounted-mark-open').click();
  const dialog = page.getByTestId('uncounted-mark-dialog');
  const rows = dialog.getByTestId('uncounted-candidate');
  await expect(rows.filter({ hasText: NAMES.a })).toContainText('999');
  await expect(rows.filter({ hasText: NAMES.real })).toBeVisible();
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  // every one is ticked; the one that really has 999 is unticked
  await dialog.getByLabel(NAMES.real, { exact: true }).uncheck();
  const all = await rows.count();
  await expect(dialog.getByTestId('uncounted-mark-submit')).toHaveText(`เปลี่ยนเป็นยังไม่ได้นับ ${(all - 1).toLocaleString()} รายการ`);
  await dialog.getByTestId('uncounted-mark-submit').click();
  await expect(dialog).toBeHidden();

  await page.getByLabel(/^ค้นหาสินค้า/).fill(TAG);
  const row = (name: string) => page.locator('[data-testid="product-row"]').filter({ hasText: name });
  await expect(row(NAMES.a).getByTestId('product-uncounted-chip')).toHaveText('ยังไม่ได้นับ');
  await expect(row(NAMES.b)).toBeVisible();
  await expect(row(NAMES.real)).toHaveCount(0);
  expect((await api<{ stockUncounted: boolean }>('GET', `/products/${ids.real}`, admin)).stockUncounted).toBe(false);

  // first count: the opening stock on the stock card, the chip is gone
  await api('POST', '/inventory/adjust', admin, { productId: ids.a, type: 'SET', amount: 12, reason: 'นับจริง' });
  await page.reload();
  await page.getByRole('button', { name: 'ยังไม่ได้นับ', exact: true }).click();
  await page.getByLabel(/^ค้นหาสินค้า/).fill(TAG);
  await expect(row(NAMES.b)).toBeVisible();
  await expect(row(NAMES.a)).toHaveCount(0);
  await page.goto(`/inventory?product=${ids.a}&open=card`);
  await expect(page.getByText('ยอดตั้งต้น (นับครั้งแรก)').first()).toBeVisible();
});
