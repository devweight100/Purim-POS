import http from 'node:http';
import { randomUUID } from 'node:crypto';
import jsQR from 'jsqr';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { ADMIN, BACKEND_DIR, BACKEND_URL, CASHIER, LINE_MOCK_PORT } from './env';
import { api, apiLogin, cartItems, scan, uiLogin, openCartTools } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';
import { buildPromptPayPayload } from '../../shared/src/promptpay';

/**
 * Owner 2026-12-10 (docs/pos-bill-image.md):
 * - "ย้ายปุ่มพักบิลกับดูบิลพักมาไว้ข้างกัน หรือใช้ปุ่มเดียวกัน": one button (items = hold, empty = held bills);
 * - "เอาปุ่มรีเฟรชข้อมูลออกไป": no refresh button (F5 still refreshes);
 * - "ปุ่มคัดลอกบิลเป็นรูปภาพ": the bill as a PNG on the clipboard (desktop app bridge, browser clipboard, else a file);
 * - "ปุ่มส่ง LINE": the picture goes to the LINE accounts linked to the bill's member (mocked LINE API);
 * - "เด้งหน้าต่างให้เลือกวิธีชำระเงิน": cash on delivery / transfer (account + PromptPay QR with the amount locked, the
 *   account's own QR picture, or the number only); closed bills too: paid = stamped, credit = what is still owed.
 * Owner 2026-12-25: at most 12 lines per picture, the total + QR ALWAYS their own last picture; "ไลน์ร้าน" sends any
 * bill to the shop's LINE group.
 * Both POS layouts, the owner's 3 window sizes.
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString(36).slice(-5);
const P = [1, 2, 3].map((i) => ({ name: `สินค้ารูปบิล ${i}-${TAG}`, barcode: `88593${TAG.replace(/\D/g, '').padEnd(5, '0').slice(0, 5)}${i}`, price: 25 * i }));
const LONG: string[] = [];
const M = { name: `สมาชิกรูปบิล ${TAG}`, phone: `08${String(Date.now()).slice(-8)}` };
const LINE_USER = 'U' + '7a'.repeat(16);
const pushes: { to: string; messages: { type: string; text?: string; originalContentUrl?: string; previewImageUrl?: string }[] }[] = [];
let lineMock: http.Server;
let A = '';
let memberId = '';
const PP = { bankName: 'ธนาคารกสิกรไทย', accountName: `ร้านพร้อมเพย์ ${TAG}`, accountNumber: `701-${String(Date.now()).slice(-7)}`, promptpayType: 'MOBILE', promptpayId: '0899999999' };
const GROUP = 'C' + '6b'.repeat(16);
const PLAIN = { bankName: 'ธนาคารไทยพาณิชย์', accountName: `ร้านเลขบัญชี ${TAG}`, accountNumber: `702-${String(Date.now()).slice(-7)}` };
let groupBefore: string | null = null;
let before: { publicBaseUrl: string | null; hasMessagingToken: boolean } = { publicBaseUrl: null, hasMessagingToken: false };

const db = () => {
  const req = createRequire(path.join(BACKEND_DIR, 'package.json'));
  const { PrismaClient } = req('@prisma/client');
  return new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
};

async function setGroup(staffGroupId: string | null) {
  const prisma = db();
  try {
    await prisma.onlineShopConfig.update({ where: { id: 1 }, data: { staffGroupId } });
  } finally {
    await prisma.$disconnect();
  }
}

test.beforeAll(async () => {
  A = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  for (const p of P) {
    const r = await api<{ id: string }>('POST', '/products', A, { name: p.name, barcodes: [p.barcode], unit: 'ชิ้น', basePrice: p.price, priceLevel1: p.price, costPrice: 1 });
    await api('POST', '/inventory/adjust', A, { productId: r.id, type: 'ADD', amount: 50, reason: 'e2e รูปบิล' });
  }
  memberId = (await api<{ id: string }>('POST', '/customers', A, { name: M.name, phone: M.phone })).id;
  await api('POST', '/bank-accounts', A, PP);
  await api('POST', '/bank-accounts', A, PLAIN);
  before = await api('GET', '/online-shop/config', A);
  const prisma = db();
  try {
    await prisma.lineGroup.upsert({ where: { groupId: GROUP }, create: { groupId: GROUP, name: 'หน้าร้านทดสอบ' }, update: { leftAt: null } });
    groupBefore = (await prisma.onlineShopConfig.findUnique({ where: { id: 1 }, select: { staffGroupId: true } }))?.staffGroupId ?? null;
  } finally {
    await prisma.$disconnect();
  }
  await api('PUT', '/online-shop/config', A, { messagingToken: 'tok-' + 'e'.repeat(40), publicBaseUrl: 'https://shop.example.com' });

  lineMock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v2/bot/message/push') {
        const b = JSON.parse(body);
        pushes.push({ to: b.to, messages: b.messages });
        res.end('{}');
      } else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
  });
  await new Promise<void>((r) => lineMock.listen(LINE_MOCK_PORT, '127.0.0.1', () => r()));
});

test.afterAll(async () => {
  await new Promise((r) => lineMock?.close(r));
  await setGroup(groupBefore);
  const prisma = db();
  await prisma.lineGroup.deleteMany({ where: { groupId: GROUP } }).finally(() => prisma.$disconnect());
  await api('PUT', '/online-shop/config', A, { publicBaseUrl: before.publicBaseUrl || '', ...(before.hasMessagingToken ? {} : { messagingToken: '' }) }).catch(() => undefined);
});

async function ensureShift(page: Page) {
  const dlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await dlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor();
  if (await dlg.isVisible()) {
    await dlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true }).fill('500');
    await dlg.getByRole('button', { name: 'ตกลง' }).click();
    await expect(dlg).toBeHidden();
  }
}

async function openPos(page: Page, mode: 'list_view' | 'touch_screen') {
  await page.addInitScript((m) => localStorage.setItem('pos_screen_mode', m), mode);
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  await page.reload();
  await ensureShift(page);
}

async function ringUp(page: Page) {
  for (const p of P) await scan(page, p.barcode);
  await expect.poll(async () => (await cartItems(page)).length).toBe(P.length);
}

async function pickMember(page: Page) {
  await page.keyboard.press('Control+m');
  const picker = page.getByTestId('pos-member-picker');
  await picker.getByPlaceholder(/ค้นหาชื่อ/).pressSequentially(M.phone, { delay: 60 });
  await expect(picker.getByText(M.name)).toBeVisible();
  await picker.getByPlaceholder(/ค้นหาชื่อ/).press('Enter');
  await expect(picker).toBeHidden();
}

const toast = (page: Page, text: string | RegExp) => page.locator('[data-sonner-toast]').filter({ hasText: text }).first();

test('list layout: one hold-bill button, no refresh button; F5 still refreshes; bar fits the 3 sizes', async ({ page }) => {
  await openPos(page, 'list_view');
  const bar = page.getByTestId('pos-list-action-bar');
  await expect(page.getByTestId('pos-refresh')).toHaveCount(0);
  await expect(bar.getByRole('button', { name: /รีเฟรช/ })).toHaveCount(0);
  await expect(bar.getByRole('button', { name: /^ดูบิลพัก/ })).toHaveCount(0);
  const held = page.getByTestId('pos-held-btn');
  await expect(held).toHaveCount(1);
  await expect(held).toContainText('บิลพัก');

  await ringUp(page);
  await expect(held).toContainText('พักบิล');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(200);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    expect(await spacingIssues(page, '[data-testid="pos-list-action-bar"]'), `${size.width}x${size.height}`).toEqual([]);
    for (const id of ['pos-held-btn', 'pos-bill-image-copy', 'pos-bill-image-line', 'pos-bill-image-shop']) await expect(page.getByTestId(id), `${id} ${size.width}`).toBeInViewport();
  }
  await page.setViewportSize(SIZES[0]);

  // items: the button holds the bill; empty: the same button opens the held bills
  await held.click();
  await expect.poll(async () => (await cartItems(page)).length).toBe(0);
  await expect(page.getByTestId('pos-held-badge')).toHaveText('1');
  await expect(held).toContainText('บิลพัก');
  await held.click();
  const sheet = page.getByRole('dialog').filter({ hasText: 'บิลที่พักไว้' });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // F5 still refreshes without a button
  const full = page.waitForResponse((r) => { const u = new URL(r.url()); return u.pathname === '/api/products/sync' && !u.searchParams.get('since') && r.ok(); });
  await page.keyboard.press('F5');
  await full;
  await expect(toast(page, /รีเฟรชข้อมูลแล้ว/)).toBeVisible();
});

const dialog = (page: Page) => page.getByTestId('bill-share-dialog');

/** the QR found in a picture (null = none) */
async function qrIn(buf: Buffer): Promise<string | null> {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data ?? null;
}

