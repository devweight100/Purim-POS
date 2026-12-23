import fs from 'node:fs';
import path from 'node:path';
import jsQR from 'jsqr';
import sharp from 'sharp';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { ADMIN, CASHIER, FRONTEND_URL } from './env';
import { api, apiLogin, scan, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Customer display on an iPad (docs/customer-display-ipad.md): the iPad opens /customer-display, shows a 6-digit
 * code, the cashier types it on the till (POS button "จอลูกค้า"), and from then on the iPad mirrors the till live:
 * items + total, the PromptPay QR (the SAME payload as the cashier's QR, decoded from both screens), cash change,
 * thank-you, idle; the back office unpairs it. CUSTOMER_DISPLAY_SHOT_DIR=<dir> saves screenshots of every screen.
 */
const SHOT_DIR_DSF = process.env.CUSTOMER_DISPLAY_SHOT_DIR ? 2 : 1;
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: SHOT_DIR_DSF });

const TAG = String(Date.now()).slice(-5);
const TERMINAL = `e2e-display-till-${TAG}`;
const P = {
  drill: { name: `สว่านไฟฟ้าไร้สาย 18V จอลูกค้า-${TAG}`, barcode: `8858${TAG}01`, price: 2890, color: '#dc2626' },
  cement: { name: `ปูนซีเมนต์ 50 กก. จอลูกค้า-${TAG}`, barcode: `8858${TAG}02`, price: 165.5, color: '#2563eb' },
  tape: { name: `เทปพันเกลียว จอลูกค้า-${TAG}`, barcode: `8858${TAG}03`, price: 25, color: null },
};
/** a plain colour photo (drill red, cement blue; the tape has none) */
const photo = async (color: string) =>
  `data:image/png;base64,${(await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${color}"/></svg>`)).png().toBuffer()).toString('base64')}`;
/** iPad 10th gen / Air 11" landscape, iPad 9th gen, older iPads, portrait. */
const IPAD_SIZES = [
  { width: 1180, height: 820 },
  { width: 1080, height: 810 },
  { width: 1024, height: 768 },
  { width: 820, height: 1180 },
] as const;
const SHOT_DIR = process.env.CUSTOMER_DISPLAY_SHOT_DIR;

let adminToken = '';
let bankNumber = '';
// an account with no PromptPay ID and no QR picture: the iPad shows its bank and number as text
const PLAIN_BANK = { bankName: 'ธนาคารจอลูกค้า E2E', accountName: 'บจก. ปุริม ไม่มีคิวอาร์', accountNumber: '987-6-54321-0' };
let plainBankId = '';
let savedLineUrl: string | null = null;
const LINE_URL = 'https://lin.ee/PurimE2E';
const MEMBER = { name: `สมาชิกจอลูกค้า ทดสอบ${TAG}`, phone: `08${String(Date.now()).slice(-8)}` };
let ipadCtx: BrowserContext;
let ipad: Page;
let tillCtx: BrowserContext;
let till: Page;

const mode = () => ipad.getByTestId('display-root');

async function shoot(page: Page, name: string, sizes: readonly { width: number; height: number }[]) {
  const before = page.viewportSize()!;
  for (const size of sizes) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${name} ${size.width}x${size.height}`).toEqual([]);
    if (SHOT_DIR) {
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(SHOT_DIR, `${name}-${size.width}x${size.height}.png`) });
    }
  }
  await page.setViewportSize(before);
}

/** An on-screen QR (svg) decoded with jsQR. */
async function decodeSvg(page: Page, svg: Locator): Promise<string | null> {
  const png = await svg.screenshot();
  const { w, h, data } = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    return { w: c.width, h: c.height, data: Array.from(ctx.getImageData(0, 0, c.width, c.height).data) };
  }, png.toString('base64'));
  return jsQR(Uint8ClampedArray.from(data), w, h)?.data ?? null;
}

async function openShiftIfAsked(page: Page) {
  const dlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await dlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor();
  if (await dlg.isVisible()) {
    await dlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true }).fill('500');
    await dlg.getByRole('button', { name: 'ตกลง' }).click();
    await expect(dlg).toBeHidden();
  }
}

