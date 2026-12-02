import { expect, test, type Browser, type Page } from '@playwright/test';
import { ELECTRON_STUB, capturePrint } from '../scripts/print-audit/render';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, scan, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-02 (docs/pos-line-discount-per-unit.md): the POS line discount means a discount PER UNIT.
 * 5 baht off a line of 3 bags at 120 = 15 off, line 345. Entered by keyboard in the F3 dialog (live "ลด ฿5.00 × 3 = ฿15.00"),
 * shown on the line and on the receipt; a held bill keeps it after a reload; a bill held before the change (old whole-line
 * meaning) keeps its total; a per-unit amount above the unit price is refused.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const P = { name: `ปูนซีเมนต์ปอร์ตแลนด์ ตราช้าง 50 กก.-${TAG}`, barcode: `8857${TAG}01`, price: 120, unit: 'ถุง' };
let productId = '';
let admin = '';

async function ensureShift(page: Page) {
  const shiftDlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await shiftDlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor();
  if (await shiftDlg.isVisible()) {
    const total = shiftDlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true });
    await total.fill('500');
    await total.press('Enter');
    await expect(shiftDlg).toBeHidden();
  }
}

async function posPage(browser: Browser, mode: 'list_view' | 'touch_screen' = 'list_view') {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const page = await ctx.newPage();
  await page.addInitScript(ELECTRON_STUB);
  await page.addInitScript((m) => localStorage.setItem('pos_screen_mode', m), mode);
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  const loaded = page.waitForResponse((r) => ['/api/products', '/api/products/sync'].includes(new URL(r.url()).pathname) && r.ok(), { timeout: 30_000 });
  await page.reload();
  await loaded;
  await ensureShift(page);
  await page.waitForTimeout(300);
  return { ctx, page };
}

const persisted = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state ?? {});

/** 3 bags, then F3 -> ฿ บาท/หน่วย -> type the amount (human speed, not a scan) */
async function threeBagsWithDiscount(page: Page, perUnit: string) {
  for (let i = 0; i < 3; i++) {
    await scan(page, P.barcode);
    await page.waitForTimeout(200);
  }
  await expect.poll(async () => (await persisted(page)).items?.[0]?.quantity).toBe(3);
  await page.keyboard.press('F3');
  const dlg = page.getByRole('dialog').filter({ hasText: 'แก้ไขรายการ' });
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText('ส่วนลด/หน่วย (บาท หรือ %)');
  await dlg.getByRole('button', { name: /บาท\/หน่วย/ }).focus();
  await page.keyboard.press('Space');
  const input = dlg.getByLabel('ส่วนลดต่อหน่วย (บาท)');
  await expect(input).toBeFocused();
  await input.pressSequentially(perUnit, { delay: 90 });
  return dlg;
}

test.beforeAll(async () => {
  await apiLogin(CASHIER);
  admin = await apiLogin(ADMIN);
  const r = await api<{ id: string }>('POST', '/products', admin, {
    name: P.name, barcodes: [P.barcode], unit: P.unit, basePrice: P.price, priceLevel1: P.price, priceLevel2: P.price, priceLevel3: P.price,
    priceLevel4: 0, priceLevel5: 0, costPrice: 80,
  });
  productId = r.id;
  await api('POST', '/inventory/adjust', admin, { productId, type: 'ADD', amount: 500, reason: 'ปรับยอดเริ่มต้น' });
});

