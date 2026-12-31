import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { FAKE_STAFF_HOST, signAccessJwt } from '../../backend/test/fake-cf-access';
import { ADMIN, CF_ACCESS_KEY_FILE, FRONTEND_URL, STAFF_GATEWAY_PORT } from './env';
import { api, apiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Google login (owner 2026-12-22, docs/google-login.md): "เปลี่ยนเป็น ล็อคอิน google แทนไปเลยสิ แล้วให้ผูก gmail เข้ากับ
 * user ของร้านไปเลย" + "แล้วล็อคอินนี้ใช้กับหน้าล็อคอินเข้าร้านด้วยเลยนะ". The visitor signed in at the shop's
 * Cloudflare Access gate with Google (the CF_Authorization cookie carries the verified e-mail); the shop login page
 * then offers "เข้าสู่ระบบด้วย Google" for the user linked to that Gmail. Runs on the staff gateway like spec 57.
 * E2E_SHOTS=<dir> also saves the screens.
 */
const BASE = `http://${FAKE_STAFF_HOST}:${STAFF_GATEWAY_PORT}`;
test.use({
  baseURL: BASE,
  launchOptions: { args: [`--host-resolver-rules=MAP ${FAKE_STAFF_HOST} 127.0.0.1`] },
  // plain http to the test gateway, so cf-visitor says http (an https visitor's page asks the browser to upgrade every
  // request, docs/https-remote.md; this http test server cannot answer that)
  extraHTTPHeaders: { 'cf-ray': '8f00dd-SIN', 'cf-connecting-ip': '203.0.113.61', 'cf-visitor': '{"scheme":"http"}' },
});
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-6);
const GMAIL = `somchai.${TAG}@gmail.com`;
const USERNAME = `gmail${TAG}`;
const SHOTS = process.env.E2E_SHOTS || '';
const key = () => fs.readFileSync(CF_ACCESS_KEY_FILE, 'utf8');
const accessCookie = (email: string) => ({ name: 'CF_Authorization', value: signAccessJwt(key(), { email }), domain: FAKE_STAFF_HOST, path: '/', httpOnly: true, sameSite: 'Lax' as const });

test.beforeAll(async () => {
  const A = await apiLogin(ADMIN);
  await api('POST', '/auth/register', A, { username: USERNAME, password: 'Gmail@test99', fullName: `สมชาย Gmail ${TAG}`, role: 'MANAGER', permissions: ['VIEW_REPORTS'] });
});

test('admin links a Gmail on the users page (local network, password login as before)', async ({ browser }) => {
  // the LAN app: no Google button, password login unchanged
  const ctx = await browser.newContext({ extraHTTPHeaders: {} });
  const page = await ctx.newPage();
  await page.goto(`${FRONTEND_URL}/login`);
  await expect(page.locator('#username')).toBeVisible();
  await expect(page.getByTestId('login-google')).toHaveCount(0);
  await page.locator('#username').fill(ADMIN.username);
  await page.locator('#password').fill(ADMIN.password);
  await page.locator('#password').press('Enter');
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(`${FRONTEND_URL}/users`);
  // the user's row: Enter opens the edit form (keyboard first)
  const row = page.locator('tr').filter({ hasText: `@${USERNAME}` });
  await row.focus();
  await page.keyboard.press('Enter');
  const field = page.locator('#user-google-email');
  await expect(field).toBeVisible();
  await field.fill('not-an-email');
  await page.getByRole('button', { name: 'บันทึกข้อมูล' }).click();
  await expect(page.getByText('อีเมล Google ไม่ถูกต้อง')).toBeVisible();
  await field.fill(`  ${GMAIL.toUpperCase()} `);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/google-users-form.png` });
  await page.getByRole('button', { name: 'บันทึกข้อมูล' }).click();
  await expect(page.getByTestId('user-google-email').filter({ hasText: GMAIL })).toBeVisible();
  await ctx.close();
});

test('outside the shop: signed in with Google at the gate, the login page signs in as the linked user in one press', async ({ page }) => {
  await page.context().addCookies([accessCookie(GMAIL)]);
  await page.goto('/login');
  const button = page.getByTestId('login-google-button');
  await expect(button).toBeVisible();
  await expect(button).toContainText('เข้าสู่ระบบด้วย Google');
  await expect(button).toContainText(`สมชาย Gmail ${TAG}`);
  await expect(button).toContainText(GMAIL);
  await expect(button).toBeFocused(); // Enter signs in
  await expect(page.locator('#username')).toBeVisible(); // the password form stays below
  for (const size of [...SIZES, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/google-login.png` });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/\/login/);
  const who = await page.evaluate(() => JSON.parse(localStorage.getItem('auth-storage') || '{}').state?.user?.username);
  expect(who).toBe(USERNAME);
});

test('outside the shop with a Gmail that is not linked: told why, password login still there', async ({ page }) => {
  await page.context().addCookies([accessCookie(`stranger.${TAG}@gmail.com`)]);
  await page.goto('/login');
  await expect(page.getByTestId('login-google-unlinked')).toContainText(`stranger.${TAG}@gmail.com`);
  await expect(page.getByTestId('login-google-button')).toHaveCount(0);
  await expect(page.locator('#username')).toBeVisible();
});
