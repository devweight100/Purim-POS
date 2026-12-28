import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CASHIER, FRONTEND_URL } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * POS alert for customers' LINE OA chats (owner 2026-12-28: the LINE OA app on the phone rings too softly ->
 * "ให้ POS เตือนแชตลูกค้า"; docs/pos-line-chat-alert.md). A signed Messaging API webhook call with a customer's 1:1
 * message makes the sales screen show a bar (and ring) until somebody presses "ตอบแล้ว".
 */
test.describe.configure({ mode: 'serial' });

const SECRET = 'f'.repeat(32);
const TAG = String(Date.now()).slice(-6);
const USER = `U${TAG.padStart(32, 'a')}`;
const USER2 = `U${TAG.padStart(32, 'b')}`;
let A = '';

const webhook = async (userId: string, id: string, text: string) => {
  const raw = JSON.stringify({
    destination: 'Uxx',
    events: [{ type: 'message', mode: 'active', timestamp: Date.now(), replyToken: `rt${id}`, webhookEventId: `ev${id}`, source: { type: 'user', userId }, message: { id, type: 'text', text } }],
  });
  const r = await fetch(`${FRONTEND_URL}/api/public/line/webhook`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': createHmac('sha256', SECRET).update(raw).digest('base64') }, body: raw,
  });
  expect(r.status).toBe(200);
};

test.beforeAll(async () => {
  A = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PUT', '/online-shop/config', A, { channelSecret: SECRET });
  await api('POST', '/online-shop/line-chats/seen', A, {});
});

test.afterAll(async () => {
  await api('POST', '/online-shop/line-chats/seen', A, {}).catch(() => undefined);
  await api('PUT', '/online-shop/config', A, { channelSecret: '' }).catch(() => undefined);
});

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

test('a customer writes to the LINE OA: the POS shows who and what at once; "ตอบแล้ว" (Alt+L) clears it', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  const bar = page.getByTestId('pos-line-chat-alert');
  await expect(bar).toHaveCount(0);

  // a message arrives while the POS is open (realtime): the bar appears without a reload
  await webhook(USER, `${TAG}1`, 'มีถ่าน AA ไหมคะ');
  await expect(bar).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('pos-line-chat-count')).toHaveText('ลูกค้าทักแชต LINE รอตอบ 1 คน');
  await expect(page.getByTestId('pos-line-chat-first')).toHaveText('ลูกค้า LINE: มีถ่าน AA ไหมคะ · เมื่อสักครู่');
  await expect(page.getByTestId('pos-line-chat-open')).toHaveAttribute('href', 'https://chat.line.biz/');

  // a second customer: the newest first, "และอีก 1 คน"
  await webhook(USER2, `${TAG}2`, 'ร้านเปิดกี่โมงครับ');
  await expect(page.getByTestId('pos-line-chat-count')).toHaveText('ลูกค้าทักแชต LINE รอตอบ 2 คน');
  await expect(page.getByTestId('pos-line-chat-first')).toContainText('ร้านเปิดกี่โมงครับ · เมื่อสักครู่ · และอีก 1 คน');

  // no sideways scroll on the sales screen with the bar, at the three sizes
  for (const s of SIZES) {
    await page.setViewportSize(s);
    await expect(bar).toBeVisible();
    expect(await horizontalOverflow(page)).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // Alt+L = ตอบแล้ว: gone here and on the server (every POS)
  await page.keyboard.press('Alt+l');
  await expect(bar).toHaveCount(0);
  await expect.poll(async () => (await api<{ count: number }>('GET', '/online-shop/line-chats/waiting', A)).count).toBe(0);

  // the next message brings it back; the button works too
  await webhook(USER, `${TAG}3`, 'ขอบคุณค่ะ');
  await expect(page.getByTestId('pos-line-chat-first')).toHaveText('ลูกค้า LINE: ขอบคุณค่ะ · เมื่อสักครู่', { timeout: 15_000 });
  await page.getByTestId('pos-line-chat-answered').click();
  await expect(bar).toHaveCount(0);
});
