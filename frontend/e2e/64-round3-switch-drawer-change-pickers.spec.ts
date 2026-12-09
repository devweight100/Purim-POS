import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, comboOptions, pickOption, scannerInput, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Owner request 2026-12-05 (docs/pos-switch-drawer-member-change.md, docs/searchable-pickers.md):
 * - the touch / list dropdown of the POS becomes a switch (the list screen's bottom bar stays one line);
 * - a transfer / QR sale does not open the drawer, a cash sale does (and a cash debt payment on the POS);
 * - the start-of-bill dialog is the Ctrl+M member window;
 * - the change screen stays for a time set in ตั้งค่า (or until Enter / Esc);
 * - data dropdowns (suppliers, categories, accounts...) are type-to-pick and sorted: numbers, ก-ฮ, A-Z.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const PRODUCT = { name: `สายไฟ VCT 2x1.5 ยาว 1 ม.-${TAG}`, barcode: `8857${TAG}01`, price: 32 };
const SUPPLIERS = [`ข้าวทองค้าวัสดุ ${TAG}`, `B-Tools ${TAG}`, `กรุงเทพเหล็กกล้า ${TAG}`, `99 ฮาร์ดแวร์ ${TAG}`, `Alpha Steel ${TAG}`];
const SORTED = [`99 ฮาร์ดแวร์ ${TAG}`, `กรุงเทพเหล็กกล้า ${TAG}`, `ข้าวทองค้าวัสดุ ${TAG}`, `Alpha Steel ${TAG}`, `B-Tools ${TAG}`];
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

/** POS as the cashier; the desktop bridge is stubbed to count drawer kicks (window.__kicks). */
async function posPage(browser: Browser, opts: { listView?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const page = await ctx.newPage();
  await page.addInitScript((listView) => {
    const w = window as unknown as { __kicks: number; electronAPI: unknown };
    w.__kicks = 0;
    w.electronAPI = { kickDrawer: async () => { w.__kicks += 1; return { success: true, printer: 'stub' }; } };
    if (listView) localStorage.setItem('pos_screen_mode', 'list_view');
  }, !!opts.listView);
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  return { ctx, page };
}

const kicks = (page: Page) => page.evaluate(() => (window as unknown as { __kicks: number }).__kicks);
const settingsCache = (page: Page, key: string) => page.evaluate((k) => JSON.parse(localStorage.getItem('pos_store_settings_v2') || '{}')[k], key);

async function addProduct(page: Page) {
  await scannerInput(page).focus();
  await page.keyboard.type(PRODUCT.barcode, { delay: 0 });
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => (JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.items || []).length)).toBeGreaterThan(0);
}

/** F12 -> เงินสด -> amount -> Enter; returns the success dialog (still open) */
async function payCash(page: Page, amount: string) {
  await page.keyboard.press('F12');
  const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await expect(pay).toBeVisible();
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).click();
  const cash = page.locator('#pos-cash-received');
  await cash.fill(amount);
  await cash.press('Enter');
  const done = page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' });
  await expect(done).toBeVisible();
  return done;
}

test.beforeAll(async () => {
  await apiLogin(CASHIER);
  admin = await apiLogin(ADMIN);
  const p = await api<{ id: string }>('POST', '/products', admin, {
    name: PRODUCT.name, barcodes: [PRODUCT.barcode], unit: 'ม.', basePrice: PRODUCT.price, priceLevel1: PRODUCT.price, costPrice: 20,
  });
  await api('POST', '/inventory/adjust', admin, { productId: p.id, type: 'ADD', amount: 500, reason: 'ปรับยอดเริ่มต้น' });
  for (const name of SUPPLIERS) await api('POST', '/suppliers', admin, { name, creditTerms: 30 });
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false, posChangeScreenSeconds: 5 });
});

test.afterAll(async () => {
  await api('PATCH', '/settings', admin, { posChangeScreenSeconds: 5 }).catch(() => undefined);
});