test('5 baht per unit on 3 bags: dialog shows ลด ฿5.00 × 3 = ฿15.00, line 345, receipt shows the per-unit discount, server stores 15', async ({ browser }) => {
  const { ctx, page } = await posPage(browser);
  const dlg = await threeBagsWithDiscount(page, '5');
  await expect(dlg.getByTestId('item-discount-preview')).toContainText('ลด ฿5.00 × 3 = ฿15.00');
  await expect(dlg.getByTestId('item-discount-preview')).toContainText('345.00');
  await page.keyboard.press('Enter');
  await expect(dlg).toBeHidden();

  const row = page.locator('tr[data-line-key]').first();
  await expect(row.getByTestId('pos-line-discount-value')).toHaveText('5');
  await expect(row.getByTestId('pos-line-discount-note')).toHaveText('ลด ฿5.00 × 3 = ฿15.00');
  await expect(row).toContainText('฿345.00');
  const st = await persisted(page);
  expect(st.items[0]).toMatchObject({ discountType: 'baht', discountValue: 5, discountPerUnit: true });
  for (const s of SIZES) {
    await page.setViewportSize(s);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `${s.width}x${s.height}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // pay cash: the slip shows the per-unit note and the 15 off
  await page.getByRole('button', { name: 'ชำระเงิน' }).first().click();
  const pay = page.getByRole('dialog');
  await expect(pay).toContainText('345.00');
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).click();
  await pay.getByRole('button', { name: '฿500', exact: true }).click();
  const job = await capturePrint(page, () => pay.getByRole('button', { name: 'ยืนยันรับเงินสด' }).click());
  await expect(pay).toContainText('ชำระเงินสำเร็จ!');
  expect(job.html).toContain('ส่วนลด (฿5.00/หน่วย)');
  expect(job.html).toContain('-15.00');
  expect(job.html).toContain('345.00');
  const orderNumber = /IN\d{4}-\d{4}/.exec(job.html)?.[0] || '';
  expect(orderNumber).not.toBe('');
  const list = await api<{ data: { id: string; orderNumber: string }[] }>('GET', '/orders?limit=20', admin);
  const order = await api<{ totalAmount: string; items: { discountAmount: string; total: string; quantity: string }[] }>('GET', `/orders/${list.data.find((o) => o.orderNumber === orderNumber)!.id}`, admin);
  expect(Number(order.totalAmount)).toBe(345);
  expect(Number(order.items[0].discountAmount)).toBe(15);
  expect(Number(order.items[0].total)).toBe(345);
  await ctx.close();
});

test('a per-unit amount above the unit price is refused', async ({ browser }) => {
  const { ctx, page } = await posPage(browser);
  const dlg = await threeBagsWithDiscount(page, '121');
  await expect(dlg.getByRole('alert')).toContainText('ส่วนลดต่อหน่วยต้องไม่เกินราคาต่อหน่วย');
  await expect(dlg.getByRole('button', { name: 'บันทึก' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  expect((await persisted(page)).items[0].discountType).toBe('none');
  await ctx.close();
});

test('held bill keeps the per-unit discount after a reload; a bill held before the change keeps its total', async ({ browser }) => {
  const { ctx, page } = await posPage(browser, 'touch_screen');
  const dlg = await threeBagsWithDiscount(page, '5');
  await page.keyboard.press('Enter');
  await expect(dlg).toBeHidden();
  await expect(page.getByTestId('pos-line-discount-note').first()).toContainText('ลด ฿5.00 × 3 = ฿15.00');
  await page.keyboard.press('F10'); // hold
  await expect.poll(async () => (await persisted(page)).heldBills?.length).toBe(1);

  // a second held bill as an OLDER version stored it: 10 baht off the whole line of 3, no per-unit marker
  await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('purim-pos-cart')!);
    const b = JSON.parse(JSON.stringify(raw.state.heldBills[0]));
    b.id = 'legacy-held';
    b.label = 'บิลเก่าก่อนเปลี่ยนระบบ';
    for (const i of b.items) {
      i.discountType = 'baht';
      i.discountValue = 10;
      delete i.discountPerUnit;
    }
    raw.state.heldBills.push(b);
    localStorage.setItem('purim-pos-cart', JSON.stringify(raw));
  });
  await page.reload();
  await ensureShift(page);
  await page.waitForTimeout(500);

  await page.keyboard.press('F10'); // empty cart: the held-bills sheet
  const sheet = page.getByTestId('held-bills-sheet');
  await expect(sheet).toBeVisible();
  const fresh = sheet.getByTestId('held-bill').filter({ hasText: 'บิลพัก #1' });
  const old = sheet.getByTestId('held-bill').filter({ hasText: 'บิลเก่าก่อนเปลี่ยนระบบ' });
  await expect(fresh).toContainText('฿345.00');
  await expect(old).toContainText('฿350.00'); // 360 - 10, never 360 - 30

  // recall the fresh bill: the line is still 5 per unit
  await fresh.getByRole('button', { name: 'เรียกคืนบิลนี้' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('pos-line-discount-note').first()).toContainText('ลด ฿5.00 × 3 = ฿15.00');
  await expect.poll(async () => (await persisted(page)).items?.[0]).toMatchObject({ discountType: 'baht', discountValue: 5, quantity: 3 });

  // recall the old one: its whole-line discount is shown as such and the total is unchanged
  await page.keyboard.press('F10'); // cart not empty: holds it again
  await expect.poll(async () => (await persisted(page)).heldBills?.length).toBe(2);
  await page.keyboard.press('F10'); // empty cart: the held-bills sheet
  await expect(page.getByTestId('held-bills-sheet')).toBeVisible();
  await page.getByTestId('held-bill').filter({ hasText: 'บิลเก่าก่อนเปลี่ยนระบบ' }).getByRole('button', { name: 'เรียกคืนบิลนี้' }).click();
  await expect(page.getByTestId('pos-line-discount-note').first()).toContainText('ลดทั้งรายการ ฿10.00');
  // converted on load (docs: 10 / 3 is not a whole satang -> explicit legacy whole-line kind), saved with the marker
  await expect.poll(async () => (await persisted(page)).items?.[0]).toMatchObject({ discountType: 'baht_line', discountValue: 10, discountPerUnit: true });
  await ctx.close();
});
