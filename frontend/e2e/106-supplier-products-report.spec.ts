import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2027-01-02 (docs/supplier-products-report.md): "เพิ่มรายงานสินค้าตามผู้จำหน่าย และตอนทำ PO ให้ดูสินค้าทั้งหมดของผู้จำหน่าย
 * นั้นได้ เพื่อดูว่าต้องสั่งอะไรบ้าง แม้ยังไม่ถึงเกณฑ์เตือนจำนวนต่ำ".
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const SUPPLIER = `ร้านส่งรายงาน ${TAG}`;
const P = { plenty: `ท่อพีวีซี ${TAG}`, short: `ข้องอ ${TAG}`, bought: `กาวทาท่อ ${TAG}` };
let admin = '';
let supplierId = '';

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  supplierId = (await api<{ id: string }>('POST', '/suppliers', admin, { name: SUPPLIER })).id;
  const mk = (name: string, minStockAlert: number) => api<{ id: string }>('POST', '/products', admin, { name, unit: 'ชิ้น', basePrice: 30, priceLevel1: 30, costPrice: 12, minStockAlert });
  const plenty = await mk(P.plenty, 5);
  const short = await mk(P.short, 5);
  const bought = await mk(P.bought, 0);
  await api('POST', '/inventory/adjust', admin, { productId: plenty.id, type: 'SET', amount: 40, reason: 'e2e' });
  await api('POST', '/inventory/adjust', admin, { productId: short.id, type: 'SET', amount: 2, reason: 'e2e' });
  await api('POST', '/inventory/adjust', admin, { productId: bought.id, type: 'SET', amount: 9, reason: 'e2e' });
  await api('POST', `/suppliers/${supplierId}/products`, admin, { productId: plenty.id, supplierSku: `SUP-${TAG}` });
  await api('POST', `/suppliers/${supplierId}/products`, admin, { productId: short.id });
  // bought from the supplier on a PO but not bound on the product: listed too ("เคยสั่งซื้อ"), 3 still to come
  await api('POST', '/purchase-orders', admin, { supplierId, status: 'ISSUED', items: [{ productId: bought.id, quantity: 3, unitCost: 11 }] });
});

async function login(page: Page) {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
}

test('report: every product of the supplier, low first; ถึงจุดสั่งซื้อ filter; search; fits 3 window sizes', async ({ page }) => {
  await login(page);
  await page.goto('/reports/suppliers');
  const report = page.getByTestId('supplier-products-report');
  await expect(report).toContainText('เลือกผู้จำหน่ายเพื่อดูสินค้าทั้งหมด');
  await page.getByTestId('supplier-products-supplier').selectOption({ label: SUPPLIER });
  await expect(page).toHaveURL(new RegExp(`supplier=${supplierId}`));
  const rows = page.getByTestId('supplier-product-row');
  await expect(rows).toHaveCount(3);
  // the low one (2 <= 5) first, with its chip; the others are listed although above their level
  await expect(rows.first()).toContainText(P.short);
  await expect(rows.first()).toContainText('ถึงจุดสั่งซื้อ');
  await expect(rows.first()).toHaveAttribute('data-low', '1');
  const plenty = rows.filter({ hasText: P.plenty });
  await expect(plenty).toHaveAttribute('data-low', '0');
  await expect(plenty).toContainText(`รหัสผู้จำหน่าย SUP-${TAG}`);
  await expect(plenty.getByTestId('supplier-product-stock')).toContainText('40');
  const bought = rows.filter({ hasText: P.bought });
  await expect(bought).toContainText('เคยสั่งซื้อ');
  await expect(bought).toContainText('PO');
  await expect(page.getByTestId('supplier-products-low')).toHaveText('ถึงจุดสั่งซื้อ (1)');
  await page.getByTestId('supplier-products-low').click();
  await expect(rows).toHaveCount(1);
  await page.getByTestId('supplier-products-all').click();
  await page.getByLabel('ค้นหาสินค้า').fill(`SUP-${TAG}`);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(P.plenty);
  await page.getByLabel('ค้นหาสินค้า').fill('');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  // the sidebar has it under the reports
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(page.getByRole('link', { name: 'สินค้าตามผู้จำหน่าย' }).first()).toBeAttached();
});

test('PO: สินค้าผู้จำหน่าย shows every product of the supplier with level / sold / last purchase; +1 adds it to the grid', async ({ page }) => {
  await login(page);
  await page.goto('/purchase-orders');
  await page.getByRole('button', { name: /เปิดใบสั่งซื้อใหม่/ }).click();
  await page.getByPlaceholder('ค้นหาชื่อผู้จำหน่าย หรือ เบอร์โทร...').fill(TAG);
  await page.getByRole('button', { name: new RegExp(SUPPLIER) }).click();
  await expect(page.getByTestId('po-cell-code-0')).toBeVisible();
  await page.getByRole('button', { name: 'ดูสินค้าจากผู้จำหน่ายทั้งหมด' }).click();
  const rows = page.getByTestId('po-catalog-row');
  await expect(page.getByTestId('po-catalog-all')).toHaveText('ทั้งหมด (3)');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText(P.short);
  await expect(rows.first()).toHaveAttribute('data-low', '1');
  const plenty = rows.filter({ hasText: P.plenty });
  await expect(plenty.getByTestId('po-catalog-threshold')).toHaveText('จุดสั่งซื้อ 5');
  await expect(rows.filter({ hasText: P.bought })).toContainText('ค้างรับ 3');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByTestId('po-catalog-low').click();
  await expect(rows).toHaveCount(1);
  await page.getByTestId('po-catalog-all').click();
  // a product above its level can be ordered from here too
  await plenty.getByRole('button', { name: /\+1 ชิ้น/ }).click();
  await expect(plenty.getByRole('button', { name: /สั่งแล้ว 1/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('po-line-name').first()).toContainText(P.plenty);
});
