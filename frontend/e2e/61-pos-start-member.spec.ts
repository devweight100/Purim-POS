import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, scannerInput, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner request 2026-12-04 (docs/pos-scan-focus-and-start-member.md): "การบังคับเลือกสมาชิกในทุกครั้งที่จะขาย ให้แสดง
 * หน้าเลือกสมาชิกขึ้นมาเลย ไม่ใช่สแกนไปแล้วตัวนึงค่อยขึ้นมาให้เลือก". With "เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง" on, the
 * start-of-bill dialog opens by itself on every new empty bill (POS opened, after a sale, after clear, after hold);
 * a product scan while it is open = ลูกค้าทั่วไป ราคาปลีก + that product; a member card scan picks the member; with
 * "เปิดหน้าเลือกสมาชิกรอไว้หลังรับชำระเงิน" also on, one picker only after a sale.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const P = {
  cement: { name: `ปูนซีเมนต์ปอร์ตแลนด์ ตราช้าง 50 กก.-${TAG}`, barcode: `8854${TAG}01`, price: 165.5, l2: 160 },
  tape: { name: `เทปพันเกลียวท่อประปา-${TAG}`, barcode: `8854${TAG}02`, price: 25, l2: 22 },
};
const M = { name: `ห้างหุ้นส่วนจำกัด ช่างสมชายวัสดุก่อสร้าง-${TAG}`, phone: `083${TAG}01`, code: `MS-${TAG}` };
let admin = '';

type CartState = { items: { name: string; quantity: number; price?: number }[]; customerId: string | null; customerName: string | null; levelChosen: boolean; priceLevel: number };
const cart = (page: Page): Promise<CartState> =>
  page.evaluate(() => {
    const st = JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state || {};
    return { items: st.items || [], customerId: st.customerId ?? null, customerName: st.customerName ?? null, levelChosen: !!st.levelChosen, priceLevel: st.priceLevel ?? 1 };
  });
const startDlg = (page: Page) => page.getByTestId('pos-start-dialog');
const picker = (page: Page) => page.getByTestId('pos-member-picker');

async function burst(page: Page, code: string) {
  await page.keyboard.type(code, { delay: 8 });
  await page.keyboard.press('Enter');
}

async function ensureShift(page: Page) {
  const shiftDlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  // the start-of-bill dialog may already cover the page (modal: the page's buttons are hidden from roles then)
  await shiftDlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).or(page.getByTestId('pos-start-dialog')).first().waitFor();
  if (await shiftDlg.isVisible()) {
    const total = shiftDlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true });
    await total.fill('500');
    await total.press('Enter');
    await expect(shiftDlg).toBeHidden();
  }
}

async function waitSetting(page: Page, key: string, value: unknown) {
  await expect.poll(() => page.evaluate((k) => JSON.parse(localStorage.getItem('pos_store_settings_v2') || '{}')[k], key), { timeout: 30_000 }).toEqual(value);
}

async function posPage(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const page = await ctx.newPage();
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  const loaded = page.waitForResponse((r) => ['/api/products', '/api/products/sync'].includes(new URL(r.url()).pathname) && r.ok(), { timeout: 30_000 });
  await page.reload();
  await loaded;
  await ensureShift(page);
  await waitSetting(page, 'posAskCustomerAtStart', true);
  return { ctx, page };
}

/** F12 -> เงินสด -> amount -> Enter; Enter on the success screen */
async function sellByKeyboard(page: Page, amount: string) {
  await page.keyboard.press('F12');
  const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await expect(pay).toBeVisible();
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).focus();
  await page.keyboard.press('Enter');
  const cash = page.locator('#pos-cash-received');
  await cash.fill(amount);
  await cash.press('Enter');
  const done = page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' });
  await expect(done).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(done).toBeHidden();
}

test.beforeAll(async () => {
  await apiLogin(CASHIER);
  admin = await apiLogin(ADMIN);
  for (const p of Object.values(P)) {
    const r = await api<{ id: string }>('POST', '/products', admin, {
      name: p.name, barcodes: [p.barcode], unit: 'ชิ้น', basePrice: p.price, priceLevel1: p.price, priceLevel2: p.l2, costPrice: Math.round(p.price * 0.7 * 100) / 100,
    });
    await api('POST', '/inventory/adjust', admin, { productId: r.id, type: 'ADD', amount: 500, reason: 'ปรับยอดเริ่มต้น' });
  }
  await api('POST', '/customers', admin, { ...M, type: 'COMPANY', priceLevel: 2, address: '99/123 ถ.รามคำแหง แขวงสะพานสูง กรุงเทพฯ' });
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: true, posPickMemberAfterSale: false });
});

