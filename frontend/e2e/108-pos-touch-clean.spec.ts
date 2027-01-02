import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2027-01-02 (docs/pos-touch-clean.md): the touch sales screen, clean and easy to tap at every size:
 * no helper strips, touch targets of 36 px or more (most 40-56), readable text, and toasts never over the pay button.
 * Round 2 (same day): bill tools behind one ⋯, line tools behind the line's ⋯, tap the price to edit it.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAMES = [`น้ำดื่มแตะ ${TAG}`, `ขนมแตะ ${TAG}`, `สบู่แตะ ${TAG}`];
let admin = '';

async function ensureShift(page: Page) {
  const dlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await dlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).or(page.getByTestId('pos-start-dialog')).first().waitFor();
  if (await dlg.isVisible()) {
    const total = dlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true });
    await total.fill('500');
    await total.press('Enter');
    await expect(dlg).toBeHidden();
  }
}

async function touchPos(browser: Browser) {
  const ctx = await browser.newContext({ viewport: SIZES[0], locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('pos_screen_mode', 'touch'));
  await uiLogin(page, CASHIER.username, CASHIER.password);
  if (!/\/pos/.test(page.url())) await page.goto('/pos');
  await ensureShift(page);
  await expect(page.getByTestId('pos-product-card').first()).toBeVisible();
  return { ctx, page };
}

/** visible buttons inside `root` smaller than `min` px tall (touch targets) */
async function smallButtons(page: Page, root: string, min: number) {
  return page.locator(`${root} button:visible, ${root} a:visible`).evaluateAll((els, m) =>
    els
      .map((e) => ({ e, r: e.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.height > 0 && r.height < m)
      .map(({ e, r }) => `${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30)} ${Math.round(r.height)}px`), min);
}

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
  for (const [i, name] of NAMES.entries()) {
    const p = await api<{ id: string }>('POST', '/products', admin, { name, unit: 'ชิ้น', basePrice: 10 + i, priceLevel1: 10 + i, costPrice: 1 });
    await api('POST', '/inventory/adjust', admin, { productId: p.id, type: 'ADD', amount: 50, reason: 'ปรับยอดเริ่มต้น' });
  }
});

test('touch POS: no helper strips; big touch targets; readable text; pay is never under a toast (3 sizes)', async ({ browser }) => {
  const { ctx, page } = await touchPos(browser);
  try {
    const search = page.getByPlaceholder('ค้นหาสินค้า', { exact: true });
    await search.fill(TAG);
    const cards = page.getByTestId('pos-product-card');
    await expect(cards).toHaveCount(3);
    for (const n of [0, 1, 2]) await cards.nth(n).click();
    const cart = page.locator('#pos-cart');
    await expect(cart.locator('[id^="classic-cart-item-"]')).toHaveCount(3);

    // the old helper texts are gone; the count sits under the grid
    await expect(page.getByText('สแกนเนอร์บาร์โค้ดทำงานอัตโนมัติ')).toHaveCount(0);
    await expect(cart.getByText('คีย์ลัด')).toHaveCount(0);
    await expect(cart.getByText(/เลือกอยู่ \[F2/)).toHaveCount(0);
    await expect(page.getByTestId('pos-grid-count')).toContainText('จากทั้งหมด 3 รายการ');
    // the selected line is marked for the keys (F2/F3/F4)
    await expect(cart.locator('[aria-selected="true"]')).toHaveCount(1);

    // owner 2027-01-02 (round 2): the bill tools fold into one ⋯ button; a line's ส่วนลด / เคลม / ลบ hide behind its
    // own ⋯ on the name row; tapping the price edits the price; a line is one name row + one price / qty row
    await expect(page.getByTestId('pos-picking-check-btn')).toHaveCount(0);
    await expect(page.getByTestId('pos-bill-image-line')).toHaveCount(0);
    const more = page.getByTestId('pos-cart-more');
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    for (const id of ['pos-picking-check-btn', 'pos-delivery-fee-btn', 'pos-bill-image-copy', 'pos-bill-image-line', 'pos-bill-image-shop']) await expect(page.getByTestId(id)).toBeVisible();
    await expect(cart.getByRole('button', { name: 'สิทธิ์เคลม' })).toBeVisible();
    await more.click();
    await expect(page.getByTestId('pos-cart-tools')).toHaveCount(0);

    const row0 = cart.locator('#classic-cart-item-0');
    await expect(row0.getByRole('button', { name: 'เคลม', exact: true })).toHaveCount(0);
    await row0.getByTestId('pos-line-more').click();
    await expect(row0.getByRole('button', { name: 'ส่วนลด', exact: true })).toBeVisible();
    await expect(row0.getByRole('button', { name: 'เคลม', exact: true })).toBeVisible();
    await expect(row0.getByTitle('ลบรายการนี้ (Del)')).toBeVisible();
    await row0.getByTestId('pos-line-more').click();
    await expect(row0.getByRole('button', { name: 'เคลม', exact: true })).toHaveCount(0);
    await row0.getByTestId('pos-line-price').click();
    const priceDlg = page.getByRole('dialog').filter({ hasText: /แก้ไขราคาขาย:/ });
    await expect(priceDlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(priceDlg).toBeHidden();
    expect((await row0.boundingBox())!.height).toBeLessThanOrEqual(100);

    for (const size of SIZES) {
      const at = `${size.width}x${size.height}`;
      await page.setViewportSize(size);
      await horizontalOverflow(page);
      await page.waitForTimeout(250);
      expect(await horizontalOverflow(page), at).toEqual([]);
      expect(await smallButtons(page, '[data-testid="pos-top-bar"]', 36), `top bar ${at}`).toEqual([]);
      expect(await smallButtons(page, '#pos-cart [id^="classic-cart-item-"]', 36), `cart lines ${at}`).toEqual([]);
      expect(await smallButtons(page, '[data-testid="pos-action-bar"]', 48), `pay bar ${at}`).toEqual([]);
      // readable: product names >= 14 px, the cart qty steppers >= 40 px
      const nameSize = await cards.first().locator('.line-clamp-2').first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
      expect(nameSize, at).toBeGreaterThanOrEqual(14);
      const plus = cart.getByRole('button', { name: `เพิ่มจำนวน ${NAMES[0]}` });
      expect((await plus.boundingBox())!.height, at).toBeGreaterThanOrEqual(40);

      // tap a card and pay at once: the "added" toast is not over the pay button
      await cards.first().click();
      const toast = page.locator('[data-sonner-toast]').last();
      await expect(toast).toBeVisible();
      const pay = page.getByRole('button', { name: 'ชำระเงิน' });
      const p = (await pay.boundingBox())!;
      await expect.poll(async () => {
        const t = await toast.boundingBox();
        return !!t && t.x + t.width > p.x && t.x < p.x + p.width && t.y + t.height > p.y && t.y < p.y + p.height;
      }, { message: `toast over pay at ${at}` }).toBe(false);
      await pay.click({ timeout: 3000 });
      const dlg = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
      await expect(dlg).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dlg).toBeHidden();
    }
  } finally {
    await ctx.close();
  }
});
