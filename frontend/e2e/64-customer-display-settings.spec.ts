import { expect, test, type Page } from '@playwright/test';
import { deflateSync } from 'node:zlib';
import { ADMIN, CASHIER, FRONTEND_URL } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Back-office "จอลูกค้า" tab (docs/android-pos.md): ADMIN / MANAGER upload, order, switch on/off and delete the
 * ads of the customer display; idle delay and "ads during a sale" are store settings. CASHIER never sees the tab.
 * Run with CUSTOMER_DISPLAY_MEDIA_DIR set to a temp folder so uploads stay out of the install dir.
 */
test.describe.configure({ mode: 'serial' });

/** Screenshots are saved only when DISPLAY_SHOTS_DIR is set (never committed). */
const SHOTS = process.env.DISPLAY_SHOTS_DIR;
test.use({ deviceScaleFactor: SHOTS ? 2 : 1 });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
/** A valid 8x8 single-colour PNG (different colours = different files, the server de-duplicates by content). */
function png(r: number, g: number, b: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(8, 0);
  ihdr.writeUInt32BE(8, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: 8 }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: 8 }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const TAG = String(Date.now()).slice(-5);
const NAME_A = `โฆษณา-แรก-${TAG}.png`;
const NAME_B = `โฆษณา-สอง-${TAG}.png`;
const rows = (page: Page) => page.getByTestId('cd-row');
const names = (page: Page) => rows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-name')));

async function openTab(page: Page) {
  await page.goto('/settings?tab=customerDisplay');
  await expect(page.getByTestId('cd-settings')).toBeVisible();
}

test('cashier does not see the tab', async ({ page }) => {
  await apiLogin(CASHIER);
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await page.goto('/settings');
  await expect(page.getByRole('tab', { name: 'จอลูกค้า' })).toHaveCount(0);
});