test.afterAll(async () => {
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false }).catch(() => undefined);
});

test('opens by itself on a new bill; a product scan = walk-in retail + the product; after a sale it opens again', async ({ browser }) => {
  const { ctx, page } = await posPage(browser);
  try {
    // POS opened with an empty cart and an open shift: the dialog is there before anything is scanned
    await expect(startDlg(page)).toBeVisible();
    await expect(page.locator('#pos-member-search')).toBeFocused();
    for (const s of SIZES) {
      await page.setViewportSize(s);
      expect(await horizontalOverflow(page), `${s.width}x${s.height}`).toEqual([]);
    }
    await page.setViewportSize(SIZES[0]);
    expect((await cart(page)).items).toEqual([]);
    // a product scan while it is open: ลูกค้าทั่วไป ราคาปลีก and the product goes in (not held back, not lost)
    await burst(page, P.cement.barcode);
    await expect(startDlg(page)).toBeHidden();
    await expect.poll(async () => (await cart(page)).items.map((i) => i.name)).toEqual([P.cement.name]);
    expect((await cart(page)).customerId).toBeNull();
    expect((await cart(page)).priceLevel).toBe(1);
    await expect(page.locator('#pos-member-search')).toHaveCount(0);
    await expect(scannerInput(page)).toBeFocused({ timeout: 3000 });
    // the bill has started: next scans go straight in
    await burst(page, P.tape.barcode);
    await expect.poll(async () => (await cart(page)).items.length).toBe(2);
    await expect(startDlg(page)).toBeHidden();

    // after the sale: the dialog for the next bill, focus in its search
    await sellByKeyboard(page, '200');
    await expect(startDlg(page)).toBeVisible();
    await expect(page.locator('#pos-member-search')).toBeFocused();
    await page.waitForTimeout(1500); // the payment dialog's focus return / standby timers must not take the focus
    await expect(page.locator('#pos-member-search')).toBeFocused();
    await expect(picker(page)).toHaveCount(0);

    // a member card scan picks the member (its level applies)
    await burst(page, M.code);
    await expect(startDlg(page)).toBeHidden();
    await expect.poll(async () => (await cart(page)).customerName).toBe(M.name);
    await burst(page, P.tape.barcode);
    await expect.poll(async () => (await cart(page)).items.length).toBe(1);

    // clear the cart (Ctrl+E): new bill -> dialog again; Esc = walk-in retail
    await page.keyboard.press('Control+e');
    await expect(startDlg(page)).toBeVisible();
    await expect(page.locator('#pos-member-search')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(startDlg(page)).toBeHidden();
    expect((await cart(page)).levelChosen).toBe(true);
    await expect(startDlg(page)).toBeHidden();

    // hold a bill (F10): new bill -> dialog again
    await burst(page, P.cement.barcode);
    await expect.poll(async () => (await cart(page)).items.length).toBe(1);
    await page.keyboard.press('F10');
    await expect(startDlg(page)).toBeVisible();

    // F10 on the auto-opened dialog: the held bills; recalling one does not ask again
    await page.keyboard.press('F10');
    const sheet = page.getByTestId('held-bills-sheet');
    await expect(sheet).toBeVisible();
    await expect(startDlg(page)).toBeHidden();
    await sheet.getByRole('button', { name: /เรียกคืนบิลนี้/ }).first().click();
    await expect(sheet).toBeHidden();
    await expect.poll(async () => (await cart(page)).items.map((i) => i.name)).toEqual([P.cement.name]);
    await page.waitForTimeout(500);
    await expect(startDlg(page)).toBeHidden();

    // an unknown code while it is open: shown in its search with a notice (the dialog stays)
    await page.keyboard.press('Control+e');
    await expect(startDlg(page)).toBeVisible();
    await burst(page, `7770${TAG}99`);
    await expect(page.locator('#pos-member-search')).toHaveValue(`7770${TAG}99`);
    await expect(page.getByTestId('pos-start-no-member')).toContainText('ไม่พบสินค้าหรือสมาชิก');
    await expect(startDlg(page)).toBeVisible();
    await page.locator('#pos-member-search').fill('');
    await page.keyboard.press('Enter');
    await expect(startDlg(page)).toBeHidden();
  } finally {
    await ctx.close();
  }
});

test('a product scanned while the catalogue is still loading waits for it (not shown as an unknown code)', async ({ browser }) => {
  const { ctx, page } = await posPage(browser);
  try {
    // the dialog opens as soon as the shift is known; hold the end of the catalogue load (categories) back
    await page.route('**/api/categories', async (route) => {
      await new Promise((r) => setTimeout(r, 2500));
      await route.continue().catch(() => undefined);
    });
    await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
    await page.reload();
    await expect(startDlg(page)).toBeVisible({ timeout: 20_000 });
    expect(await page.getByTestId('pos-product-card').count()).toBe(0);
    await burst(page, P.cement.barcode);
    await expect.poll(async () => (await cart(page)).items.map((i) => i.name), { timeout: 15_000 }).toEqual([P.cement.name]);
    await expect(startDlg(page)).toBeHidden();
    expect((await cart(page)).priceLevel).toBe(1);
    await page.unroute('**/api/categories');
  } finally {
    await ctx.close();
  }
});

test('both settings on: one picker after a sale (the start dialog), never two; product scan there = walk-in', async ({ browser }) => {
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: true, posPickMemberAfterSale: true });
  const { ctx, page } = await posPage(browser);
  try {
    await waitSetting(page, 'posPickMemberAfterSale', true);
    await expect(startDlg(page)).toBeVisible();
    await burst(page, P.tape.barcode);
    await expect.poll(async () => (await cart(page)).items.length).toBe(1);
    await sellByKeyboard(page, '100');
    await expect(startDlg(page)).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(picker(page)).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(page.locator('#pos-member-search')).toBeFocused();
    await burst(page, P.cement.barcode);
    await expect(startDlg(page)).toBeHidden();
    await expect.poll(async () => (await cart(page)).items.map((i) => i.name)).toEqual([P.cement.name]);
    await expect(picker(page)).toHaveCount(0);
    // a product scanned on the success screen: next bill as walk-in with that product, no picker / start dialog
    await page.keyboard.press('F12');
    const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
    await expect(pay).toBeVisible();
    await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).focus();
    await page.keyboard.press('Enter');
    await page.locator('#pos-cash-received').fill('200');
    await page.locator('#pos-cash-received').press('Enter');
    const done = page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' });
    await expect(done).toBeVisible();
    await page.waitForTimeout(2500); // receipt print frame done (see spec 60)
    await burst(page, P.tape.barcode);
    await expect(done).toBeHidden();
    await expect.poll(async () => (await cart(page)).items.map((i) => i.name)).toEqual([P.tape.name]);
    await page.waitForTimeout(1000);
    await expect(startDlg(page)).toBeHidden();
    await expect(picker(page)).toHaveCount(0);
  } finally {
    await api('PATCH', '/settings', admin, { posAskCustomerAtStart: true, posPickMemberAfterSale: false });
    await ctx.close();
  }
});