async function linkLine() {
  const prisma = db();
  try {
    await prisma.shopVisitor.upsert({ where: { lineUserId: LINE_USER }, create: { lineUserId: LINE_USER, customerId: memberId }, update: { customerId: memberId } });
  } finally {
    await prisma.$disconnect();
  }
}

/** pick a method (keys 1 / 2) and an account (click), then Enter */
async function choose(page: Page, method: 'COD' | 'TRANSFER', account?: string) {
  const d = dialog(page);
  await expect(d).toBeVisible();
  // keys go to the dialog once focus has moved into it (on the confirm button)
  await expect(d.getByTestId('bill-share-confirm')).toBeFocused();
  await page.keyboard.press(method === 'COD' ? '1' : '2');
  await expect(d.getByTestId(`bill-share-method-${method}`)).toHaveAttribute('aria-checked', 'true');
  if (account) {
    const row = d.getByTestId('bill-share-bank').filter({ hasText: account });
    await row.click();
    await expect(row).toHaveAttribute('aria-checked', 'true');
  }
  await page.keyboard.press('Enter');
  await expect(d).toBeHidden();
}

const lineImage = async (u: string) => {
  const url = new URL(u);
  expect(url.origin).toBe('https://shop.example.com');
  const res = await fetch(`${BACKEND_URL}${url.pathname}${url.search}`);
  expect(res.status).toBe(200);
  return Buffer.from(await res.arrayBuffer());
};

