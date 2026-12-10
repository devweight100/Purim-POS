import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { ADMIN, BACKEND_DIR, BACKEND_URL, CASHIER, LINE_MOCK_PORT } from './env';
import { api, apiLogin, cartItems, scan, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Owner 2026-12-10 (docs/pos-bill-image.md):
 * - "ย้ายปุ่มพักบิลกับดูบิลพักมาไว้ข้างกัน หรือใช้ปุ่มเดียวกัน": one button (items = hold, empty = held bills);
 * - "เอาปุ่มรีเฟรชข้อมูลออกไป": no refresh button (F5 still refreshes);
 * - "ปุ่มคัดลอกบิลเป็นรูปภาพ": the bill as a PNG on the clipboard (desktop app bridge, browser clipboard, else a file);
 * - "ปุ่มส่ง LINE": the picture goes to the LINE accounts linked to the bill's member (mocked LINE API).
 * Both POS layouts, the owner's 3 window sizes.
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString(36).slice(-5);
const P = [1, 2, 3].map((i) => ({ name: `สินค้ารูปบิล ${i}-${TAG}`, barcode: `88593${TAG.replace(/\D/g, '').padEnd(5, '0').slice(0, 5)}${i}`, price: 25 * i }));
const M = { name: `สมาชิกรูปบิล ${TAG}`, phone: `08${String(Date.now()).slice(-8)}` };
const LINE_USER = 'U' + '7a'.repeat(16);
const pushes: { to: string; messages: { type: string; text?: string; originalContentUrl?: string; previewImageUrl?: string }[] }[] = [];
let lineMock: http.Server;
let A = '';
let memberId = '';
let before: { publicBaseUrl: string | null; hasMessagingToken: boolean } = { publicBaseUrl: null, hasMessagingToken: false };

const db = () => {
  const req = createRequire(path.join(BACKEND_DIR, 'package.json'));
  const { PrismaClient } = req('@prisma/client');
  return new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
};

test.beforeAll(async () => {
  A = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  for (const p of P) {
    const r = await api<{ id: string }>('POST', '/products', A, { name: p.name, barcodes: [p.barcode], unit: 'ชิ้น', basePrice: p.price, priceLevel1: p.price, costPrice: 1 });
    await api('POST', '/inventory/adjust', A, { productId: r.id, type: 'ADD', amount: 50, reason: 'e2e รูปบิล' });
  }
  memberId = (await api<{ id: string }>('POST', '/customers', A, { name: M.name, phone: M.phone })).id;
  before = await api('GET', '/online-shop/config', A);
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
    for (const id of ['pos-held-btn', 'pos-bill-image-copy', 'pos-bill-image-line']) await expect(page.getByTestId(id), `${id} ${size.width}`).toBeInViewport();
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

test('รูปบิล: the bill as a PNG on the clipboard (browser), through the desktop app, or saved as a file', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openPos(page, 'list_view');
  const copy = page.getByTestId('pos-bill-image-copy');
  await expect(copy).toBeDisabled(); // empty bill
  await ringUp(page);
  await pickMember(page);

  // 1. a secure page (localhost): the browser clipboard
  await copy.click();
  await expect(toast(page, 'คัดลอกรูปบิลแล้ว')).toBeVisible();
  const b64 = await page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    const blob = await items[0].getType('image/png');
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (const x of buf) s += String.fromCharCode(x);
    return btoa(s);
  });
  const png = Buffer.from(b64, 'base64');
  const meta = await sharp(png).metadata();
  expect(meta.format).toBe('png');
  expect(meta.width).toBe(1120); // 560 css px at 2x, sharp on a phone
  expect(meta.height!).toBeGreaterThan(500);
  if (process.env.E2E_SHOT_DIR) await sharp(png).toFile(path.join(process.env.E2E_SHOT_DIR, 'bill-image.png'));

  await expect(page.locator('[data-bill-image]')).toHaveCount(0); // drawn off-screen and removed again

  // 2. the desktop app (client PCs on http://<LAN IP>): its bridge copies the PNG
  await page.evaluate(() => {
    (window as unknown as { __copied: string[] }).__copied = [];
    (window as unknown as { electronAPI: { copyImage: (u: string) => Promise<boolean> } }).electronAPI = {
      copyImage: async (u: string) => { (window as unknown as { __copied: string[] }).__copied.push(u); return true; },
    };
  });
  await copy.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied.length)).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied[0].slice(0, 22))).toBe('data:image/png;base64,');

  // 3. no way to copy (older desktop app on http): the picture is saved as a file instead
  await page.evaluate(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  });
  const download = page.waitForEvent('download');
  await copy.click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^bill-\d{8}-\d{4}\.png$/);
  await expect(toast(page, 'บันทึกรูปบิลเป็นไฟล์แล้ว')).toBeVisible();
});

