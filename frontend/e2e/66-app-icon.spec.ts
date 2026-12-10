import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { ADMIN, BACKEND_URL, FRONTEND_URL } from './env';
import { api, apiLogin, uiLogin } from './helpers';

/**
 * Owner 2026-12-09 (docs/app-icon.md): "เอาโลโก้ที่ให้ไปใส่ที่ไอคอนของเว็บด้วย เวลาทำทางลัดบนมือถือจะได้เป็นรูปโลโก้".
 * The shop logo (ตั้งค่า > ข้อมูลร้าน) becomes the tab icon, the iPhone home-screen icon and the manifest icons;
 * without a logo the built-in icon. The online shop keeps its own icon (its tunnel allow list).
 */
test.describe.configure({ mode: 'serial' });

let admin = '';
let before: string | null = null;

const icon = async (size: number) => {
  const r = await fetch(`${FRONTEND_URL}/app-icon/${size}`);
  return { status: r.status, type: r.headers.get('content-type'), source: r.headers.get('x-icon-source'), body: Buffer.from(await r.arrayBuffer()) };
};
const middle = async (png: Buffer) => {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const i = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
  return Array.from(data.subarray(i, i + 3));
};

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  before = (await api<{ logoUrl?: string | null }>('GET', '/settings')).logoUrl ?? null;
  await api('PATCH', '/settings', admin, { logoUrl: null });
});

test.afterAll(async () => {
  await api('PATCH', '/settings', admin, { logoUrl: before });
});

test('no logo: the built-in icon at every size; other sizes are refused', async () => {
  for (const size of [32, 180, 192, 512]) {
    const r = await icon(size);
    expect([r.status, r.type, r.source]).toEqual([200, 'image/png', 'default']);
    const meta = await sharp(r.body).metadata();
    expect([meta.width, meta.height]).toEqual([size, size]);
  }
  expect((await icon(64)).status).toBe(404);
  expect((await fetch(`${FRONTEND_URL}/app-icon/..%2F.env`)).status).toBe(404);
});

test('the uploaded shop logo becomes the icon: tab, iPhone home screen and manifest point at it', async ({ page }) => {
  // a red 300x120 logo, uploaded the way ตั้งค่า > ข้อมูลร้าน does it
  const logo = await sharp({ create: { width: 300, height: 120, channels: 3, background: { r: 220, g: 20, b: 20 } } }).png().toBuffer();
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(logo)], { type: 'image/png' }), 'shop-logo.png');
  const up = await fetch(`${BACKEND_URL}/api/settings/upload-logo`, { method: 'POST', headers: { authorization: `Bearer ${admin}` }, body: form });
  expect(up.status).toBeLessThan(300);

  for (const size of [32, 180, 192, 512]) {
    const r = await icon(size);
    expect([r.status, r.type, r.source]).toEqual([200, 'image/png', 'logo']);
    const meta = await sharp(r.body).metadata();
    expect([meta.width, meta.height]).toEqual([size, size]);
  }
  expect(await middle((await icon(512)).body)).toEqual([220, 20, 20]);

  // the page head (login page: a phone adds the shortcut before logging in too)
  await page.goto(`${FRONTEND_URL}/login`);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', /\/app-icon\/180/);
  await expect(page.locator('link[rel="icon"][href*="/app-icon/32"]')).toHaveCount(1);
  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest = await (await fetch(new URL(manifestHref || '/manifest.webmanifest', FRONTEND_URL))).json();
  expect((manifest.icons as { src: string }[]).map((i) => i.src)).toEqual(['/app-icon/192', '/app-icon/512', '/app-icon/192', '/app-icon/512']);

  // the online shop keeps its built-in icon (the shop tunnel serves /icon.svg, not /app-icon)
  await page.goto(`${FRONTEND_URL}/shop`);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/icon.svg');
  await expect(page.locator('link[rel="icon"][href*="/app-icon"]')).toHaveCount(0);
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
