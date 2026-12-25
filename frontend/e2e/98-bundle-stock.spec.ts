import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner bug 2026-12-25 (docs/bundle-stock.md): a PO of 24 sets put 24 on the set itself, the parts A and B stayed.
 * E2E_SHOTS=<dir> also saves the screens at the owner's 3 window sizes.
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString().slice(-7);
const A = `ชิ้นส่วน A ${TAG}`;
const B = `ชิ้นส่วน B ${TAG}`;
const C = `ชุด A+B ${TAG}`;
const SHOTS = process.env.E2E_SHOTS || '';
let admin = '';
const id: Record<string, string> = {};

const stock = async (pid: string) => Number((await api<{ stock: number }>('GET', `/products/${pid}`, admin)).stock);

async function newPo(qty: number) {
  return api<{ id: string; poNumber: string; items: { id: string }[] }>('POST', '/purchase-orders', admin, { supplierId: id.sup, status: 'ISSUED', items: [{ productId: id.c, quantity: qty, unitCost: 60 }] });
}

/** Page without sideways scroll and the open dialog fully inside the window at the owner's 3 sizes. */
async function fitsAll(page: Page, name: string) {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${name} ${size.width}`).toEqual([]);
    await page.waitForTimeout(300);
    const box = (await page.getByRole('dialog').boundingBox())!;
    expect(Math.min(box.x, box.y, size.width - box.x - box.width, size.height - box.y - box.height), `${name} ${size.width} dialog`).toBeGreaterThanOrEqual(0);
    const last = (await page.getByRole('dialog').getByRole('button').last().boundingBox())!;
    expect(last.y + last.height, `${name} ${size.width} last button`).toBeLessThanOrEqual(box.y + box.height);
    if (SHOTS) {
      await page.screenshot({ path: `${SHOTS}/${name}-${size.width}x${size.height}.png` });
    }
  }
  await page.setViewportSize(SIZES[0]);
}

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  const mk = async (name: string, extra: object) => (await api<{ id: string }>('POST', '/products', admin, { name, unit: 'ชิ้น', basePrice: 50, priceLevel1: 50, ...extra })).id;
  id.sup = (await api<{ id: string }>('POST', '/suppliers', admin, { name: `ร้านส่งชุด ${TAG}` })).id;
  id.a = await mk(A, { costPrice: 30 });
  id.b = await mk(B, { costPrice: 30 });
  id.c = await mk(C, { stockQuantity: 999 });
  // stock on C itself as the shop has it: 999 made up + 24 from a PO, then C becomes the set A + B
  const po = await newPo(24);
  await api('POST', `/purchase-orders/${po.id}/receive`, admin, { clientReceiptId: crypto.randomUUID(), items: [{ purchaseOrderItemId: po.items[0].id, receivedQty: 24, unitCost: 60 }] });
  await api('PATCH', `/products/${id.c}`, admin, { isBundle: true, bundleItems: [{ childProductId: id.a, quantity: 1 }, { childProductId: id.b, quantity: 1 }] });
});

test('stock left on the set: notice, 24 suggested, Enter moves them to the parts and the history ends at 0', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/inventory');
  await page.getByTestId('bundle-leftover-notice').getByRole('button').click();
  const form = page.getByTestId('bundle-leftover').filter({ hasText: C });
  await expect(form).toContainText('1,023');
  const qty = form.getByRole('spinbutton');
  await expect(qty).toHaveValue('24');
  await expect(form.getByTestId('bundle-leftover-preview')).toContainText('999');
  await fitsAll(page, 'leftover');
  await qty.fill('2000');
  await expect(form.getByRole('button')).toBeDisabled();
  await qty.fill('24');
  await qty.press('Enter');
  await expect(page.getByText('เข้าสินค้าในชุดแล้ว')).toBeVisible();
  await expect(form).toHaveCount(0);
  expect([await stock(id.a), await stock(id.b), await stock(id.c)]).toEqual([24, 24, 24]);
});

test('receiving a PO of the set raises the parts; the card of the set points to them', async ({ page }) => {
  const po = await newPo(10);
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/purchase-orders');
  await page.locator('tr', { hasText: po.poNumber }).getByTitle('รับสินค้าเข้าคลัง (GRN)').click();
  await page.getByRole('button', { name: /ยืนยันรับสินค้าและปรับสต็อกเข้าคลัง/ }).click();
  await expect.poll(() => stock(id.a)).toBe(34);
  expect([await stock(id.b), await stock(id.c)]).toEqual([34, 34]);

  await page.goto(`/inventory?product=${id.c}&open=card`);
  const card = page.getByRole('dialog').filter({ hasText: 'สต็อกการ์ด' });
  await expect(card).toContainText('34 ชิ้น');
  await expect(card.locator('tbody tr').first()).toContainText('ล้างสต็อกค้างในตัวชุด');
  await fitsAll(page, 'card');
  await card.getByTestId('card-set-note').getByRole('button', { name: A }).click();
  await expect(card).toContainText(`สต็อกการ์ด: ${A}`);
  await expect(card.locator('tbody tr').first()).toContainText(po.poNumber);
  await expect(card.locator('tbody tr').first()).toContainText('+10');
  await expect(card.locator('tbody tr').first()).toContainText('34 ชิ้น');
});

test('manual adjustment of a set changes the parts, counting is done on the parts', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/inventory');
  await page.getByPlaceholder('ค้นหาชื่อสินค้า, SKU, บาร์โค้ด...').fill(C);
  await page.locator('tr', { hasText: C }).getByRole('button', { name: 'ปรับยอด' }).click();
  const dlg = page.getByRole('dialog').filter({ hasText: 'ปรับยอดสต็อกสินค้า' });
  await expect(dlg.getByTestId('adjust-set-note')).toContainText(B);
  await expect(dlg.getByRole('button', { name: 'นับจริง (=)' })).toBeDisabled();
  await dlg.getByRole('spinbutton').fill('1');
  await dlg.getByText('ตรวจนับพบสินค้าเกิน').click();
  await fitsAll(page, 'adjust');
  await dlg.getByRole('button', { name: 'ยืนยันปรับยอดสต็อก' }).click();
  await expect.poll(() => stock(id.b)).toBe(35);
  expect(await stock(id.a)).toBe(35);
});