test('รูปบิล: payment dialog first; the bill (with how to pay, QR inside) as a PNG on the clipboard, through the desktop app, or saved as a file', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openPos(page, 'list_view');
  const copy = page.getByTestId('pos-bill-image-copy');
  await expect(copy).toBeDisabled(); // empty bill
  await ringUp(page);
  await pickMember(page);
  const readPng = async () => Buffer.from(await page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    const blob = await items[0].getType('image/png');
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (const x of buf) s += String.fromCharCode(x);
    return btoa(s);
  }), 'base64');

  // 1. the dialog shows the bill's amount; Esc closes it and nothing is copied
  await copy.click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByTestId('bill-share-due')).toHaveText('฿150.00');
  await expect(dialog(page).getByTestId('bill-share-confirm')).toBeFocused();
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    await expect(dialog(page).getByTestId('bill-share-confirm'), `${size.width}`).toBeInViewport();
  }
  await page.setViewportSize(SIZES[0]);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();

  // 2. cash on delivery (secure page: the browser clipboard): picture 1 = the lines is copied at once, Enter copies
  //    picture 2 = the total, Enter again closes
  const pagesDlg = page.getByTestId('bill-pages-dialog');
  const next = page.getByTestId('bill-pages-next');
  await copy.click();
  await choose(page, 'COD');
  await expect(pagesDlg).toBeVisible();
  await expect(page.getByTestId('bill-page')).toHaveCount(2);
  await expect(page.getByTestId('bill-page').nth(0)).toContainText('คัดลอกแล้ว');
  await expect(page.getByTestId('bill-page').nth(1)).toContainText('ยังไม่ได้คัดลอก');
  await expect(next).toBeFocused();
  const lines = await readPng();
  const meta = await sharp(lines).metadata();
  expect(meta.format).toBe('png');
  expect(meta.width).toBe(1120); // 560 css px at 2x, sharp on a phone
  await page.keyboard.press('Enter');
  await expect(next).toHaveText(/เสร็จ/);
  await expect(next).toBeFocused();
  const cod = await readPng();
  expect(cod.equals(lines)).toBe(false);
  expect(await qrIn(cod)).toBeNull();
  await page.keyboard.press('Enter');
  await expect(pagesDlg).toBeHidden();
  await expect(page.locator('[data-bill-image]')).toHaveCount(0); // drawn off-screen and removed again

  // 3. transfer to the PromptPay account: the QR (amount locked) is in the last picture only
  await copy.click();
  await choose(page, 'TRANSFER', PP.accountName);
  await expect(next).toBeFocused();
  expect(await qrIn(await readPng())).toBeNull();
  await page.keyboard.press('Enter');
  await expect(next).toHaveText(/เสร็จ/);
  expect(await qrIn(await readPng())).toBe(buildPromptPayPayload('MOBILE', PP.promptpayId, 150));
  // a click copies any picture again
  await page.getByTestId('bill-page').nth(0).click();
  await expect(next).toHaveText(/คัดลอกรูปที่ 2/);
  expect(await qrIn(await readPng())).toBeNull();
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `pages ${size.width}`).toEqual([]);
    expect(await spacingIssues(page, '[data-testid="bill-pages-dialog"]'), `pages ${size.width}`).toEqual([]);
    await expect(next, `pages ${size.width}`).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize(SIZES[0]);
  await page.keyboard.press('Escape');
  await expect(pagesDlg).toBeHidden();

  // 4. the desktop app (client PCs on http://<LAN IP>): its bridge copies each PNG; the last choice is remembered
  await page.evaluate(() => {
    (window as unknown as { __copied: string[] }).__copied = [];
    (window as unknown as { electronAPI: { copyImage: (u: string) => Promise<boolean> } }).electronAPI = {
      copyImage: async (u: string) => { (window as unknown as { __copied: string[] }).__copied.push(u); return true; },
    };
  });
  await copy.click();
  await expect(dialog(page).getByTestId('bill-share-confirm')).toBeFocused();
  await expect(dialog(page).getByTestId('bill-share-method-TRANSFER')).toHaveAttribute('aria-checked', 'true');
  await expect(dialog(page).getByTestId('bill-share-bank').filter({ hasText: PP.accountName })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Enter');
  await expect(next).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied.length)).toBe(2);
  expect(await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied.map((u) => u.slice(0, 22)))).toEqual(Array(2).fill('data:image/png;base64,'));
  await expect(next).toHaveText(/เสร็จ/);
  await page.keyboard.press('Enter');
  await expect(pagesDlg).toBeHidden();

  // 5. no way to copy (older desktop app on http): every picture is saved as a file instead
  await page.evaluate(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  });
  const files: string[] = [];
  page.on('download', (d) => files.push(d.suggestedFilename()));
  await copy.click();
  await choose(page, 'COD');
  await expect.poll(() => files.length).toBe(2);
  expect(files.sort().map((f) => f.replace(/\d{8}-\d{4}/, 'T'))).toEqual(['bill-T-1.png', 'bill-T-2.png']);
  await expect(toast(page, 'บันทึกรูปบิลเป็นไฟล์แล้ว 2 รูป')).toBeVisible();
  await expect(pagesDlg).toBeHidden();
});