test.describe('admin', () => {
  test.beforeAll(async () => {
    // a clean list whatever ran before
    const token = await apiLogin(ADMIN);
    const list = await api<{ items: { id: string }[] }>('GET', '/customer-display/media', token);
    for (const m of list.items) await api('DELETE', `/customer-display/media/${m.id}`, token);
  });

  test('upload, order, switch off, settings and delete persist', async ({ page }) => {
    await uiLogin(page, ADMIN.username, ADMIN.password);
    await page.goto('/settings');
    await page.getByRole('tab', { name: 'จอลูกค้า' }).click();
    await expect(page.getByTestId('cd-settings')).toBeVisible();
    await expect(rows(page)).toHaveCount(0);

    // a file that is not an ad is refused with the server's Thai message
    await page.getByTestId('cd-upload-input').setInputFiles({ name: 'x.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
    await expect(page.locator('[data-sonner-toast][data-type="error"]').first()).toBeVisible();
    await expect(rows(page)).toHaveCount(0);

    await page.getByTestId('cd-upload-input').setInputFiles({ name: NAME_A, mimeType: 'image/png', buffer: png(200, 30, 30) });
    await expect(rows(page)).toHaveCount(1);
    await page.getByTestId('cd-upload-input').setInputFiles({ name: NAME_B, mimeType: 'image/png', buffer: png(30, 30, 200) });
    await expect(rows(page)).toHaveCount(2);
    expect(await names(page)).toEqual([NAME_A, NAME_B]);
    await expect(rows(page).first().locator('img')).toBeVisible();

    // Alt+↓ on the first row moves it down; the order survives a reload
    await rows(page).first().focus();
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => names(page)).toEqual([NAME_B, NAME_A]);
    await expect(rows(page).nth(1)).toBeFocused();
    await page.reload();
    await expect(rows(page)).toHaveCount(2);
    expect(await names(page)).toEqual([NAME_B, NAME_A]);

    // the move-up button puts it back
    await rows(page).nth(1).getByRole('button', { name: 'เลื่อนขึ้น' }).click();
    await expect.poll(() => names(page)).toEqual([NAME_A, NAME_B]);

    // show time of an image
    const dur = rows(page).first().getByLabel('เวลาแสดง (วินาที)');
    await dur.fill('12');
    await dur.press('Enter');
    await expect.poll(async () => (await api<{ items: { originalName: string; durationSec: number }[] }>('GET', '/customer-display/media', await apiLogin(ADMIN))).items.find((m) => m.originalName === NAME_A)?.durationSec).toBe(12);

    // switch the first ad off
    const on = rows(page).first().getByRole('checkbox', { name: 'เปิดใช้' });
    await expect(on).toBeChecked();
    await on.uncheck();
    await page.reload();
    await expect(rows(page).first().getByRole('checkbox', { name: 'เปิดใช้' })).not.toBeChecked();
    await expect(rows(page).nth(1).getByRole('checkbox', { name: 'เปิดใช้' })).toBeChecked();

    // idle delay + ads during a sale
    const idle = page.getByLabel('เริ่มแสดงโฆษณาเมื่อไม่มีการใช้งาน (วินาที)');
    await expect(idle).toHaveValue('30');
    await idle.fill('45');
    await idle.press('Enter');
    const duringSale = page.getByRole('checkbox', { name: 'แสดงโฆษณาระหว่างคิดเงิน' });
    await expect(duringSale).toBeChecked();
    await duringSale.uncheck();
    await expect.poll(async () => {
      const s = await api<{ customerDisplayIdleSec: number; customerDisplayAdsDuringSale: boolean }>('GET', '/settings', await apiLogin(ADMIN));
      return `${s.customerDisplayIdleSec}/${s.customerDisplayAdsDuringSale}`;
    }).toBe('45/false');
    await page.reload();
    await expect(page.getByLabel('เริ่มแสดงโฆษณาเมื่อไม่มีการใช้งาน (วินาที)')).toHaveValue('45');
    await expect(page.getByRole('checkbox', { name: 'แสดงโฆษณาระหว่างคิดเงิน' })).not.toBeChecked();

    // delete: Esc keeps it, Enter on the confirm button removes it
    await rows(page).first().getByRole('button', { name: 'ลบ' }).click();
    const dlg = page.getByTestId('confirm-dialog');
    await expect(dlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dlg).toBeHidden();
    await expect(rows(page)).toHaveCount(2);
    await rows(page).first().getByRole('button', { name: 'ลบ' }).click();
    await expect(dlg).toBeVisible();
    await dlg.getByRole('button', { name: 'ลบโฆษณา' }).focus();
    await page.keyboard.press('Enter');
    await expect(rows(page)).toHaveCount(1);
    expect(await names(page)).toEqual([NAME_B]);
  });

  test('a 15 MB MP4 through the Next proxy arrives whole (proxyClientMaxBodySize)', async () => {
    const token = await apiLogin(ADMIN);
    // ISO-BMFF header with an allowed major brand, then padding: enough for the server's sniff, large enough to pass 10 MB
    const size = 15 * 1024 * 1024;
    const buf = Buffer.alloc(size, 0x5a);
    Buffer.from([0, 0, 0, 0x18]).copy(buf, 0);
    buf.write('ftypmp42', 4, 'latin1');
    buf.writeUInt32BE(0, 12);
    buf.write('mp42isom', 16, 'latin1');
    const body = new FormData();
    body.append('file', new Blob([new Uint8Array(buf)], { type: 'video/mp4' }), `ใหญ่-${TAG}.mp4`);
    const res = await fetch(`${FRONTEND_URL}/api/customer-display/media`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body });
    expect(res.status, await res.clone().text()).toBe(201);
    const created = (await res.json()) as { id: string; kind: string; sizeBytes: number };
    expect(created.kind).toBe('VIDEO');
    expect(created.sizeBytes).toBe(size);
    await api('DELETE', `/customer-display/media/${created.id}`, token);
  });

  test('layout at the owner window sizes', async ({ page }) => {
    const token = await apiLogin(ADMIN);
    // restore the defaults the first test changed; give the table a few rows to measure
    await api('PATCH', '/settings', token, { customerDisplayIdleSec: 30, customerDisplayAdsDuringSale: true });
    await uiLogin(page, ADMIN.username, ADMIN.password);
    await openTab(page);
    for (const [i, c] of ([[20, 160, 60], [250, 180, 20], [90, 90, 90]] as const).entries()) {
      await page.getByTestId('cd-upload-input').setInputFiles({ name: `layout-${i}-${TAG}.png`, mimeType: 'image/png', buffer: png(c[0], c[1], c[2]) });
      await expect(rows(page)).toHaveCount(2 + i);
    }
    for (const s of SIZES) {
      await page.setViewportSize(s);
      await openTab(page);
      await expect(rows(page)).toHaveCount(4);
      expect(await horizontalOverflow(page), `${s.width}x${s.height}`).toEqual([]);
      expect(await spacingIssues(page, '[data-testid="cd-settings"]'), `${s.width}x${s.height}`).toEqual([]);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/customer-display-settings-${s.width}x${s.height}.png`, fullPage: true });
    }
    // leave nothing behind
    const list = await api<{ items: { id: string }[] }>('GET', '/customer-display/media', token);
    for (const m of list.items) await api('DELETE', `/customer-display/media/${m.id}`, token);
  });
});
