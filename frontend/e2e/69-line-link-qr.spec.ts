import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN, BACKEND_DIR, CASHIER, LINE_MOCK_PORT } from './env';
import { api, apiLogin, cartItems, scan, uiLogin, openCartTools } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-10 (docs/line-link-qr.md): "เรามีวิธีผูกไลน์ให้ลูกค้าโดยที่ลูกค้าไม่ต้องสั่งของผ่านไลน์ได้ไหม ตอนนี้รูปสินค้ายัง
 * ทำไม่เสร็จเลย" -> a QR at the counter: staff open it for the member, the customer scans it with LINE and confirms;
 * linked at once, also while the online shop takes no orders. "ส่ง LINE" to a member without LINE opens it and
 * sends the bill once linked. The customer form has the same button.
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString(36).slice(-5);
const ITEM = { name: `สินค้าผูกไลน์ ${TAG}`, barcode: `88594${String(Date.now()).slice(-7)}`, price: 40 };
const M = { name: `สมาชิกคิวอาร์ ${TAG}`, phone: `08${String(Date.now()).slice(-8)}` };
const M2 = { name: `สมาชิกร้านปิด ${TAG}`, phone: `09${String(Date.now()).slice(-8)}` };
const LINE_USER = 'U' + '6b'.repeat(16);
const pushes: { to: string; messages: { type: string; text?: string }[] }[] = [];
let lineMock: http.Server;
let A = '';
let memberId = '';
let before: { enabled: boolean; publicBaseUrl: string | null; hasMessagingToken: boolean } = { enabled: false, publicBaseUrl: null, hasMessagingToken: false };

const db = () => {
  const req = createRequire(path.join(BACKEND_DIR, 'package.json'));
  const { PrismaClient } = req('@prisma/client');
  return new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
};

test.beforeAll(async () => {
  A = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  const p = await api<{ id: string }>('POST', '/products', A, { name: ITEM.name, barcodes: [ITEM.barcode], unit: 'ชิ้น', basePrice: ITEM.price, priceLevel1: ITEM.price, costPrice: 1 });
  await api('POST', '/inventory/adjust', A, { productId: p.id, type: 'ADD', amount: 50, reason: 'e2e ผูกไลน์' });
  memberId = (await api<{ id: string }>('POST', '/customers', A, M)).id;
  await api('POST', '/customers', A, M2);
  before = await api('GET', '/online-shop/config', A);
  await api('PUT', '/online-shop/config', A, { messagingToken: 'tok-' + 'f'.repeat(40), publicBaseUrl: 'https://shop.example.com' });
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
  await api('PUT', '/online-shop/config', A, { enabled: before.enabled, publicBaseUrl: before.publicBaseUrl || '', ...(before.hasMessagingToken ? {} : { messagingToken: '' }) }).catch(() => undefined);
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

const qrDialog = (page: Page) => page.getByTestId('line-link-qr-dialog');

/** the edges of the window: inside, with 16 px to spare, no sideways scroll */
async function fits(page: Page, label: string) {
  for (const s of SIZES) {
    await page.setViewportSize(s);
    await page.waitForTimeout(250);
    const box = (await qrDialog(page).boundingBox())!;
    expect(box.x, `${label} ${s.width}`).toBeGreaterThanOrEqual(16);
    expect(box.y, `${label} ${s.width}`).toBeGreaterThanOrEqual(16);
    expect(box.x + box.width, `${label} ${s.width}`).toBeLessThanOrEqual(s.width - 16);
    expect(box.y + box.height, `${label} ${s.width}`).toBeLessThanOrEqual(s.height - 16);
    for (const b of await qrDialog(page).getByRole('button').all()) {
      const bb = await b.boundingBox();
      if (bb) expect(bb.y + bb.height, `${label} ${s.width} button`).toBeLessThanOrEqual(s.height - 16);
    }
    await expect(qrDialog(page).getByTestId('line-link-qr')).toBeVisible();
    expect({ s, overflow: await horizontalOverflow(page) }).toEqual({ s, overflow: [] });
  }
  await page.setViewportSize(SIZES[1]);
}

test('POS ส่ง LINE to a member without LINE: QR window, the customer links, Enter sends the bill', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('pos_screen_mode', 'list_view'));
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await scan(page, ITEM.barcode);
  await expect.poll(async () => (await cartItems(page)).length).toBe(1);
  await page.keyboard.press('Control+m');
  const picker = page.getByTestId('pos-member-picker');
  await picker.getByPlaceholder(/ค้นหาชื่อ/).pressSequentially(M.phone, { delay: 60 });
  await expect(picker.getByText(M.name)).toBeVisible();
  await picker.getByPlaceholder(/ค้นหาชื่อ/).press('Enter');
  await expect(picker).toBeHidden();

  pushes.length = 0;
  await openCartTools(page);
  await page.getByTestId('pos-bill-image-line').click();
  await expect(qrDialog(page)).toBeVisible();
  await expect(qrDialog(page)).toContainText(`ผูก LINE ให้ ${M.name}`);
  const qr = qrDialog(page).getByTestId('line-link-qr');
  await expect(qr).toHaveAttribute('data-url', /\/shop\/join\?t=[\w%.-]+$/);
  await expect(qrDialog(page).getByTestId('line-link-qr-countdown')).toHaveText(/^1[45]:\d\d$/);
  await expect(qrDialog(page)).toContainText('ยังไม่ได้ตั้งค่า LINE Login'); // test server: no LINE login
  await expect(page.getByTestId('bill-share-dialog')).toBeHidden();
  await fits(page, 'pos qr');
  await expect(qrDialog(page).getByTestId('line-link-qr-shop')).toBeVisible(); // "ส่งไปไลน์ร้านแทน"
  // Esc closes, nothing sent
  await page.keyboard.press('Escape');
  await expect(qrDialog(page)).toBeHidden();
  expect(pushes).toHaveLength(0);

  // again; this time the customer scans (a real LINE account, linked the way the join page links it)
  await openCartTools(page);
  await page.getByTestId('pos-bill-image-line').click();
  await expect(qr).toHaveAttribute('data-url', /\/shop\/join\?t=/);
  const prisma = db();
  try {
    await prisma.shopVisitor.upsert({
      where: { lineUserId: LINE_USER },
      create: { lineUserId: LINE_USER, displayName: 'คุณลูกค้าไลน์', customerId: memberId, linkedAt: new Date() },
      update: { customerId: memberId, linkedAt: new Date() },
    });
  } finally {
    await prisma.$disconnect();
  }
  await expect(qrDialog(page).getByTestId('line-link-qr-done')).toContainText('คุณลูกค้าไลน์');
  const cont = qrDialog(page).getByTestId('line-link-qr-continue');
  await expect(cont).toHaveText('ส่งบิลต่อ');
  await expect(cont).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(qrDialog(page)).toBeHidden();
  // on to the payment choice, then the bill goes to the new LINE account
  const share = page.getByTestId('bill-share-dialog');
  await expect(share).toBeVisible();
  await expect(share.getByTestId('bill-share-confirm')).toBeFocused();
  await page.keyboard.press('1');
  await page.keyboard.press('Enter');
  await expect.poll(() => pushes.length, { timeout: 20_000 }).toBe(1);
  expect(pushes[0].to).toBe(LINE_USER);
  expect(pushes[0].messages[0].text).toContain('เก็บเงินปลายทาง');
});