test('more than 12 lines: 12 + the rest + the total; ไลน์ร้าน sends any bill (no member) to the shop group', async ({ page }) => {
  for (let i = 1; i <= 13; i++) {
    const barcode = `88594${TAG.replace(/\D/g, '').padEnd(5, '0').slice(0, 5)}${String(i).padStart(2, '0')}`;
    LONG.push(barcode);
    const p = await api<{ id: string }>('POST', '/products', A, { name: `สินค้าบิลยาว ${i}-${TAG}`, barcodes: [barcode], unit: 'ชิ้น', basePrice: 10, priceLevel1: 10, costPrice: 1 });
    await api('POST', '/inventory/adjust', A, { productId: p.id, type: 'ADD', amount: 50, reason: 'e2e รูปบิล' });
  }
  await openPos(page, 'list_view');
  for (const b of LONG) await scan(page, b);
  await expect.poll(async () => (await cartItems(page)).length).toBe(13);
  const shop = page.getByTestId('pos-bill-image-shop');
  await expect(page.getByTestId('pos-bill-image-line')).toBeDisabled();
  await expect(shop).toBeEnabled();

  // no group chosen yet: the reason, no dialog, nothing sent
  await setGroup(null);
  pushes.length = 0;
  await shop.click();
  await expect(toast(page, 'ยังไม่ได้เลือกกลุ่ม LINE ของร้าน')).toBeVisible();
  await expect(dialog(page)).toBeHidden();

  await setGroup(GROUP);
  await shop.click();
  await expect(dialog(page)).toContainText('ส่งเข้ากลุ่ม หน้าร้านทดสอบ');
  await choose(page, 'TRANSFER', PP.accountName);
  await expect(toast(page, 'ส่งรูปบิลไปที่ ไลน์ร้าน (กลุ่ม หน้าร้านทดสอบ) แล้ว')).toBeVisible();
  expect(pushes).toHaveLength(1);
  expect(pushes[0].to).toBe(GROUP);
  expect(pushes[0].messages.map((m) => m.type)).toEqual(['text', 'text', 'image', 'image', 'image']);
  expect(pushes[0].messages[0].text).toContain('ลูกค้า: ลูกค้าทั่วไป');
  const pics = await Promise.all(pushes[0].messages.slice(2).map((m) => lineImage(m.originalContentUrl!)));
  const [first, second, total] = pics;
  // 12 lines are much taller than 1 line; the QR is in the last one only
  expect((await sharp(first).metadata()).height!).toBeGreaterThan((await sharp(second).metadata()).height! * 1.8);
  expect([await qrIn(first), await qrIn(second), await qrIn(total)]).toEqual([null, null, buildPromptPayPayload('MOBILE', PP.promptpayId, 130)]);
  if (process.env.E2E_SHOT_DIR) for (const [i, p] of pics.entries()) await sharp(p).toFile(path.join(process.env.E2E_SHOT_DIR, `bill-picture-${i + 1}.jpg`));
  expect((await cartItems(page)).length).toBe(13); // nothing sold or held
});