test('ส่ง LINE: needs a member; a member without LINE is told; a linked member gets the text + picture', async ({ page }) => {
  await openPos(page, 'list_view');
  const send = page.getByTestId('pos-bill-image-line');
  await ringUp(page);
  await expect(send).toBeDisabled(); // no member on the bill
  await expect(send).toHaveAttribute('title', /เลือกลูกค้าสมาชิกก่อน/);
  await pickMember(page);
  await expect(send).toBeEnabled();

  // not linked to LINE yet
  pushes.length = 0;
  await send.click();
  await expect(toast(page, 'ยังไม่ได้เชื่อม LINE')).toBeVisible();
  expect(pushes).toHaveLength(0);

  // the member links LINE in the online shop (here: written directly)
  const prisma = db();
  try {
    await prisma.shopVisitor.upsert({ where: { lineUserId: LINE_USER }, create: { lineUserId: LINE_USER, customerId: memberId }, update: { customerId: memberId } });
  } finally {
    await prisma.$disconnect();
  }
  await send.click();
  await expect(toast(page, `ส่งรูปบิลไปที่ LINE ของ ${M.name} แล้ว`)).toBeVisible();
  expect(pushes).toHaveLength(1);
  expect(pushes[0].to).toBe(LINE_USER);
  expect(pushes[0].messages[0]).toMatchObject({ type: 'text', text: expect.stringContaining(M.name) });
  const img = pushes[0].messages[1];
  expect(img.type).toBe('image');
  // LINE loads the picture from the shop's address; here from the backend directly (same path, signed)
  const load = async (u: string) => {
    const url = new URL(u);
    expect(url.origin).toBe('https://shop.example.com');
    const res = await fetch(`${BACKEND_URL}${url.pathname}${url.search}`);
    expect(res.status).toBe(200);
    return sharp(Buffer.from(await res.arrayBuffer())).metadata();
  };
  const full = await load(img.originalContentUrl!);
  expect([full.format, full.width]).toEqual(['jpeg', 1120]);
  const small = await load(img.previewImageUrl!);
  expect([small.format, small.width]).toEqual(['jpeg', 480]);
  // the cart is untouched: nothing was sold or held
  expect((await cartItems(page)).length).toBe(P.length);
});

test('touch layout: รูปบิล / ส่ง LINE under the customer buttons, one hold-bill button, no refresh button; 3 sizes', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openPos(page, 'touch_screen');
  await expect(page.getByTestId('pos-refresh')).toHaveCount(0);
  await ringUp(page);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(200);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    expect(await spacingIssues(page, '[data-testid="pos-bill-image-bar"]'), `${size.width}x${size.height}`).toEqual([]);
    for (const id of ['pos-bill-image-copy', 'pos-bill-image-line', 'pos-held-btn']) await expect(page.getByTestId(id), `${id} ${size.width}`).toBeInViewport();
  }
  await page.setViewportSize(SIZES[0]);
  await page.getByTestId('pos-bill-image-copy').click();
  await expect(toast(page, 'คัดลอกรูปบิลแล้ว')).toBeVisible();
});
