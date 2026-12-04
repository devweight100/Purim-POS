import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, scannerInput, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Member keypad of the Android customer display (docs/superpowers/specs/2026-12-04-android-dual-screen-pos-design.md
 * 6.3): the customer types a phone / member code on the second screen, the cashier sees a non-blocking panel and
 * confirms with Enter (or ยืนยัน) / rejects with Esc (or ไม่ใช้). The panel never takes the focus or a key the cashier
 * relies on: scans, text in the scan box and open dialogs keep their keys. The Android bridge is faked with
 * addInitScript (publish spy + onEvent the test can emit into).
 */
test.describe.configure({ mode: 'serial' });

/** Screenshots are saved only when DISPLAY_SHOTS_DIR is set (never committed). */
const SHOTS = process.env.DISPLAY_SHOTS_DIR;

const TAG = String(Date.now()).slice(-5);
const P = {
  toy: { name: `รถของเล่นบังคับวิทยุ-${TAG}`, barcode: `8856${TAG}01`, price: 100, l2: 80 },
  tape: { name: `เทปกาวสองหน้า-${TAG}`, barcode: `8856${TAG}02`, price: 35, l2: 30 },
};
const M1 = { name: `สมชาย ใจดี-${TAG}`, phone: `084${TAG}01`, code: `MR1-${TAG}` };
const M2 = { name: `สมหญิง รักดี-${TAG}`, phone: `084${TAG}02`, code: `MR2-${TAG}` };

type CartState = { items: { name: string; quantity: number; originalPrice: number }[]; customerId: string | null; customerName: string | null; priceLevel: number };
const cart = (page: Page): Promise<CartState> =>
  page.evaluate(() => {
    const st = JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state || {};
    return { items: st.items || [], customerId: st.customerId ?? null, customerName: st.customerName ?? null, priceLevel: st.priceLevel ?? 1 };
  });
const panel = (page: Page) => page.getByTestId('pos-member-request');
const emit = (page: Page, query: string) =>
  page.evaluate((q) => (window as unknown as { __emit: (e: unknown) => void }).__emit({ v: 1, type: 'memberRequest', query: q }), query);
const lastMember = (page: Page) =>
  page.evaluate(() => {
    const p = (window as unknown as { __published: { member: unknown }[] }).__published;
    return p.length ? p[p.length - 1].member : undefined;
  });
const toyLine = async (page: Page) => (await cart(page)).items.find((i) => i.name === P.toy.name);

/** scanner: keys 8 ms apart + Enter */
async function burst(page: Page, code: string) {
  await page.keyboard.type(code, { delay: 8 });
  await page.keyboard.press('Enter');
}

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

async function posPage(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: SHOTS ? 2 : 1, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  await ctx.addInitScript(() => {
    const w = window as unknown as { __published: unknown[]; __emit: ((e: unknown) => void) | null; electronAPI: unknown };
    w.__published = [];
    w.__emit = null;
    w.electronAPI = {
      isDesktop: true,
      platform: 'android',
      customerDisplay: {
        available: () => true,
        publish: (s: unknown) => {
          w.__published.push(s);
          if (w.__published.length > 300) w.__published.shift();
        },
        send: () => {},
        onEvent: (cb: (e: unknown) => void) => {
          w.__emit = cb;
          return () => {
            if (w.__emit === cb) w.__emit = null;
          };
        },
      },
    };
  });
  const page = await ctx.newPage();
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  const loaded = page.waitForResponse((r) => ['/api/products', '/api/products/sync'].includes(new URL(r.url()).pathname) && r.ok(), { timeout: 30_000 });
  await page.reload();
  await loaded;
  await ensureShift(page);
  await expect(page.getByTestId('pos-product-card').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __emit: unknown }).__emit)).toBe('function');
  await page.waitForTimeout(300);
  return { ctx, page };
}

let ctxPage: { ctx: import('@playwright/test').BrowserContext; page: Page };

