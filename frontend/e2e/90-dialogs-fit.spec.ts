import { expect, test, type Locator, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, scan, uiLogin } from './helpers';
import { SIZES } from './layout';

/**
 * Owner 2026-12-23: the transfer payment window and the stock adjust window fit the screen with no scrolling, and the
 * stock adjust buttons keep a margin from the window's edge. Checked at the shop's three sizes (1366x768, 1920x1080,
 * 1093x614), the transfer window with four or more receiving accounts (two rows of accounts on top) and a PromptPay QR.
 * FIT_SHOT_DIR=<dir> saves screenshots at DSF 2.
 */
test.describe.configure({ mode: 'serial' });
const SHOT_DIR = process.env.FIT_SHOT_DIR || '';
test.use({ deviceScaleFactor: SHOT_DIR ? 2 : 1 });

const TAG = String(Date.now()).slice(-6);
const BC = `88589${TAG}`;
const NAME = `สินค้าพอดีหน้าต่าง ${TAG}`;
const extraBanks: string[] = [];
let token = '';

test.beforeAll(async () => {
  token = await apiLogin(ADMIN);
  const p = await api<{ id: string }>('POST', '/products', token, { name: NAME, barcodes: [BC], unit: 'ชิ้น', basePrice: 120, priceLevel1: 120, priceLevel2: 120, priceLevel3: 120 });
  await api('POST', '/inventory/adjust', token, { productId: p.id, type: 'ADD', amount: 20, reason: 'ปรับยอดเริ่มต้น' });
  // four or more receiving accounts (the list wraps to a second row), one with PromptPay (removed afterwards)
  for (const b of [
    { bankName: 'ธนาคารกสิกรไทย', accountName: `ร้านพอดีหน้า ${TAG}`, accountNumber: `701-${TAG}-1`, promptpayType: 'MOBILE', promptpayId: '0899999999' },
    { bankName: 'ธนาคารไทยพาณิชย์', accountName: `ร้านพอดีหน้า ${TAG}`, accountNumber: `702-${TAG}-2` },
    { bankName: 'ธนาคารกรุงเทพ', accountName: `ร้านพอดีหน้า ${TAG}`, accountNumber: `703-${TAG}-3` },
  ]) extraBanks.push((await api<{ id: string }>('POST', '/bank-accounts', token, b)).id);
});

test.afterAll(async () => {
  for (const id of extraBanks) await api('DELETE', `/bank-accounts/${id}`, token).catch(() => undefined);
});