test('a product code typed by hand into the search + Enter = walk-in retail + the product (as a scan)', async ({ browser }) => {
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: true, posPickMemberAfterSale: false });
  const { ctx, page } = await posPage(browser);
  try {
    await expect(startDlg(page)).toBeVisible();
    const search = page.locator('#pos-member-search');
    await expect(search).toBeFocused();
    // far too slow for the scanner detector: a person (or a scanner on a very busy page) typing the code
    await search.pressSequentially(P.tape.barcode, { delay: 120 });
    await search.press('Enter');
    await expect(startDlg(page)).toBeHidden();
    await expect.poll(async () => (await cart(page)).items.map((i) => i.name)).toEqual([P.tape.name]);
    expect((await cart(page)).customerId).toBeNull();
    expect((await cart(page)).priceLevel).toBe(1);
  } finally {
    await ctx.close();
  }
});

test('setting off: no dialog on a new bill (unchanged); settings text says it opens at the start of every bill', async ({ browser }) => {
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false });
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const page = await ctx.newPage();
  try {
    await uiLogin(page, CASHIER.username, CASHIER.password);
    await ensureShift(page);
    await waitSetting(page, 'posAskCustomerAtStart', false);
    await page.waitForTimeout(800);
    await expect(startDlg(page)).toHaveCount(0);
    await burst(page, P.tape.barcode);
    await expect.poll(async () => (await cart(page)).items.length).toBeGreaterThan(0);
    await expect(startDlg(page)).toHaveCount(0);
  } finally {
    await ctx.close();
  }
  const ctx2 = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const p2 = await ctx2.newPage();
  try {
    await uiLogin(p2, ADMIN.username, ADMIN.password, { start: 'stay' });
    await p2.goto('/settings?tab=sales');
    const box = p2.getByTestId('pos-ask-customer-at-start');
    await box.check();
    await expect(p2.getByText(/เปิดหน้าเลือกสมาชิกตอนเริ่มบิลใหม่/)).toBeVisible();
    await expect(p2.getByText(/หน้าเลือกสมาชิกจะเปิดขึ้นทันที/)).toBeVisible();
  } finally {
    await ctx2.close();
  }
});