test('list screen: the touch / list switch keeps the bottom bar on one line; keyboard ←/→ switches', async ({ browser }) => {
  const { ctx, page } = await posPage(browser, { listView: true });
  try {
    const bar = page.getByTestId('pos-list-action-bar');
    await expect(bar).toBeVisible();
    await expect(page.getByTestId('pos-view-list')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('select[aria-label="รูปแบบหน้าจอขาย"]')).toHaveCount(0);
    // the longest label the bar shows (held bills + online orders to collect; CI found it after spec 43's orders)
    await page.getByTestId('pos-held-btn').locator('span', { hasText: 'ดูบิลพัก' }).first().evaluate((el) => { el.textContent = 'ดูบิลพัก · ออนไลน์ 99'; });
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.waitForTimeout(150);
      expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
      // room left on the row (printed so a narrower font on another machine can be judged)
      const slack = await bar.evaluate((el) => {
        const sw = el.querySelector('[data-testid="pos-view-switch"]')!.getBoundingClientRect();
        const kids = Array.from(el.querySelectorAll('button')).filter((b) => !b.closest('[data-testid="pos-view-switch"]'))
          .map((b) => b.getBoundingClientRect()).filter((b) => b.width > 0 && b.top < sw.bottom);
        return Math.round(sw.left - 8 - Math.max(...kids.map((b) => b.right)));
      });
      console.log(`[bar] ${size.width}: ${slack}px left`);
      // one line: every control of the bar sits on the same row as the switch
      const sw = (await page.getByTestId('pos-view-switch').boundingBox())!;
      const b = (await bar.boundingBox())!;
      expect(b.height, `bar height ${size.width}`).toBeLessThan(sw.height + 30);
    }
    await page.setViewportSize(SIZES[0]);
    expect(await spacingIssues(page, '[data-testid="pos-list-action-bar"]')).toEqual([]);

    await page.getByTestId('pos-view-list').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('pos-view-touch')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('pos-product-card').first()).toBeVisible();
    await page.getByTestId('pos-view-list').click();
    await expect(page.getByTestId('pos-list-action-bar')).toBeVisible();
    await page.getByTestId('pos-view-touch').click();
  } finally {
    await ctx.close();
  }
});

test('drawer: a QR / transfer sale does not open it, a cash sale does', async ({ browser }) => {
  const { ctx, page } = await posPage(browser);
  try {
    await addProduct(page);
    const base = await kicks(page); // opening the shift (count the float) may have opened it already
    await page.keyboard.press('F12');
    const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
    await pay.getByRole('button', { name: /QR PromptPay \/ โอนเงิน/ }).click();
    const qr = page.getByRole('dialog').filter({ hasText: 'รับชำระผ่าน QR PromptPay' });
    await expect(qr).toBeVisible();
    // several accounts: the cashier picks the one that got the money (key 1)
    if (await qr.getByText('เลือกบัญชีที่รับเงินโอน').count()) await page.keyboard.press('1');
    await qr.getByRole('button', { name: 'ลูกค้าชำระเงินเรียบร้อยแล้ว' }).click();
    const done = page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' });
    await expect(done).toBeVisible();
    await page.waitForTimeout(800);
    expect(await kicks(page)).toBe(base);
    await page.keyboard.press('Enter');
    await expect(done).toBeHidden();

    await addProduct(page);
    const done2 = await payCash(page, '100');
    await expect.poll(() => kicks(page)).toBe(base + 1);
    await page.keyboard.press('Enter');
    await expect(done2).toBeHidden();
  } finally {
    await ctx.close();
  }
});