test.beforeAll(async ({ browser }) => {
  const admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
  for (const p of Object.values(P)) {
    const r = await api<{ id: string }>('POST', '/products', admin, { name: p.name, barcodes: [p.barcode], unit: 'ชิ้น', basePrice: p.price, priceLevel1: p.price, priceLevel2: p.l2, costPrice: 20 });
    await api('POST', '/inventory/adjust', admin, { productId: r.id, type: 'ADD', amount: 500, reason: 'ปรับยอดเริ่มต้น' });
  }
  for (const m of [M1, M2]) await api('POST', '/customers', admin, { ...m, type: 'INDIVIDUAL', priceLevel: 2 });
  ctxPage = await posPage(browser);
});
test.afterAll(async () => {
  await ctxPage?.ctx.close();
});

test('Enter with an empty scan box applies the member and the member price level', async () => {
  const { page } = ctxPage;
  await burst(page, P.toy.barcode);
  await expect.poll(async () => (await toyLine(page))?.originalPrice).toBe(P.toy.price);
  await expect(scannerInput(page)).toBeFocused();

  await emit(page, M1.phone);
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).toHaveAttribute('role', 'status');
  await expect(panel(page)).toContainText(`ลูกค้าขอใช้สมาชิก: ${M1.name}`);
  await expect(panel(page)).toContainText('Enter = ยืนยัน · Esc = ไม่ใช้');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // the panel never takes the focus (also not after the focus guard's next round)
  await page.waitForTimeout(1200);
  await expect(scannerInput(page)).toBeFocused();
  await expect.poll(() => lastMember(page)).toEqual({ pending: true });
  expect((await cart(page)).customerId).toBeNull();

  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeHidden();
  await expect.poll(async () => (await cart(page)).customerName).toBe(M1.name);
  expect((await cart(page)).priceLevel).toBe(2);
  await expect.poll(async () => (await toyLine(page))?.originalPrice).toBe(P.toy.l2);
  await expect.poll(() => lastMember(page)).toEqual({ maskedName: 'สมชาย ใ***', points: 0 });
});

test('a request while another member is on the bill says "เปลี่ยนจาก X เป็น Y"; Esc rejects', async () => {
  const { page } = ctxPage;
  await emit(page, M2.phone);
  await expect(panel(page)).toContainText(`เปลี่ยนจาก ${M1.name} เป็น ${M2.name}`);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect.poll(() => lastMember(page)).toEqual({ rejected: true });
  expect((await cart(page)).customerName).toBe(M1.name);
  await page.keyboard.press('Control+e');
  await expect.poll(async () => (await cart(page)).items.length).toBe(0);
  await expect.poll(async () => (await cart(page)).customerId).toBeNull();
});

test('a scanner burst while the panel is shown adds the product; the panel stays', async () => {
  const { page } = ctxPage;
  await emit(page, M1.phone);
  await expect(panel(page)).toBeVisible();
  await burst(page, P.toy.barcode);
  await expect.poll(async () => (await toyLine(page))?.quantity).toBe(1);
  await burst(page, P.toy.barcode);
  await expect.poll(async () => (await toyLine(page))?.quantity).toBe(2);
  await page.waitForTimeout(300);
  await expect(panel(page)).toBeVisible();
  expect((await cart(page)).customerId).toBeNull();
  expect((await toyLine(page))?.originalPrice).toBe(P.toy.price);
});

test('text typed into the scan box + Enter does the scan-box action; the member is not applied', async () => {
  const { page } = ctxPage;
  await expect(panel(page)).toBeVisible();
  await expect(scannerInput(page)).toBeFocused();
  // a person typing a barcode (90 ms per key): the scan box keeps it, its Enter adds the product
  await page.keyboard.type(P.tape.barcode, { delay: 90 });
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await cart(page)).items.some((i) => i.name === P.tape.name)).toBe(true);
  await page.waitForTimeout(300);
  await expect(panel(page)).toBeVisible();
  expect((await cart(page)).customerId).toBeNull();
});

test('Enter while the F2 quantity dialog is open goes to the dialog', async () => {
  const { page } = ctxPage;
  await expect(scannerInput(page)).toBeFocused();
  await page.keyboard.press('F2');
  const qty = page.getByRole('dialog').filter({ hasText: 'ระบุจำนวน' });
  await expect(qty).toBeVisible();
  await page.keyboard.type('5', { delay: 90 });
  await page.keyboard.press('Enter');
  await expect(qty).toBeHidden();
  await expect(panel(page)).toBeVisible();
  expect((await cart(page)).customerId).toBeNull();
  expect((await cart(page)).items.some((i) => i.quantity === 5)).toBe(true);
  await expect(scannerInput(page)).toBeFocused({ timeout: 3000 });
});

