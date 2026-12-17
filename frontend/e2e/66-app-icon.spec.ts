import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { ADMIN, BACKEND_URL, FRONTEND_URL } from './env';
import { api, apiLogin, uiLogin } from './helpers';

/**
 * Owner 2026-12-11 (docs/app-icon.md): "เปลี่ยนไอคอนโปรแกรมเป็นรูปที่ส่งให้" — everywhere, the web icon included.
 * The tab icon, the iPhone home-screen icon and the manifest icons are the shop's rainbow "P", whatever logo is set
 * in ตั้งค่า > ข้อมูลร้าน (that one stays on slips / documents). The online shop's /icon.svg is the same P.
 */
test.describe.configure({ mode: 'serial' });

let admin = '';
let before: string | null = null;

const icon = async (size: number) => {
  const r = await fetch(`${FRONTEND_URL}/app-icon/${size}`);
  return { status: r.status, type: r.headers.get('content-type'), source: r.headers.get('x-icon-source'), body: Buffer.from(await r.arrayBuffer()) };
};
const middleIsColoured = async (png: Buffer) => {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => Array.from(data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3));
  return { corner: at(2, 2), lower: at(Math.floor(info.width / 2), Math.floor(info.height * 0.78)) };
};

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  before = (await api<{ logoUrl?: string | null }>('GET', '/settings')).logoUrl ?? null;
});

test.afterAll(async () => {
  await api('PATCH', '/settings', admin, { logoUrl: before });
});

test('the rainbow P at every size, also with a shop logo set; other sizes are refused', async ({ page }) => {
  // a red logo in ตั้งค่า > ข้อมูลร้าน does not change the program icon any more
  const logo = await sharp({ create: { width: 300, height: 120, channels: 3, background: { r: 220, g: 20, b: 20 } } }).png().toBuffer();
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(logo)], { type: 'image/png' }), 'shop-logo.png');
  const up = await fetch(`${BACKEND_URL}/api/settings/upload-logo`, { method: 'POST', headers: { authorization: `Bearer ${admin}` }, body: form });
  expect(up.status).toBeLessThan(300);

  for (const size of [32, 180, 192, 512]) {
    const r = await icon(size);
    expect([r.status, r.type, r.source]).toEqual([200, 'image/png', 'brand']);
    const meta = await sharp(r.body).metadata();
    expect([meta.width, meta.height]).toEqual([size, size]);
  }
  const px = await middleIsColoured((await icon(512)).body);
  expect(px.corner).toEqual([255, 255, 255]);
  expect(px.lower).not.toEqual([220, 20, 20]);
  expect((await icon(64)).status).toBe(404);
  expect((await fetch(`${FRONTEND_URL}/app-icon/..%2F.env`)).status).toBe(404);

  // the page head (login page: a phone adds the shortcut before logging in too)
  await page.goto(`${FRONTEND_URL}/login`);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', /\/app-icon\/180/);
  await expect(page.locator('link[rel="icon"][href*="/app-icon/32"]')).toHaveCount(1);
  // exactly one manifest link, fetched WITH cookies: on the staff host (Cloudflare Access) a manifest fetched without
  // them goes to the Access login, and the phone gets no icon and no standalone app
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('crossorigin', 'use-credentials');
  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifestRes = await fetch(new URL(manifestHref || '/manifest.webmanifest', FRONTEND_URL));
  expect(manifestRes.headers.get('content-type')).toContain('application/manifest+json');
  const manifest = await manifestRes.json();
  expect(manifest).toMatchObject({ display: 'standalone', start_url: '/pos', short_name: 'ปุริม POS' });
  expect((manifest.icons as { src: string }[]).map((i) => i.src)).toEqual(['/app-icon/192', '/app-icon/512', '/app-icon/192', '/app-icon/512']);

  // the online shop: /icon.svg (its tunnel serves it, not /app-icon), which is the same P now
  await page.goto(`${FRONTEND_URL}/shop`);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/icon.svg');
  await expect(page.locator('link[rel="icon"][href*="/app-icon"]')).toHaveCount(0);
  expect(await (await fetch(`${FRONTEND_URL}/icon.svg`)).text()).toContain('data:image/png;base64,');
});

test('the POS shows the owner\'s rainbow "P" logo top left (back to the menu) and in the empty bill (owner 2026-12-10)', async ({ page }) => {
  // the owner's phone shows the list layout ("หน้าจอแบบรายการ"); the touch layout has no logo spot
  await page.addInitScript(() => localStorage.setItem('pos_screen_mode', 'list_view'));
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);
  await page.getByRole('button', { name: 'ข้ามการเปิดกะ' }).click();
  const logos = page.getByTestId('pos-shop-logo');
  await expect(logos).toHaveCount(2);
  expect(await logos.evaluateAll((els) => els.map((e) => (e as HTMLImageElement).getAttribute('src')))).toEqual(['/brand/purim-logo.png', '/brand/purim-logo.png']);
  // both loaded, sharp enough for the 160 px empty-bill logo on a 2x screen
  await expect.poll(() => logos.evaluateAll((els) => els.every((e) => (e as HTMLImageElement).complete && (e as HTMLImageElement).naturalWidth >= 320))).toBe(true);
  await expect(page.getByText('POSPOS')).toHaveCount(0);
});