test('ส่ง LINE: needs a member; a member without LINE gets the link QR before the dialog; always text + lines + total picture', async ({ page }) => {
  await openPos(page, 'list_view');
  const send = page.getByTestId('pos-bill-image-line');
  await ringUp(page);
  await expect(send).toBeDisabled(); // no member on the bill
  await expect(send).toHaveAttribute('title', /เลือกลูกค้าสมาชิกก่อน/);
  await pickMember(page);
  await expect(send).toBeEnabled();

  // not linked to LINE yet: the "ผูก LINE" QR window instead of the payment dialog (e2e/69-line-link-qr.spec.ts)
  pushes.length = 0;
  await send.click();
  await expect(page.getByTestId('line-link-qr-dialog')).toBeVisible();
  await expect(dialog(page)).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('line-link-qr-dialog')).toBeHidden();
  expect(pushes).toHaveLength(0);

  // the member links LINE in the online shop (here: written directly)
  await linkLine();
  await send.click();
  await choose(page, 'TRANSFER', PP.accountName);
  await expect(toast(page, `ส่งรูปบิลไปที่ LINE ของ ${M.name} แล้ว`)).toBeVisible();
  expect(pushes).toHaveLength(1);
  expect(pushes[0].to).toBe(LINE_USER);
  const [text, bill, qr] = pushes[0].messages;
  expect(text.type).toBe('text');
  expect(text.text).toContain(M.name);
  expect(text.text).toContain(`เลขที่บัญชี ${PP.accountNumber}`);
  expect(text.text).toContain('ล็อกยอด ฿150.00');
  // LINE loads the pictures from the shop's address; here from the backend directly (same path, signed)
  const full = await sharp(await lineImage(bill.originalContentUrl!)).metadata();
  expect([full.format, full.width]).toEqual(['jpeg', 1120]);
  const small = await sharp(await lineImage(bill.previewImageUrl!)).metadata();
  expect([small.format, small.width]).toEqual(['jpeg', 480]);
  const qrPic = await lineImage(qr.originalContentUrl!);
  expect(await qrIn(qrPic)).toBe(buildPromptPayPayload('MOBILE', PP.promptpayId, 150));
  if (process.env.E2E_SHOT_DIR) await sharp(qrPic).toFile(path.join(process.env.E2E_SHOT_DIR, 'bill-line-qr.jpg'));

  // an account without QR: its number only, the total picture has no QR
  await send.click();
  await choose(page, 'TRANSFER', PLAIN.accountName);
  await expect.poll(() => pushes.length).toBe(2);
  expect(pushes[1].messages).toHaveLength(3);
  expect(await qrIn(await lineImage(pushes[1].messages[2].originalContentUrl!))).toBeNull();
  expect(pushes[1].messages[0].text).toContain(`เลขที่บัญชี ${PLAIN.accountNumber}`);

  // cash on delivery
  await send.click();
  await choose(page, 'COD');
  await expect.poll(() => pushes.length).toBe(3);
  expect(pushes[2].messages).toHaveLength(3);
  expect(pushes[2].messages[0].text).toContain('เงินสด เก็บเงินปลายทาง');
  // the cart is untouched: nothing was sold or held
  expect((await cartItems(page)).length).toBe(P.length);
});