test('the customer scans: the join page links the member while the online shop takes no orders; customer form button', async ({ page, browser }) => {
  await api('PUT', '/online-shop/config', A, { enabled: false });
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto('/customers');
  await page.getByPlaceholder(/ค้นหา/).first().fill(M2.phone);
  await page.getByRole('button', { name: `แก้ไข ${M2.name}` }).click();
  await page.getByRole('button', { name: '3. เครดิต & ระดับราคา' }).click();
  const form = page.getByRole('dialog').filter({ hasText: 'บัญชี LINE ที่ผูกไว้' });
  await expect(form).toContainText('บัญชี LINE ที่ผูกไว้: ยังไม่มี');
  await form.getByTestId('customer-line-qr').click();
  await expect(qrDialog(page)).toBeVisible();
  await expect(qrDialog(page)).toContainText(`ผูก LINE ให้ ${M2.name}`);
  await fits(page, 'customer qr');
  const url = await qrDialog(page).getByTestId('line-link-qr').getAttribute('data-url');
  expect(url).toMatch(/\/shop\/join\?t=/);

  // the customer's phone (here: the shop's test profile; LINE login is not set on the test server)
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const shop = await phone.newPage();
  try {
    await shop.goto('/shop');
    await expect(shop.getByText('ร้านยังไม่เปิดรับออเดอร์ออนไลน์')).toBeVisible();
    await shop.goto(new URL(url!).pathname + new URL(url!).search);
    await expect(shop.getByTestId('shop-join-member')).toHaveText(M2.name);
    await expect(shop.getByTestId('shop-search-link')).toHaveCount(0); // nothing of the closed shop
    await shop.getByTestId('shop-join-confirm').click();
    await expect(shop.getByTestId('shop-join-done')).toContainText(M2.name);
    await expect(shop.getByTestId('shop-join-done')).toContainText('ปิดหน้านี้ได้เลย');
    // (one QR = one account: backend e2e; every test-profile phone here is the same account)
  } finally {
    await phone.close();
  }

  // the counter window sees it within 2 s; เสร็จ (Enter) closes and the form lists the account
  await expect(qrDialog(page).getByTestId('line-link-qr-done')).toBeVisible({ timeout: 10_000 });
  await expect(qrDialog(page).getByTestId('line-link-qr-continue')).toHaveText('เสร็จ');
  await page.keyboard.press('Enter');
  await expect(qrDialog(page)).toBeHidden();
  await expect(form).toBeVisible();
  await expect(form).not.toContainText('ยังไม่มี');
  await expect(form.getByRole('button', { name: 'ยกเลิกการผูก' })).toHaveCount(1);
});
