import fs from 'node:fs';
import http from 'node:http';
import { expect, test } from '@playwright/test';
import { FAKE_STAFF_HOST, signAccessJwt } from '../../backend/test/fake-cf-access';
import { ADMIN, CF_ACCESS_KEY_FILE, FRONTEND_PORT, SHOP_GATEWAY_PORT, STAFF_GATEWAY_PORT } from './env';
import { uiLogin } from './helpers';

/**
 * Staff remote access through Cloudflare Access (owner 2026-12-04, docs/staff-remote-access.md).
 * The browser opens the staff host (mapped to 127.0.0.1) on the backend's staff gateway port, like cloudflared
 * would; the Access JWT is the CF_Authorization cookie Cloudflare sets after the e-mail one-time PIN. The global
 * setup runs a fake Access key server and leaves its signing key in CF_ACCESS_KEY_FILE.
 */
const BASE = `http://${FAKE_STAFF_HOST}:${STAFF_GATEWAY_PORT}`;
test.use({
  baseURL: BASE,
  launchOptions: { args: [`--host-resolver-rules=MAP ${FAKE_STAFF_HOST} 127.0.0.1`] },
  // what Cloudflare adds to every proxied request: without the staff-host rule these alone mean "shop only"
  // (this browser talks plain http to the gateway, so cf-visitor says http: an https visitor's page would ask the
  // browser to upgrade every request, which this http test server cannot answer; the https headers are checked
  // with raw requests in the last test)
  extraHTTPHeaders: { 'cf-ray': '8f00cc-SIN', 'cf-connecting-ip': '203.0.113.60', 'cf-visitor': '{"scheme":"http"}' },
});

const key = () => fs.readFileSync(CF_ACCESS_KEY_FILE, 'utf8');
const accessCookie = (value: string) => ({ name: 'CF_Authorization', value, domain: FAKE_STAFF_HOST, path: '/', httpOnly: true, sameSite: 'Lax' as const });

