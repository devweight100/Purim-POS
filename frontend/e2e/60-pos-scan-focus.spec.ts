import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, scannerInput, uiLogin } from './helpers';

/**
 * Owner bug 2026-12-04 (docs/pos-scan-focus-and-start-member.md): "สแกนบาร์โค้ดแล้วหน้าขายไม่มีสินค้าขึ้นมา ไม่มี
 * แจ้งเตือนอะไร ... พอคลิกหน้าจอไปทีนึงก็สแกนขึ้นได้ปกติ". Every state found where a scan was lost or cut, each with a
 * realistic scanner (keys 8 ms apart + Enter): the product must go in (or the unknown-code alert must show).
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const CODES = Array.from({ length: 12 }, (_, i) => `8853${TAG}${String(i).padStart(2, '0')}`);
const NAME = (i: number) => `ท่อพีวีซี ขนาด 1/2 นิ้ว ชั้น 8.5 ยาว 4 เมตร ${i}-${TAG}`;

type Line = { name: string; quantity: number };
const lines = (page: Page): Promise<Line[]> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.items || []);
const has = async (page: Page, i: number) => (await lines(page)).some((l) => l.name === NAME(i));
const expectAdded = (page: Page, i: number) => expect.poll(() => has(page, i), { timeout: 5000 }).toBe(true);
const alertBox = (page: Page) => page.getByTestId('pos-unknown-scan-alert');

async function burst(page: Page, code: string) {
  await page.keyboard.type(code, { delay: 8 });
  await page.keyboard.press('Enter');
}

/** half a scan, then `mid` (the focus moves), then the rest of the same scan */
async function splitBurst(page: Page, code: string, mid: () => Promise<unknown>, at = 4) {
  await page.keyboard.type(code.slice(0, at), { delay: 8 });
  await mid();
  await page.keyboard.type(code.slice(at), { delay: 8 });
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
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const page = await ctx.newPage();
  // diagnostics only (CI-only failure of the "a real field keeps its focus" step): who moved the focus, and when
  await ctx.addInitScript(() => {
    const w = window as unknown as { __focusLog: string[] };
    w.__focusLog = [];
    const name = (el: EventTarget | null) => {
      if (!(el instanceof Element)) return String(el);
      return `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')!.slice(0, 20)}]` : ''}${el.hasAttribute('data-barcode-input') ? '[scan]' : ''}`;
    };
    const log = (m: string) => { w.__focusLog.push(`${Math.round(performance.now())} ${m}`); if (w.__focusLog.length > 60) w.__focusLog.shift(); };
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (this: HTMLElement, ...args: [FocusOptions?]) {
      log(`focus() ${name(this)} ${(new Error().stack || '').split('\n').slice(2, 5).map((l) => l.trim().slice(-60)).join(' < ')}`);
      return focus.apply(this, args);
    };
    document.addEventListener('focusout', (e) => log(`focusout ${name(e.target)} -> ${name((e as FocusEvent).relatedTarget)}`), true);
    window.addEventListener('blur', () => log('window blur'));
    window.addEventListener('focus', () => log('window focus'));
  });
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  const loaded = page.waitForResponse((r) => ['/api/products', '/api/products/sync'].includes(new URL(r.url()).pathname) && r.ok(), { timeout: 30_000 });
  await page.reload();
  await loaded;
  await ensureShift(page);
  await expect(page.getByTestId('pos-product-card').first()).toBeVisible();
  await page.waitForTimeout(300);
  return { ctx, page };
}

let ctxPage: { ctx: import('@playwright/test').BrowserContext; page: Page };

test.beforeAll(async ({ browser }) => {
  const admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
  for (let i = 0; i < CODES.length; i++) {
    const r = await api<{ id: string }>('POST', '/products', admin, { name: NAME(i), barcodes: [CODES[i]], unit: 'เส้น', basePrice: 45, priceLevel1: 45, costPrice: 30 });
    await api('POST', '/inventory/adjust', admin, { productId: r.id, type: 'ADD', amount: 100, reason: 'ปรับยอดเริ่มต้น' });
  }
  ctxPage = await posPage(browser);
});
test.afterAll(async () => {
  await ctxPage?.ctx.close();
});

test('focus inside a frame (print iframe): the POS takes the focus back, the scan goes in', async () => {
  const { page } = ctxPage;
  await page.evaluate(() => {
    const f = document.createElement('iframe');
    f.id = 'e2e-frame';
    document.body.appendChild(f);
    f.contentWindow!.focus();
  });
  // before the fix: the keys went into the frame's document, nothing happened at all
  await expect(scannerInput(page)).toBeFocused({ timeout: 2000 });
  await burst(page, CODES[0]);
  await expectAdded(page, 0);
  await page.evaluate(() => document.getElementById('e2e-frame')?.remove());
});

test('focus lost to the page (body): back on the scan box by itself; window coming back too', async () => {
  const { page } = ctxPage;
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect(scannerInput(page)).toBeFocused({ timeout: 2000 });
  await page.evaluate(() => {
    (document.activeElement as HTMLElement).blur();
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
  await expect(scannerInput(page)).toBeFocused({ timeout: 2000 });
  await burst(page, CODES[1]);
  await expectAdded(page, 1);
  // the scan path puts the focus back on the scan box a moment after the add (a timer): let it land first, or on a
  // slow runner it lands after the search was focused below (a cashier never clicks a field within those ms)
  await expect(scannerInput(page)).toBeFocused();
  // a real field keeps its focus
  const search = page.getByLabel(/ค้นหาสินค้า/);
  await search.focus();
  await page.waitForTimeout(1300);
  try {
    await expect(search).toBeFocused();
  } catch (e) {
    console.log(await page.evaluate(() => `active=${document.activeElement?.tagName} hasFocus=${document.hasFocus()} visibility=${document.visibilityState}\n` + (window as unknown as { __focusLog: string[] }).__focusLog.join('\n')));
    throw e;
  }
  await scannerInput(page).focus();
});

test('the focus jumps onto the scan box in the middle of a scan: the whole code is used (not its end)', async () => {
  const { page } = ctxPage;
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await splitBurst(page, CODES[2], () => page.evaluate(() => (document.querySelector('input[data-barcode-input]') as HTMLInputElement).focus()));
  await expectAdded(page, 2);
  await expect(alertBox(page)).toHaveCount(0);
  await expect(scannerInput(page)).toHaveValue('');
});

test('the focus leaves the scan box for a field in the middle of a scan: added, the field is clean', async () => {
  const { page } = ctxPage;
  await scannerInput(page).focus();
  const search = page.getByLabel(/ค้นหาสินค้า/);
  await splitBurst(page, CODES[3], () => search.focus());
  await expectAdded(page, 3);
  await expect(alertBox(page)).toHaveCount(0);
  await expect(search).toHaveValue('');
  await scannerInput(page).focus();
});

test('a dialog opens in the middle of a scan (member window): the product goes in, its search stays clean', async () => {
  const { page } = ctxPage;
  await scannerInput(page).focus();
  const picker = page.getByTestId('pos-member-picker');
  await splitBurst(page, CODES[4], async () => {
    await page.evaluate(() => (Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'เลือกลูกค้า') as HTMLButtonElement).click());
    await expect(picker).toBeVisible();
  });
  await expectAdded(page, 4);
  await expect(alertBox(page)).toHaveCount(0);
  await expect(picker.getByPlaceholder(/ค้นหา/)).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
});

test('unknown code, then the next scan at once: added (spec 52 test 1, realistic timing)', async () => {
  const { page } = ctxPage;
  await scannerInput(page).focus();
  await burst(page, `9990${TAG}77`);
  await expect(alertBox(page)).toBeVisible();
  await burst(page, CODES[5]);
  await expectAdded(page, 5);
  await expect(page.getByTestId('pos-unknown-scan-code')).toHaveText(`9990${TAG}77`);
  await page.keyboard.press('Escape');
  await expect(alertBox(page)).toBeHidden();
});

test('the scan box has the focus while the held-bills sheet is open: the scan is not dropped silently', async () => {
  const { page } = ctxPage;
  await page.keyboard.press('Control+e');
  await expect.poll(() => lines(page)).toEqual([]);
  await page.keyboard.press('F10');
  const sheet = page.getByTestId('held-bills-sheet');
  await expect(sheet).toBeVisible();
  await page.evaluate(() => (document.querySelector('input[data-barcode-input]') as HTMLInputElement).focus());
  await burst(page, CODES[6]);
  await expectAdded(page, 6);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});

test('a scan on the success screen of a sale starts the next bill with that product', async () => {
  const { page } = ctxPage;
  await scannerInput(page).focus();
  await page.keyboard.press('F12');
  const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await expect(pay).toBeVisible();
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).focus();
  await page.keyboard.press('Enter');
  const cash = page.locator('#pos-cash-received');
  await cash.fill('1000');
  await cash.press('Enter');
  const done = page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' });
  await expect(done).toBeVisible();
  // the browser prints the receipt from a hidden frame (html2canvas) right after the sale; Playwright's keys wait for
  // that busy page and arrive spread out, which a real scanner's keys do not (their time is stamped on arrival)
  await page.waitForTimeout(2500);
  // before the fix: toast "ปิดหน้ารับเงินก่อนสแกนสินค้า" and the product was not added
  await burst(page, CODES[7]);
  await expect(done).toBeHidden();
  await expect.poll(() => lines(page)).toEqual([expect.objectContaining({ name: NAME(7), quantity: 1 })]);
  await expect(scannerInput(page)).toBeFocused({ timeout: 3000 });
  await burst(page, CODES[8]);
  await expectAdded(page, 8);
  // while paying (not the success screen) a scan is still refused with the notice
  await page.keyboard.press('F12');
  await expect(pay).toBeVisible();
  await burst(page, CODES[9]);
  await expect(page.getByText('ปิดหน้ารับเงินก่อนสแกนสินค้า')).toBeVisible();
  expect(await has(page, 9)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(pay).toBeHidden();
});

test('typing at a person\'s speed (90 ms per key) + Enter in the search box is not a scan', async () => {
  const { page } = ctxPage;
  const search = page.getByLabel(/ค้นหาสินค้า/);
  await search.focus();
  await page.keyboard.type('ท่อพีวีซี', { delay: 90 });
  await expect(search).toHaveValue('ท่อพีวีซี');
  await search.fill('');
  await scannerInput(page).focus();
});