test('closed bills: POS history and the back-office bills page; paid = at once ("ชำระแล้ว"), credit = the dialog for what is still owed', async ({ page, browser }) => {
  await linkLine();
  const prisma = db();
  let productId = '';
  try {
    productId = (await prisma.product.findFirst({ where: { name: P[2].name }, select: { id: true } })).id;
  } finally {
    await prisma.$disconnect();
  }
  const shift = (await api<{ shift: { id: string } }>('POST', '/shifts/open', A, { startingCash: 0, terminalId: 'e2e-billshare-' + TAG })).shift;
  const sell = (payments: unknown[]) => api<{ id: string; orderNumber: string }>('POST', '/orders/checkout', A, {
    clientOrderId: randomUUID(), shiftId: shift.id, customerId: memberId, items: [{ productId, quantity: 4, unitPrice: 75 }], payments,
  });
  const paid = await sell([{ method: 'CASH', amount: 300 }]);
  const credit = await sell([{ method: 'CASH', amount: 100 }, { method: 'CREDIT_DEBT', amount: 200 }]);

  // POS history
  await openPos(page, 'list_view');
  await page.getByRole('button', { name: /ประวัติ/ }).first().click();
  const histRow = (orderNumber: string) => page.locator('tr', { hasText: orderNumber }).first();
  // the three buttons sit next to A4 in each row (the tools menu keeps its 8 items); the 3 sizes
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    for (const id of ['pos-history-bill-copy', 'pos-history-bill-line', 'pos-history-bill-shop']) await expect(histRow(paid.orderNumber).getByTestId(id), `${id} ${size.width}`).toBeInViewport();
  }
  await page.setViewportSize(SIZES[0]);
  pushes.length = 0;
  await histRow(paid.orderNumber).getByTestId('pos-history-bill-line').click();
  await expect(toast(page, `ส่งรูปบิลไปที่ LINE ของ ${M.name} แล้ว`)).toBeVisible();
  await expect(dialog(page)).toBeHidden(); // paid: nothing to choose
  expect(pushes[0].messages).toHaveLength(3);
  expect(pushes[0].messages[0].text).toContain(`บิลเลขที่ ${paid.orderNumber}`);
  expect(pushes[0].messages[0].text).toContain('บิลนี้ชำระเงินครบแล้ว');

  await histRow(credit.orderNumber).getByTestId('pos-history-bill-line').click();
  await expect(dialog(page).getByTestId('bill-share-due')).toHaveText('฿200.00');
  await expect(dialog(page)).toContainText('ชำระแล้ว ฿100.00');
  await choose(page, 'COD');
  await expect.poll(() => pushes.length).toBe(2);
  expect(pushes[1].messages[0].text).toContain(`ยอดค้างชำระ ฿200.00 (ชำระแล้ว ฿100.00)`);

  // ไลน์ร้าน for a closed bill: paid = at once
  await setGroup(GROUP);
  await histRow(paid.orderNumber).getByTestId('pos-history-bill-shop').click();
  await expect.poll(() => pushes.length).toBe(3);
  expect(pushes[2].to).toBe(GROUP);
  expect(pushes[2].messages[0].text).toContain(`ลูกค้า: ${M.name} ${M.phone}\nบิลเลขที่ ${paid.orderNumber}`);

  // back office: the bills page menu and the bill's own dialog
  const ctx = await browser.newContext();
  const office = await ctx.newPage();
  await uiLogin(office, ADMIN.username, ADMIN.password, { start: 'stay' });
  await office.goto('/orders');
  const row = office.locator('tr', { hasText: credit.orderNumber }).first();
  await row.locator('td').last().locator('button').last().click();
  await office.getByRole('menu').getByTestId('orders-bill-line').click();
  await expect(dialog(office).getByTestId('bill-share-due')).toHaveText('฿200.00');
  await choose(office, 'TRANSFER', PLAIN.accountName);
  await expect.poll(() => pushes.length).toBe(4);
  expect(pushes[3].messages[0].text).toContain(`เลขที่บัญชี ${PLAIN.accountNumber}`);
  await row.locator('td').nth(1).click();
  await expect(office.getByTestId('order-detail-bill-copy')).toBeVisible();
  await expect(office.getByTestId('order-detail-bill-line')).toBeEnabled();
  await expect(office.getByTestId('order-detail-bill-shop')).toBeEnabled();
  await ctx.close();
});

test('touch layout: รูปบิล / ส่ง LINE in the cart tools (⋯), one hold-bill button, no refresh button; 3 sizes', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openPos(page, 'touch_screen');
  await expect(page.getByTestId('pos-refresh')).toHaveCount(0);
  await ringUp(page);
  // folded until ⋯ is pressed (owner 2027-01-02, docs/pos-touch-clean.md)
  await expect(page.getByTestId('pos-bill-image-copy')).toHaveCount(0);
  await openCartTools(page);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(200);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    expect(await spacingIssues(page, '[data-testid="pos-bill-image-bar"]'), `${size.width}x${size.height}`).toEqual([]);
    for (const id of ['pos-bill-image-copy', 'pos-bill-image-line', 'pos-bill-image-shop', 'pos-held-btn']) await expect(page.getByTestId(id), `${id} ${size.width}`).toBeInViewport();
  }
  await page.setViewportSize(SIZES[0]);
  await page.getByTestId('pos-bill-image-copy').click();
  await choose(page, 'COD');
  await expect(page.getByTestId('bill-pages-next')).toBeFocused();
});