/** Raw request with any Host header (Node fetch cannot set Host). */
function raw(port: number, path: string, headers: Record<string, string>) {
  return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

test.describe('staff remote access (Cloudflare Access)', () => {
  test('without an Access login the staff host shows the 403 page, never the app', async ({ page }) => {
    const res = await page.goto('/login');
    expect(res?.status()).toBe(403);
    await expect(page.getByRole('heading', { name: 'เข้าระบบร้านจากนอกร้านต้องยืนยันอีเมลก่อน' })).toBeVisible();
    await expect(page.locator('#username')).toHaveCount(0);
    expect((await raw(STAFF_GATEWAY_PORT, '/api/products', { host: FAKE_STAFF_HOST })).status).toBe(403);
    expect((await raw(STAFF_GATEWAY_PORT, '/app-icon/180', { host: FAKE_STAFF_HOST })).status).toBe(403);
    expect((await raw(STAFF_GATEWAY_PORT, '/login', { host: 'other.example.com' })).status).toBe(404);

    // an expired login: same page, with the reason
    await page.context().addCookies([accessCookie(signAccessJwt(key(), { exp: Math.floor(Date.now() / 1000) - 3600 }))]);
    expect((await page.goto('/pos'))?.status()).toBe(403);
    await expect(page.getByText('การยืนยันอีเมลหมดอายุแล้ว')).toBeVisible();
  });

  test('with a valid Access login: the login page, a back-office page, the API and the realtime stream work', async ({ page }) => {
    await page.context().addCookies([accessCookie(signAccessJwt(key(), { email: 'owner@example.com' }))]);
    const res = await page.goto('/login');
    expect(res?.status()).toBe(200);
    await expect(page.locator('#username')).toBeVisible();
    await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto('/products');
    await expect(page.locator('table.tbl tbody tr').first()).toBeVisible();

    // the realtime event stream (SSE) streams through the gateway + Next rewrite
    const sse = await page.evaluate(async () => {
      const raw = localStorage.getItem('auth-storage');
      const token = raw ? JSON.parse(raw).state?.token : '';
      const ctl = new AbortController();
      const r = await fetch(`/api/events/stream?token=${encodeURIComponent(token)}`, { signal: ctl.signal });
      const type = r.headers.get('content-type') || '';
      const reader = r.body?.getReader();
      const first = await Promise.race([reader?.read().then(() => 'data'), new Promise((ok) => setTimeout(() => ok('timeout'), 8000))]);
      ctl.abort();
      return { status: r.status, type, first };
    });
    expect(sse).toEqual({ status: 200, type: expect.stringContaining('text/event-stream'), first: 'data' });

    // the home-screen icon and the manifest (a phone adds the shortcut from the staff host): served with the login
    const fromPage = await page.evaluate(async () => {
      const icon = await fetch('/app-icon/180');
      const manifest = await fetch('/manifest.webmanifest');
      return [icon.status, icon.headers.get('content-type'), manifest.status];
    });
    expect(fromPage).toEqual([200, 'image/png', 200]);
  });

  test('every layer checks on its own: Next refuses the staff host without a JWT; the shop gateway never serves it', async () => {
    const cf = { host: FAKE_STAFF_HOST, 'cf-ray': '8f-SIN', 'cf-connecting-ip': '203.0.113.50' };
    // Next directly (as if cloudflared pointed the staff host at port 3000 by mistake)
    const noJwt = await raw(FRONTEND_PORT, '/login', cf);
    expect(noJwt.status).toBe(403);
    expect(noJwt.body).toContain('ยืนยันอีเมล');
    expect((await raw(FRONTEND_PORT, '/login', { ...cf, 'cf-access-jwt-assertion': signAccessJwt(key(), { aud: ['0'.repeat(64)] }) })).status).toBe(403);
    expect((await raw(FRONTEND_PORT, '/login', { ...cf, 'cf-access-jwt-assertion': signAccessJwt(key()) })).status).toBe(200);
    // the shop gateway: staff paths stay 404 even for the staff host with a valid JWT
    for (const p of ['/login', '/pos', '/api/products']) {
      expect((await raw(SHOP_GATEWAY_PORT, p, { ...cf, 'cf-access-jwt-assertion': signAccessJwt(key()) })).status).toBe(404);
    }
    // https only from outside (owner 2026-12-31 "แก้โค้ดให้เป็น https ทั้งหมด", docs/https-remote.md): the staff host's
    // pages and API ask the browser to fetch every http:// address over https and to remember https for the host
    const jwt = { ...cf, 'cf-visitor': '{"scheme":"https"}', 'cf-access-jwt-assertion': signAccessJwt(key()) };
    for (const p of ['/login', '/pos', '/products']) {
      const r = await raw(FRONTEND_PORT, p, jwt);
      expect(r.headers['content-security-policy'], p).toBe('upgrade-insecure-requests');
      expect(r.headers['strict-transport-security'], p).toBe('max-age=31536000');
    }
    // through the staff gateway too (what cloudflared really talks to)
    expect((await raw(STAFF_GATEWAY_PORT, '/login', jwt)).headers['content-security-policy']).toBe('upgrade-insecure-requests');
    // the shop page (Cloudflare) gets the same; the shop's own machines (LAN, plain http) get neither
    const shop = await raw(FRONTEND_PORT, '/shop', { host: '127.0.0.1', 'cf-ray': '8f-SIN', 'cf-visitor': '{"scheme":"https"}' });
    expect(shop.headers['content-security-policy']).toBe('upgrade-insecure-requests');
    // opened with plain http through Cloudflare (the browser is not on https): nothing to upgrade to, no headers
    expect((await raw(FRONTEND_PORT, '/login', { ...jwt, 'cf-visitor': '{"scheme":"http"}' })).headers['content-security-policy']).toBeUndefined();
    for (const p of ['/login', '/pos', '/products']) {
      const lan = await raw(FRONTEND_PORT, p, { host: '192.168.1.10:3000' });
      expect(lan.headers['content-security-policy'], p).toBeUndefined();
      expect(lan.headers['strict-transport-security'], p).toBeUndefined();
    }
    // a spoofed host through Cloudflare keeps the shop-only rule at Next
    expect((await raw(FRONTEND_PORT, '/login', { ...cf, host: 'evil.example.com', 'cf-access-jwt-assertion': signAccessJwt(key()) })).status).toBe(404);
  });
});