/** No scrolling inside the window, nothing spilling out of a box, the main button inside with a margin. */
async function expectFits(page: Page, dlg: Locator, button: Locator, name: string, minGap: number, qr?: Locator) {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(300);
    const box = (await dlg.boundingBox())!;
    expect(box.y, `${name} ${size.width}x${size.height} top`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `${name} ${size.width}x${size.height} bottom`).toBeLessThanOrEqual(size.height);
    const overflow = await dlg.evaluate((root) => {
      const out: string[] = [];
      for (const el of [root, ...root.querySelectorAll('*')] as HTMLElement[]) {
        if (['svg', 'INPUT', 'TEXTAREA', 'path', 'rect'].includes(el.tagName)) continue;
        const oy = getComputedStyle(el).overflowY;
        const scrolls = (oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1;
        const spills = el.clientHeight > 40 && el.scrollHeight > el.clientHeight + 2;
        if (scrolls || spills) out.push(`${el.tagName}.${String(el.className).slice(0, 50)} ${el.scrollHeight}/${el.clientHeight}`);
      }
      return out;
    });
    expect(overflow, `${name} ${size.width}x${size.height} scrolls / spills`).toEqual([]);
    const b = (await button.boundingBox())!;
    expect(box.y + box.height - (b.y + b.height), `${name} ${size.width}x${size.height} button margin`).toBeGreaterThanOrEqual(minGap);
    // the QR stays scannable (110 px = the smallest it is drawn, with two rows of accounts on 1093x614)
    if (qr) expect((await qr.boundingBox())!.width, `${name} ${size.width}x${size.height} QR size`).toBeGreaterThanOrEqual(110);
    if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${name}-${size.width}x${size.height}.png` });
  }
  await page.setViewportSize(SIZES[0]);
}

test('stock adjust window fits without scrolling; its buttons keep a margin from the edge', async ({ page }) => {
  await page.setViewportSize(SIZES[0]);
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/inventory');
  await page.getByRole('button', { name: 'ปรับยอดสต็อก' }).first().click();
  const dlg = page.getByRole('dialog').filter({ hasText: 'ปรับยอดสต็อกสินค้า' });
  await expect(dlg).toBeVisible();
  const pick = page.locator('#adjust-product');
  await page.waitForLoadState('networkidle');
  await pick.click();
  await pick.press('ControlOrMeta+a');
  await pick.pressSequentially(NAME, { delay: 10 });
  await page.getByRole('option', { name: new RegExp(NAME) }).first().click();
  await expect(dlg.getByTestId('adjust-current-stock')).toContainText('20');
  const confirm = dlg.getByRole('button', { name: /ยืนยันปรับยอดสต็อก/ });
  // the tallest case: decrease (5 reasons) + "other" with its text box
  await dlg.getByRole('button', { name: /ปรับลดยอด/ }).click();
  await dlg.getByPlaceholder('ระบุจำนวนตัวเลข...').fill('3');
  await dlg.getByText('ระบุเหตุผลอื่นๆ').click();
  await dlg.getByPlaceholder('พิมพ์เหตุผลการปรับสต็อก...').fill('ทดสอบพอดีหน้า');
  await expectFits(page, dlg, confirm, 'stock-adjust', 12);
  // and it still saves
  await confirm.click();
  await expect(dlg).toBeHidden();
  const stock = await api<{ stock: number }[]>('GET', `/products?search=${encodeURIComponent(NAME)}`, token).catch(() => null);
  if (Array.isArray(stock) && stock[0]) expect(stock[0].stock).toBe(17);
});

test('transfer payment window fits without scrolling (four+ accounts in two rows, PromptPay QR)', async ({ page }) => {
  await page.setViewportSize(SIZES[0]);
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/pos');
  const shift = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await shift.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor();
  if (await shift.isVisible()) {
    await shift.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true }).fill('500');
    await shift.getByRole('button', { name: 'ตกลง' }).click();
  }
  await page.waitForTimeout(1000);
  for (let i = 0; i < 3 && (await page.getByRole('dialog').count()); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }
  await scan(page, BC);
  await expect(page.getByText(NAME).first()).toBeVisible();
  await page.getByRole('button', { name: 'ชำระเงิน' }).first().click();
  await page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' }).getByRole('button', { name: /QR PromptPay \/ โอนเงิน/ }).click();
  const step = page.getByTestId('pay-transfer-step');
  await expect(step).toBeVisible();
  const dlg = page.getByRole('dialog').filter({ has: step });
  const confirm = dlg.getByRole('button', { name: 'ลูกค้าชำระเงินเรียบร้อยแล้ว' });
  await expect(dlg.getByTestId('pay-bank-choice')).toBeVisible();
  await expectFits(page, dlg, confirm, 'pay-transfer-no-account', 0);
  // pick the PromptPay account (its number key when it has one, else a click): the QR shows and still fits
  const radios = dlg.getByTestId('pay-bank-choice').getByRole('radio');
  const idx = await radios.evaluateAll((els, tag) => els.findIndex((e) => (e.getAttribute('aria-label') || '').includes(`701-${tag}-1`)), TAG);
  expect(idx).toBeGreaterThanOrEqual(0);
  if (idx < 9) await page.keyboard.press(String(idx + 1));
  else await radios.nth(idx).click();
  await expect(dlg.getByTestId('promptpay-qr')).toBeVisible();
  await expectFits(page, dlg, confirm, 'pay-transfer-qr', 0, dlg.getByTestId('promptpay-qr').locator('svg'));
});