test('change screen: stays until Enter when set to "ไม่ปิดเอง", closes after the set seconds otherwise', async ({ browser }) => {
  await api('PATCH', '/settings', admin, { posChangeScreenSeconds: 0 });
  const { ctx, page } = await posPage(browser);
  try {
    await expect.poll(() => settingsCache(page, 'posChangeScreenSeconds'), { timeout: 30_000 }).toBe(0);
    await addProduct(page);
    const done = await payCash(page, '100');
    await expect(page.getByTestId('payment-success-countdown')).toContainText('กด Enter');
    await page.waitForTimeout(7000); // longer than the old 5 s
    await expect(done).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(done).toBeHidden();

    await api('PATCH', '/settings', admin, { posChangeScreenSeconds: 3 });
    await page.reload();
    await ensureShift(page);
    await expect.poll(() => settingsCache(page, 'posChangeScreenSeconds'), { timeout: 30_000 }).toBe(3);
    await addProduct(page);
    const done2 = await payCash(page, '100');
    await expect(page.getByTestId('payment-success-countdown')).toContainText('3');
    await expect(done2).toBeHidden({ timeout: 6000 });
  } finally {
    await ctx.close();
  }
});

test('settings: the change screen time is chosen and saved for the whole shop', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/settings?tab=sales');
  const sel = page.getByTestId('pos-change-screen-seconds');
  await sel.scrollIntoViewIfNeeded();
  await expect(sel).toHaveValue('3');
  await sel.selectOption('20');
  await page.getByRole('button', { name: 'บันทึกการตั้งค่า' }).first().click();
  await expect.poll(async () => (await api<{ posChangeScreenSeconds: number }>('GET', '/settings', admin)).posChangeScreenSeconds).toBe(20);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    // the receipt preview box scrolls sideways by design (an 80 mm slip in a narrow column; same before this round)
    const over = (await horizontalOverflow(page)).filter((o) => !o.startsWith('div.bg-slate-200/70'));
    expect(over, `${size.width}x${size.height}`).toEqual([]);
  }
});

test('start of bill: the same member window as Ctrl+M', async ({ browser }) => {
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: true });
  const { ctx, page } = await posPage(browser);
  try {
    await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
    await page.reload();
    await ensureShift(page);
    const start = page.getByTestId('pos-start-dialog');
    await expect(start).toBeVisible({ timeout: 30_000 });
    // the Ctrl+M window: its member list, its search box and its walk-in price buttons
    await expect(start.getByTestId('pos-member-list')).toBeVisible();
    await expect(start.locator('#pos-member-search')).toBeFocused();
    await expect(start.getByTestId('pos-start-level-1')).toBeVisible();
    for (const size of SIZES) {
      await page.setViewportSize(size);
      expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    }
    await page.setViewportSize(SIZES[0]);
    // Enter on an empty search = ลูกค้าทั่วไป ราคาปลีก
    await page.keyboard.press('Enter');
    await expect(start).toBeHidden();
    await expect(scannerInput(page)).toBeFocused({ timeout: 3000 });
  } finally {
    await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false });
    await ctx.close();
  }
});

test('data dropdowns: typed to pick, listed numbers -> ก-ฮ -> A-Z', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/products');
  const sup = page.getByTestId('product-filter-supplier');
  await expect(sup).toBeVisible();
  const shown = (await comboOptions(sup)).filter((t) => t.includes(TAG));
  expect(shown).toEqual(SORTED);
  // typing narrows the list; Enter picks
  const input = sup.getByRole('combobox');
  await input.click();
  await input.fill(`กรุงเทพ ${TAG}`);
  const list = page.getByRole('listbox');
  await expect(list.getByRole('option')).toHaveCount(1);
  await input.press('Enter');
  await expect(input).toHaveValue(`กรุงเทพเหล็กกล้า ${TAG}`);
  await pickOption(sup, `Alpha Steel ${TAG}`);
  await expect(input).toHaveValue(`Alpha Steel ${TAG}`);
  // opened list stays inside the window at every size
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await input.click();
    await expect(list).toBeVisible();
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    const lb = (await list.boundingBox())!;
    expect(lb.y + lb.height).toBeLessThanOrEqual(size.height);
    await input.press('Escape');
  }
});