test('Enter / Esc in another field (the empty bill note) keep their meaning; the member is not applied', async () => {
  const { page } = ctxPage;
  const note = page.getByPlaceholder('ระบุโน้ต / หมายเหตุท้ายบิล...');
  await note.click();
  await expect(note).toBeFocused();
  await expect(note).toHaveValue('');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await expect(panel(page)).toBeVisible();
  expect((await cart(page)).customerId).toBeNull();
  // back on the scan box with nothing open, Esc now belongs to the panel
  await scannerInput(page).focus();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  expect((await cart(page)).customerId).toBeNull();
});

test('not found: no panel, the display says so', async () => {
  const { page } = ctxPage;
  await emit(page, '0800000001');
  await expect.poll(() => lastMember(page)).toEqual({ notFound: true });
  await expect(page.getByText(/ไม่พบสมาชิก/).first()).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
});

test('the payment dialog drops a pending request and ignores requests on every step; a finished bill clears a pending request', async () => {
  const { page } = ctxPage;
  const publishedCount = () => page.evaluate(() => (window as unknown as { __published: unknown[] }).__published.length);
  const membersSince = (n: number) =>
    page.evaluate((k) => (window as unknown as { __published: { member: unknown }[] }).__published.slice(k).map((s) => s.member), n);
  // a request waiting when F12 opens the payment dialog is dropped (the bill's member / level is final now)
  await emit(page, M1.phone);
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('F12');
  const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await expect(pay).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => lastMember(page)).toBeNull();
  // method-choice step: ignored
  let before = await publishedCount();
  await emit(page, M1.phone);
  await page.waitForTimeout(800);
  await expect(panel(page)).toHaveCount(0);
  expect(await membersSince(before)).not.toContainEqual({ pending: true });
  // cash step: ignored
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).focus();
  await page.keyboard.press('Enter');
  const cash = page.locator('#pos-cash-received');
  await expect(cash).toBeVisible();
  before = await publishedCount();
  await emit(page, M1.phone);
  await page.waitForTimeout(800);
  await expect(panel(page)).toHaveCount(0);
  expect(await membersSince(before)).not.toContainEqual({ pending: true });
  expect((await cart(page)).customerId).toBeNull();
  // finish the sale; a request on the success screen's next bill must not survive the bill
  await cash.fill('1000');
  await cash.press('Enter');
  const done = page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' });
  await expect(done).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(done).toBeHidden();
  await expect.poll(async () => (await cart(page)).items.length).toBe(0);

  await burst(page, P.toy.barcode);
  await expect.poll(async () => (await cart(page)).items.length).toBe(1);
  await emit(page, M1.phone);
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Control+e');
  await expect(panel(page)).toBeHidden();
  await expect.poll(() => lastMember(page)).toBeNull();
});

test('the panel at the 3 POS sizes: no horizontal scroll', async () => {
  const { page } = ctxPage;
  await expect(scannerInput(page)).toBeFocused({ timeout: 3000 });
  await burst(page, P.toy.barcode);
  await burst(page, P.tape.barcode);
  await emit(page, M1.phone);
  // (BEFORE screenshots are taken on the build without the panel: shoot first, then check)
  await panel(page).waitFor({ timeout: 3000 }).catch(() => undefined);
  for (const s of SIZES) {
    await page.setViewportSize(s);
    await page.waitForTimeout(200);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/pos-member-request-${s.width}x${s.height}.png` });
    await expect.soft(panel(page)).toBeVisible({ timeout: 2000 });
    expect(await horizontalOverflow(page), `${s.width}x${s.height}`).toEqual([]);
    const box = (await panel(page).count()) ? await panel(page).boundingBox() : null;
    expect.soft(box && box.x >= 16 && box.x + box.width <= s.width - 16, `${s.width}x${s.height} edge gap`).toBe(true);
  }
  await page.setViewportSize(SIZES[0]);
  await page.getByRole('button', { name: 'ไม่ใช้', exact: true }).click();
  await expect(panel(page)).toBeHidden();
  await expect.poll(() => lastMember(page)).toEqual({ rejected: true });
  await expect(scannerInput(page)).toBeFocused();
});