async function newIpad(browser: Browser) {
  const ctx = await browser.newContext({ viewport: IPAD_SIZES[0], deviceScaleFactor: SHOT_DIR ? 2 : 1, hasTouch: true, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  return { ctx, page: await ctx.newPage() };
}

test.beforeAll(async ({ browser }) => {
  await apiLogin(CASHIER);
  adminToken = await apiLogin(ADMIN);
  for (const p of Object.values(P)) {
    const created = await api<{ id: string }>('POST', '/products', adminToken, {
      name: p.name, barcodes: [p.barcode], unit: 'ชิ้น', basePrice: p.price, priceLevel1: p.price, priceLevel2: p.price, priceLevel3: p.price,
      ...(p.color ? { images: [{ dataUrl: await photo(p.color), name: 'cover.png', isCover: true }] } : {}),
    });
    await api('POST', '/inventory/adjust', adminToken, { productId: created.id, type: 'ADD', amount: 50, reason: 'ปรับยอดเริ่มต้น' });
  }
  // a PromptPay ID on the default account (spec 14 may already have set it)
  const banks = await api<{ id: string; isDefault: boolean; accountNumber: string }[]>('GET', '/bank-accounts', adminToken);
  const bank = banks.find((b) => b.isDefault) ?? banks[0];
  bankNumber = bank.accountNumber;
  await api('PATCH', `/bank-accounts/${bank.id}`, adminToken, { promptpayType: 'MOBILE', promptpayId: '0812345678' });
  plainBankId = (await api<{ id: string }>('POST', '/bank-accounts', adminToken, PLAIN_BANK)).id;
  // the shop's LINE OA link (idle screen QR), set before the till loads its settings; restored afterwards
  savedLineUrl = (await api<{ lineFriendUrl?: string | null }>('GET', '/settings', adminToken)).lineFriendUrl ?? null;
  await api('PATCH', '/settings', adminToken, { lineFriendUrl: LINE_URL });
  // a member with their own earn rate: 1 point per 100 baht, whatever the shop rate is
  await api('POST', '/customers', adminToken, { name: MEMBER.name, phone: MEMBER.phone, pointEarnRateBaht: 100, pointEarnUnits: 1 });

  ({ ctx: ipadCtx, page: ipad } = await newIpad(browser));
  tillCtx = await browser.newContext({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: SHOT_DIR ? 2 : 1, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  await tillCtx.addInitScript((id) => localStorage.setItem('purim_terminal_id', id), TERMINAL);
  till = await tillCtx.newPage();
});

/**
 * Owner 2026-12-20: no dark screens. The screen's background (the gradient's colours, else its colour) is light
 * everywhere, and the logo's rainbow stripe is on it.
 */
async function expectBright(page: Page, testId: string) {
  const lum = await page.getByTestId(testId).evaluate((el) => {
    const cs = getComputedStyle(el);
    const colours = [...`${cs.backgroundImage} ${cs.backgroundColor}`.matchAll(/(?:rgba?|oklch|oklab)\([^)]*\)/g)].map((m) => m[0]);
    const c = document.createElement('canvas').getContext('2d')!;
    return colours
      .map((col) => {
        c.clearRect(0, 0, 1, 1); c.fillStyle = '#000'; c.fillStyle = col; c.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data;
        return a === 0 ? null : (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      })
      .filter((v): v is number => v !== null);
  });
  expect(lum.length, `${testId} has a background`).toBeGreaterThan(0);
  expect(Math.min(...lum), `${testId} background luminance`).toBeGreaterThanOrEqual(0.85);
  await expect(page.getByTestId(testId).locator('.bg-amber-400.flex-1').first()).toBeVisible();
  // coloured card borders really show (a global border-color rule used to turn them grey)
  const card = page.getByTestId(testId).locator('[class*="border-sky-400"]').first();
  if (await card.count()) expect(await card.evaluate((el) => getComputedStyle(el).borderTopColor)).not.toMatch(/^rgb\((2[0-9]{2}), \1, \1\)$|226, 232, 240/);
}

/** The image has loaded and its centre pixel is the expected colour (the full-size photo, not a broken image). */
async function expectPhoto(img: Locator, rgb: [number, number, number]) {
  await expect(img).toBeVisible();
  await expect.poll(async () => img.evaluate((el: HTMLImageElement) => {
    if (!el.complete || !el.naturalWidth) return null;
    const c = document.createElement('canvas');
    c.width = el.naturalWidth; c.height = el.naturalHeight;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(el, 0, 0);
    const d = ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
    return [d[0], d[1], d[2], el.naturalWidth];
  })).toEqual([...rgb, 400]);
}

/** The element's text is centred horizontally in the panel (within 2 px). */
async function expectCentred(el: Locator, panel: Locator) {
  const [textMid, panelMid] = await el.evaluate((node, p) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const t = range.getBoundingClientRect();
    const b = (p as Element).getBoundingClientRect();
    return [t.left + t.width / 2, b.left + b.width / 2];
  }, await panel.elementHandle());
  expect(Math.abs(textMid - panelMid), `text centre ${textMid} vs panel centre ${panelMid}`).toBeLessThanOrEqual(2);
}

test.afterAll(async () => {
  if (adminToken) await api('PATCH', '/settings', adminToken, { lineFriendUrl: savedLineUrl ?? '' }).catch(() => undefined);
  if (adminToken && plainBankId) await api('DELETE', `/bank-accounts/${plainBankId}`, adminToken).catch(() => undefined);
  await ipadCtx?.close();
  await tillCtx?.close();
});

test('the iPad shows a pairing code; the cashier types it on the till (keyboard only)', async () => {
  await ipad.goto('/customer-display');
  await expect(ipad.getByTestId('display-pairing')).toBeVisible();
  const codeText = ipad.getByTestId('display-pair-code');
  await expect(codeText).toHaveText(/^\d{3} \d{3}$/);
  // the Home Screen icon opens this page (its own manifest), not the POS
  await expect(ipad.locator('link[rel="manifest"]')).toHaveCount(1);
  await expect(ipad.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest?app=display');
  // ...already in the HTML as served (Safari's "Add to Home Screen" reads that, not a link swapped later by script:
  // the icon used to get the POS manifest, start_url /pos, and opened the login page)
  const manifestLinks = (html: string) => html.match(/<link[^>]*rel="manifest"[^>]*>/g) ?? [];
  const displayLinks = manifestLinks(await (await ipad.request.get('/customer-display')).text());
  expect(displayLinks).toHaveLength(1);
  expect(displayLinks[0]).toContain('href="/manifest.webmanifest?app=display"');
  expect(displayLinks[0]).toContain('crossorigin="use-credentials"');
  const posLinks = manifestLinks(await (await ipad.request.get('/login')).text());
  expect(posLinks).toHaveLength(1);
  expect(posLinks[0]).toContain('href="/manifest.webmanifest"');
  const manifest = await (await ipad.request.get('/manifest.webmanifest?app=display')).json();
  expect(manifest).toMatchObject({ start_url: '/customer-display', display: 'standalone' });
  await shoot(ipad, 'display-pairing', IPAD_SIZES);
  const code = (await codeText.innerText()).replace(/\s/g, '');

  await uiLogin(till, CASHIER.username, CASHIER.password);
  await expect(till).toHaveURL(/\/pos/);
  await openShiftIfAsked(till);
  await expect(till.getByTestId('pos-customer-display-dot')).toHaveCount(0); // nothing paired yet
  await till.getByTestId('pos-customer-display-button').click();
  const dlg = till.getByRole('dialog').filter({ hasText: 'จอลูกค้า (ไอแพด) ของเครื่องนี้' });
  await expect(dlg).toBeVisible();
  const input = dlg.getByTestId('customer-display-code');
  await expect(input).toBeFocused();

  // a wrong code: Thai error, the dialog stays
  await till.keyboard.type(code === '000000' ? '000001' : '000000', { delay: 90 });
  await till.keyboard.press('Enter');
  await expect(dlg.getByRole('alert')).toContainText('รหัสไม่ถูกต้องหรือหมดอายุ');

  await input.fill('');
  await till.keyboard.type(code, { delay: 90 }); // slower than the scanner detector
  for (const size of SIZES) {
    await till.setViewportSize(size);
    expect(await horizontalOverflow(till)).toEqual([]);
    expect(await spacingIssues(till, '[role="dialog"]')).toEqual([]);
  }
  await shoot(till, 'pos-pair-dialog', SIZES);
  await till.keyboard.press('Enter');
  await expect(dlg).toBeHidden();
  await expect(till.getByTestId('pos-customer-display-dot')).toBeVisible();

  // the iPad collects its token and goes live: empty cart + open shift = welcome
  await expect(mode()).toHaveAttribute('data-mode', 'cart', { timeout: 20_000 });
  await expect(ipad.getByTestId('display-status')).toHaveAttribute('data-live', 'true');
  await expect(till.getByTestId('pos-customer-display-dot')).toHaveAttribute('data-connected', 'true', { timeout: 15_000 });
  await shoot(ipad, 'display-welcome', IPAD_SIZES);
});

test('scanning on the till shows the items and the total on the iPad at once, newest on top', async () => {
  // the product scanned last is shown large on the right, with its photo at full size
  await scan(till, P.drill.barcode);
  await expect(ipad.getByTestId('display-featured-name')).toHaveText(P.drill.name);
  await expectPhoto(ipad.getByTestId('display-featured-image'), [220, 38, 38]);
  await scan(till, P.cement.barcode);
  await expect(ipad.getByTestId('display-featured-name')).toHaveText(P.cement.name);
  await expectPhoto(ipad.getByTestId('display-featured-image'), [37, 99, 235]);
  await shoot(ipad, 'display-cart-photo', IPAD_SIZES);
  await scan(till, P.cement.barcode);
  await scan(till, P.tape.barcode);
  // no photo: a placeholder with the name
  await expect(ipad.getByTestId('display-featured-name')).toHaveText(P.tape.name);
  await expect(ipad.getByTestId('display-featured-noimage')).toBeVisible();
  await expect(ipad.getByTestId('display-featured-image')).toHaveCount(0);
  await expect(ipad.getByTestId('display-line')).toHaveCount(3);
  await expect(ipad.getByTestId('display-line').first()).toContainText(P.tape.name);
  // 2890 + 2 x 165.50 + 25
  await expect(ipad.getByTestId('display-total')).toHaveText('฿3,246.00');
  await expect(ipad.getByTestId('display-count')).toHaveText('3 รายการ');
  // the total: a big number across the bottom of the screen, under the list and the photo
  const totalBox = (await ipad.getByTestId('display-total').boundingBox())!;
  const panelBox = (await ipad.getByTestId('display-total-panel').boundingBox())!;
  const listBox = (await ipad.getByTestId('display-lines').boundingBox())!;
  const vp = ipad.viewportSize()!;
  expect(panelBox.y + panelBox.height).toBeCloseTo(vp.height, 0);
  expect(panelBox.width).toBeCloseTo(vp.width, 0);
  expect(totalBox.y).toBeGreaterThanOrEqual(listBox.y + listBox.height - 1);
  expect(totalBox.height).toBeGreaterThanOrEqual(60);
  for (const size of IPAD_SIZES) {
    await ipad.setViewportSize(size);
    expect(await horizontalOverflow(ipad)).toEqual([]);
    // nothing of the bottom bar falls off the screen
    const b = (await ipad.getByTestId('display-total-panel').boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(size.height + 1);
  }
  await ipad.setViewportSize(IPAD_SIZES[0]);
  await shoot(ipad, 'display-cart', IPAD_SIZES);
  for (const size of SIZES) {
    await till.setViewportSize(size);
    expect(await horizontalOverflow(till)).toEqual([]);
  }
  await shoot(till, 'pos-with-display', SIZES);
  await till.setViewportSize({ width: 1366, height: 768 });
  // the rows carry no photos (owner 2026-12-20: the photo only on the right, large)
  await expect(ipad.getByTestId('display-lines').locator('img')).toHaveCount(0);
});

test('the cashier opens a product photo on the till: the iPad shows the same photo, back to the last scan on close', async () => {
  // the photo icon sits on the bill rows of the list view
  await till.evaluate(() => localStorage.setItem('pos_screen_mode', 'list_view'));
  await till.reload();
  const icon = till.getByRole('button', { name: new RegExp(`^ดูรูป ${P.drill.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });
  await expect(icon).toBeVisible({ timeout: 30_000 });
  await expect(ipad.getByTestId('display-line')).toHaveCount(3);
  await expect(ipad.getByTestId('display-featured-name')).toHaveText(P.tape.name);
  await icon.click();
  const viewer = till.getByTestId('product-photo-viewer');
  await expect(viewer).toBeVisible();
  await expect(ipad.getByTestId('display-featured-name')).toHaveText(P.drill.name);
  await expectPhoto(ipad.getByTestId('display-featured-image'), [220, 38, 38]);
  await shoot(ipad, 'display-cashier-photo', IPAD_SIZES.slice(0, 1));
  await till.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(ipad.getByTestId('display-featured-name')).toHaveText(P.tape.name);
  await expect(ipad.getByTestId('display-featured-noimage')).toBeVisible();
  // back to the till's usual screen for the rest of the run
  await till.evaluate(() => localStorage.setItem('pos_screen_mode', 'touch_screen'));
  await till.reload();
  await expect(till.getByRole('button', { name: 'ชำระเงิน' }).first()).toBeVisible({ timeout: 30_000 });
  await expect(ipad.getByTestId('display-line')).toHaveCount(3);
});

test('QR payment: the iPad shows the SAME PromptPay QR as the cashier, follows the numpad amount', async () => {
  await till.getByRole('button', { name: 'ชำระเงิน' }).first().click();
  const pay = till.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await pay.getByRole('button', { name: /QR PromptPay \/ โอนเงิน/ }).click();
  const dlg = till.getByRole('dialog').filter({ hasText: 'รับชำระผ่าน QR PromptPay' });
  const cashierQr = dlg.getByTestId('promptpay-qr');
  // several accounts (left by earlier specs): the cashier picks the one set up above
  const choice = dlg.getByTestId('pay-bank-choice');
  await expect(cashierQr.or(choice)).toBeVisible();
  if (await choice.isVisible()) {
    await choice.getByRole('radio', { name: new RegExp(bankNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  }
  await expect(cashierQr).toHaveAttribute('data-amount', '3246.00');

  await expect(mode()).toHaveAttribute('data-mode', 'payment');
  await expect(ipad.getByTestId('display-qr-amount')).toHaveText('฿3,246.00');
  await expectCentred(ipad.getByTestId('display-qr-amount'), ipad.getByTestId('display-amount-panel'));
  await expectBright(ipad, 'display-payment');
  const ipadQr = ipad.getByTestId('display-qr');
  await expect(ipadQr).toBeVisible();
  const payload = await cashierQr.getAttribute('data-payload');
  expect(await decodeSvg(ipad, ipadQr)).toBe(payload);
  const box = (await ipadQr.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(300); // easy to scan across the counter
  await shoot(ipad, 'display-qr', IPAD_SIZES);

  // the cashier types another amount: both QR codes follow
  await dlg.getByRole('button', { name: 'กดเพื่อเปิด Numpad' }).click();
  const pad = till.getByRole('dialog').filter({ hasText: 'ระบุยอดโอนเงิน' });
  await expect(pad).toBeVisible();
  await till.keyboard.press('Delete');
  await till.keyboard.type('3000', { delay: 90 });
  await till.keyboard.press('Enter');
  await expect(pad).toBeHidden();
  await expect(cashierQr).toHaveAttribute('data-amount', '3000.00');
  await expect(ipad.getByTestId('display-qr-amount')).toHaveText('฿3,000.00');
  await expect.poll(async () => decodeSvg(ipad, ipadQr)).toBe(await cashierQr.getAttribute('data-payload'));

  // the iPad loses the network (Wi-Fi gone) while the QR is up: it may show an old amount, so it is gone within 5 s
  // and the customer is sent to the cashier's QR; when the network is back, the current QR returns by itself
  const dropped = Date.now();
  await ipadCtx.setOffline(true);
  await expect(ipad.getByTestId('display-qr-hidden')).toBeVisible({ timeout: 5_000 });
  const hiddenAfter = Date.now() - dropped;
  expect(hiddenAfter, `QR hidden after ${hiddenAfter} ms`).toBeLessThanOrEqual(5_000);
  await expect(ipad.getByTestId('display-qr')).toHaveCount(0);
  await expect(ipad.getByTestId('display-qr-hidden')).toContainText('กรุณาสแกน QR ที่จอพนักงาน');
  await expect(ipad.getByTestId('display-status')).toHaveAttribute('data-live', 'false');
  await shoot(ipad, 'display-qr-offline', IPAD_SIZES.slice(0, 1));
  await ipadCtx.setOffline(false);
  await expect(ipadQr).toBeVisible({ timeout: 15_000 });
  await expect(ipad.getByTestId('display-status')).toHaveAttribute('data-live', 'true');
  expect(await decodeSvg(ipad, ipadQr)).toBe(await cashierQr.getAttribute('data-payload'));

  // the cashier picks an account with no QR at all: the iPad shows the bank, the account number and the name as text
  await choice.getByRole('radio', { name: new RegExp(PLAIN_BANK.accountNumber) }).click();
  await expect(dlg).toContainText(PLAIN_BANK.accountNumber);
  const bankText = ipad.getByTestId('display-bank-text');
  await expect(bankText).toBeVisible();
  await expect(ipad.getByTestId('display-bank-name')).toHaveText(PLAIN_BANK.bankName);
  await expect(ipad.getByTestId('display-account-number')).toHaveText(PLAIN_BANK.accountNumber);
  await expect(bankText).toContainText(PLAIN_BANK.accountName);
  await expect(ipad.getByTestId('display-qr')).toHaveCount(0);
  await expect(ipad.getByTestId('display-qr-hidden')).toHaveCount(0);
  await expect(ipad.getByTestId('display-qr-amount')).toHaveText('฿3,000.00');
  await shoot(ipad, 'display-bank-text', IPAD_SIZES);
  // back to the PromptPay account: the QR returns
  await choice.getByRole('radio', { name: new RegExp(bankNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  await expect(ipadQr).toBeVisible();
  await expect(bankText).toHaveCount(0);

  // back to the method list: the QR leaves the iPad at once
  await till.keyboard.press('Escape');
  await expect(mode()).toHaveAttribute('data-mode', 'cart');
  await expect(ipad.getByTestId('display-qr')).toHaveCount(0);
});

test('cash payment: received and change on the iPad, then thank-you with the change and the member\'s points', async () => {
  // close the payment dialog (Escape stepped back to its method list), put the member on the bill, pay again
  const pay = till.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  if (await pay.isVisible()) {
    await till.keyboard.press('Escape');
    await expect(pay).toBeHidden();
  }
  await till.keyboard.press('Control+m');
  const picker = till.getByRole('dialog').filter({ hasText: 'เลือกลูกค้า' });
  await expect(picker).toBeVisible();
  await picker.getByPlaceholder(/ค้นหาชื่อ/).fill(MEMBER.phone);
  await picker.getByText(MEMBER.name).first().click();
  await expect(picker).toBeHidden();
  const masked = `สมาชิกจอลูกค้า ท***`;
  await expect(ipad.getByTestId('display-member')).toContainText(masked);
  await expect(ipad.getByTestId('display-member')).not.toContainText(MEMBER.phone);
  await till.getByRole('button', { name: 'ชำระเงิน' }).first().click();
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).click();
  const dlg = till.getByRole('dialog').last();
  for (let i = 0; i < 5; i++) await dlg.getByRole('button', { name: '฿1,000', exact: true }).click();
  await expect(mode()).toHaveAttribute('data-mode', 'payment');
  // waiting for the cash: only the amount to pay, very large (the change comes on the thank-you screen)
  await expect(ipad.getByTestId('display-cash-amount')).toHaveText('฿3,246.00');
  await expect(ipad.getByTestId('display-cash')).not.toContainText('รับเงิน');
  await expect(ipad.getByTestId('display-cash')).not.toContainText('เงินทอน');
  expect((await ipad.getByTestId('display-cash-amount').boundingBox())!.height).toBeGreaterThanOrEqual(96);
  await expectBright(ipad, 'display-payment');
  await shoot(ipad, 'display-cash', IPAD_SIZES);
  await dlg.getByRole('button', { name: 'ยืนยันรับเงินสด' }).click();
  await expect(till.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' })).toBeVisible();

  await expect(mode()).toHaveAttribute('data-mode', 'thanks');
  await expect(ipad.getByTestId('display-thanks-change')).toContainText('฿1,754.00');
  // 3,246 baht at 1 point per 100 baht = 32 points, as the server saved them on the bill
  await expect(ipad.getByTestId('display-thanks-points')).toHaveText(`${masked} ได้รับ +32 แต้ม`);
  await expectBright(ipad, 'display-thanks');
  const thanksAt = Date.now();
  await shoot(ipad, 'display-thanks', IPAD_SIZES);
  // the change stays up for 10 s (owner 2026-12-20), even while the till still shows the paid bill
  await ipad.waitForTimeout(Math.max(0, thanksAt + 7_500 - Date.now()));
  await expect(mode()).toHaveAttribute('data-mode', 'thanks');
  // then the idle screen at once, never the bill that was just paid (no 30 s wait on the empty cart)
  await expect(mode()).toHaveAttribute('data-mode', 'idle', { timeout: 6_000 });
  await expect(ipad.getByTestId('display-line')).toHaveCount(0);
  await till.keyboard.press('Escape');
  await expect(till.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' })).toBeHidden();
  await ipad.waitForTimeout(500);
  await expect(mode()).toHaveAttribute('data-mode', 'idle');
});

test('idle screen with the Bangkok clock and the LINE QR', async () => {
  await expect(mode()).toHaveAttribute('data-mode', 'idle');
  await expect(ipad.getByTestId('display-clock')).toHaveText(/^\d{2}:\d{2}$/);
  await expectBright(ipad, 'display-idle');
  // the shop's LINE OA "add friend" QR (ตั้งค่า > ข้อมูลร้าน): a phone camera opens exactly that link
  const lineQr = ipad.getByTestId('display-line-qr');
  await expect(lineQr).toBeVisible();
  expect(await decodeSvg(ipad, lineQr)).toBe(LINE_URL);
  expect((await lineQr.boundingBox())!.width).toBeGreaterThanOrEqual(170);
  await expect(ipad.getByTestId('display-line-friend')).toContainText('เพิ่มเพื่อนร้านเรา');
  await shoot(ipad, 'display-idle', IPAD_SIZES);
  // the next scan wakes it up
  await scan(till, P.tape.barcode);
  await expect(mode()).toHaveAttribute('data-mode', 'cart');
  await expect(ipad.getByTestId('display-line')).toHaveCount(1);
});

test('a new sale during the change screen: the iPad shows the new items at once', async () => {
  // pay the one line on the till in cash, then scan the next customer's item while the change is still up
  await expect(ipad.getByTestId('display-line')).toHaveCount(1);
  await till.getByRole('button', { name: 'ชำระเงิน' }).first().click();
  const pay = till.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await pay.getByRole('button', { name: /เงินสด \(Cash\)/ }).click();
  const dlg = till.getByRole('dialog').last();
  await dlg.getByRole('button', { name: '฿100', exact: true }).click();
  await dlg.getByRole('button', { name: 'ยืนยันรับเงินสด' }).click();
  const done = till.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' });
  await expect(done).toBeVisible();
  await expect(mode()).toHaveAttribute('data-mode', 'thanks');
  await expect(ipad.getByTestId('display-thanks-change')).toContainText('฿75.00');
  const thanksAt = Date.now();
  await till.keyboard.press('Escape');
  await expect(done).toBeHidden();
  await scan(till, P.drill.barcode);
  await expect(mode()).toHaveAttribute('data-mode', 'cart');
  expect(Date.now() - thanksAt, 'the new sale replaced the change screen before its 10 s').toBeLessThan(10_000);
  await expect(ipad.getByTestId('display-line')).toHaveCount(1);
  await expect(ipad.getByTestId('display-line').first()).toContainText(P.drill.name);
});

test('LINE QRs on the iPad: the shop add-friend QR, the walk-in "สมัครสมาชิก" QR, and the member "ผูก LINE" QR (one scan links and adds the shop)', async ({ browser }) => {
  await expect(mode()).toHaveAttribute('data-mode', 'cart');
  const view = ipad.getByTestId('display-line-qr-view');
  const openDisplayDialog = async () => {
    await till.getByTestId('pos-customer-display-button').click();
    await expect(till.getByTestId('customer-display-line')).toBeVisible();
  };
  // add-friend QR, put up from "จอลูกค้า" and taken down again
  await openDisplayDialog();
  await expect(till.getByTestId('customer-display-link-qr')).toHaveText('สมัครสมาชิกด้วย LINE'); // no member on the bill yet
  await till.getByTestId('customer-display-friend-qr').click();
  await expect(view).toHaveAttribute('data-kind', 'friend');
  expect(await decodeSvg(ipad, ipad.getByTestId('display-line-qr-code'))).toBe(LINE_URL);
  await expectBright(ipad, 'display-line-qr-view');
  for (const size of IPAD_SIZES) {
    await ipad.setViewportSize(size);
    expect(await horizontalOverflow(ipad)).toEqual([]);
    const b = (await ipad.getByTestId('display-line-qr-code').boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(size.height + 1);
    expect(b.width).toBeGreaterThanOrEqual(200);
  }
  await ipad.setViewportSize(IPAD_SIZES[0]);
  await shoot(ipad, 'display-line-friend-qr', IPAD_SIZES);
  await openDisplayDialog();
  await expect(till.getByTestId('customer-display-friend-qr')).toHaveAttribute('aria-pressed', 'true');
  await till.getByTestId('customer-display-friend-qr').click();
  await expect(view).toHaveCount(0);
  await expect(ipad.getByTestId('display-line')).toHaveCount(1);

  // no member on the bill: the walk-in signs up on the phone (name + phone); the new member goes on the bill
  await api('DELETE', '/online-shop/line/dev-tester', adminToken).catch(() => undefined); // the test profile is one LINE account
  await openDisplayDialog();
  await till.getByTestId('customer-display-link-qr').click();
  const signDlg = till.getByTestId('line-link-qr-dialog');
  await expect(signDlg).toContainText('สมัครสมาชิกด้วย LINE');
  await expect(till.getByTestId('line-link-qr')).toHaveAttribute('data-url', /\/shop\/signup\?t=/);
  const signUrl = (await till.getByTestId('line-link-qr').getAttribute('data-url'))!;
  await expect(view).toHaveAttribute('data-kind', 'signup');
  await expect(view).toHaveAttribute('data-state', 'waiting');
  expect(await decodeSvg(ipad, ipad.getByTestId('display-line-qr-code'))).toBe(signUrl);
  await shoot(ipad, 'display-line-signup-qr', IPAD_SIZES);
  await shoot(till, 'pos-line-signup-qr', SIZES);
  await till.setViewportSize({ width: 1366, height: 768 });
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const shopPage = await phoneCtx.newPage();
    await shopPage.goto(new URL(signUrl).pathname + new URL(signUrl).search);
    await expect(shopPage.getByTestId('shop-signup-submit')).toBeDisabled();
    await shopPage.getByTestId('shop-signup-name').fill(`สมัครเองจอลูกค้า ${TAG}`);
    await shopPage.getByTestId('shop-signup-phone').fill(`08${String(Date.now()).slice(-8)}`);
    expect(await horizontalOverflow(shopPage)).toEqual([]);
    await shoot(shopPage, 'shop-signup-form', [{ width: 390, height: 844 }]);
    await shopPage.getByTestId('shop-signup-phone').press('Enter');
    await expect(shopPage.getByTestId('shop-signup-done')).toContainText(`สมัครเองจอลูกค้า ${TAG}`);
  } finally {
    await phoneCtx.close();
  }
  await expect(till.getByTestId('line-signup-done')).toBeVisible({ timeout: 10_000 });
  await expect(till.getByTestId('line-signup-name')).toHaveText(`สมัครเองจอลูกค้า ${TAG}`);
  await expect(view).toHaveAttribute('data-state', 'done');
  await expect(view).toContainText('สมัครสมาชิกเรียบร้อย');
  await till.keyboard.press('Enter');
  await expect(signDlg).toBeHidden();
  await expect(view).toHaveCount(0);
  await expect(till.getByText(`สมัครเองจอลูกค้า ${TAG}`).first()).toBeVisible(); // on the bill

  // the member's "ผูก LINE" QR: the same QR on the till and on the iPad, gone when the window closes
  await till.keyboard.press('Control+m');
  const picker = till.getByRole('dialog').filter({ hasText: 'เลือกลูกค้า' });
  await picker.getByPlaceholder(/ค้นหาชื่อ/).fill(MEMBER.phone);
  await picker.getByText(MEMBER.name).first().click();
  await expect(picker).toBeHidden();
  await openDisplayDialog();
  await till.getByTestId('customer-display-link-qr').click();
  const linkDlg = till.getByTestId('line-link-qr-dialog');
  await expect(linkDlg).toBeVisible();
  await expect(till.getByTestId('line-link-qr')).toHaveAttribute('data-url', /\/join\?t=/);
  const tillUrl = await till.getByTestId('line-link-qr').getAttribute('data-url');
  await expect(view).toHaveAttribute('data-kind', 'link');
  await expect(view).toHaveAttribute('data-state', 'waiting');
  await expect(ipad.getByTestId('display-line-qr-member')).toHaveText('สมาชิก สมาชิกจอลูกค้า ท***');
  await expect(view).not.toContainText(MEMBER.phone);
  expect(await decodeSvg(ipad, ipad.getByTestId('display-line-qr-code'))).toBe(tillUrl);
  await expect(till.getByTestId('line-link-qr-on-display')).toBeVisible();
  for (const size of IPAD_SIZES) {
    await ipad.setViewportSize(size);
    expect(await horizontalOverflow(ipad)).toEqual([]);
  }
  await ipad.setViewportSize(IPAD_SIZES[0]);
  await shoot(ipad, 'display-line-link-qr', IPAD_SIZES);
  await shoot(till, 'pos-line-link-qr', SIZES);
  await till.setViewportSize({ width: 1366, height: 768 });
  await till.keyboard.press('Escape');
  await expect(linkDlg).toBeHidden();
  await expect(view).toHaveCount(0);
  await expect(mode()).toHaveAttribute('data-mode', 'cart');
});

test('a reloaded iPad stays paired and gets the live state at once', async () => {
  await ipad.reload();
  await expect(mode()).toHaveAttribute('data-mode', 'cart', { timeout: 20_000 });
  await expect(ipad.getByTestId('display-line')).toHaveCount(1);
});

test('the till closes (no publish): the iPad shows the closed screen', async () => {
  // as the server would after the till went quiet: a newer session publishing "closed"
  await api('POST', '/customer-display/publish', adminToken, {
    terminalId: TERMINAL,
    snapshot: { v: 1, session: `closed-${TAG}`, seq: 1, mode: 'closed', storeName: '', lines: [], lineCount: 0, itemCount: 0, discount: 0, total: 0, member: null, payment: null },
  });
  await expect(mode()).toHaveAttribute('data-mode', 'closed');
  await shoot(ipad, 'display-closed', IPAD_SIZES);
  // the till's next change takes over again
  await scan(till, P.tape.barcode);
  await expect(mode()).toHaveAttribute('data-mode', 'cart');
});

test('back office lists the display; unpairing sends the iPad back to the pairing code', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  // ตั้งค่า > ข้อมูลร้าน: the LINE OA link field refuses another site, saves a LINE link, and can be emptied
  await page.goto('/settings?tab=store');
  const lineInput = page.getByTestId('settings-line-friend-url');
  await expect(lineInput).toHaveValue(LINE_URL);
  await lineInput.fill('https://facebook.com/purim');
  await expect(page.getByRole('alert').filter({ hasText: 'ลิงก์เพิ่มเพื่อนจาก LINE OA' })).toBeVisible();
  await page.getByRole('button', { name: 'บันทึกข้อมูลร้าน' }).click();
  await expect(page.getByText(/ยังบันทึกไม่ได้/).first()).toBeVisible();
  expect((await api<{ lineFriendUrl: string | null }>('GET', '/settings', adminToken)).lineFriendUrl).toBe(LINE_URL);
  await lineInput.fill('https://line.me/R/ti/p/@purim-e2e');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page)).toEqual([]);
  }
  if (SHOT_DIR) {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await lineInput.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOT_DIR, `settings-line-friend-${size.width}x${size.height}.png`) });
    }
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByRole('button', { name: 'บันทึกข้อมูลร้าน' }).click();
  await expect.poll(async () => (await api<{ lineFriendUrl: string | null }>('GET', '/settings', adminToken)).lineFriendUrl).toBe('https://line.me/R/ti/p/@purim-e2e');

  await page.goto('/settings?tab=devices');
  const card = page.getByTestId('customer-display-settings');
  const row = card.locator('tr').filter({ hasText: 'จอลูกค้า' }).filter({ hasText: 'เชื่อมต่ออยู่' }).first();
  await expect(row).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page)).toEqual([]);
  }
  if (SHOT_DIR) {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOT_DIR, `settings-displays-${size.width}x${size.height}.png`) });
    }
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await row.getByRole('button', { name: 'เลิกจับคู่' }).click();
  const confirm = page.getByRole('dialog').filter({ hasText: 'เลิกจับคู่' });
  await expect(confirm.getByRole('button', { name: 'เลิกจับคู่' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(confirm).toBeHidden();
  await expect(ipad.getByTestId('display-pairing')).toBeVisible({ timeout: 15_000 });
  await expect(till.getByTestId('pos-customer-display-dot')).toHaveCount(0, { timeout: 15_000 });
});

test('the display page and its API are not reachable through the internet tunnel', async ({ request }) => {
  expect((await request.get(`${FRONTEND_URL}/customer-display`, { headers: { 'cf-ray': '8f00aa-SIN' } })).status()).toBe(404);
  expect((await request.post(`${FRONTEND_URL}/api/customer-display/pair/start`, { headers: { 'cf-ray': '8f00aa-SIN' } })).status()).toBe(404);
});
