import { expect, test, type Page } from '@playwright/test';
import type { DisplaySnapshot } from '../src/lib/customer-display/protocol';

/**
 * /customer-display (Android second screen, docs/android-dual-screen-pos.md): renders only the snapshots the cashier
 * page posts through the native bridge, never calls the API, and needs no login. The bridge is faked with
 * addInitScript; snapshots arrive as window `message` events `{ type: 'purim-display', snapshot }`.
 */
/** Screenshots are saved only when DISPLAY_SHOTS_DIR is set (never committed). */
const SHOTS = process.env.DISPLAY_SHOTS_DIR;
const saveShot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const SIZES = [
  { w: 1280, h: 800 },
  { w: 1920, h: 1080 },
];
const PAYLOAD = '00020101021229370016A000000677010111011300668123456785802TH530376454043.005303764630412AB';

function snap(over: Partial<DisplaySnapshot> = {}): DisplaySnapshot {
  return {
    v: 1,
    mode: 'cart',
    storeName: 'ร้านปุริม',
    lines: [
      { key: 'a', name: 'รถของเล่น', qty: 2, unitName: 'ชิ้น', unitPrice: 120, lineTotal: 240, discountNote: null, thumbUrl: null },
      { key: 'b', name: 'เทปกาว', qty: 1, unitName: 'ม้วน', unitPrice: 35, lineTotal: 35, discountNote: 'ลด 5%', thumbUrl: null },
    ],
    discount: 15,
    total: 260,
    itemCount: 3,
    member: null,
    payment: null,
    ads: { items: [], idleSec: 30, duringSale: true },
    ...over,
  };
}

async function open(page: Page, w = 1280, h = 800) {
  await page.setViewportSize({ width: w, height: h });
  await page.addInitScript(() => {
    const w = window as unknown as { __sent: unknown[]; electronAPI: unknown };
    w.__sent = [];
    w.electronAPI = { platform: 'android', customerDisplay: { available: () => true, publish: () => {}, send: (e: unknown) => w.__sent.push(e), onEvent: () => () => {} } };
  });
  await page.goto('/customer-display');
  await expect(page.getByTestId('display-root')).toBeVisible();
}
const push = (page: Page, snapshot: unknown) => page.evaluate((s) => window.postMessage({ type: 'purim-display', snapshot: s }, '*'), snapshot);
const sent = (page: Page) => page.evaluate(() => (window as unknown as { __sent: unknown[] }).__sent);
const noHScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth && document.body.scrollWidth <= document.body.clientWidth);
const mode = (page: Page) => page.getByTestId('display-root').getAttribute('data-mode');

test('hello is sent once on load; idle shows the store name; no login redirect', async ({ page }) => {
  await open(page);
  expect(page.url()).toContain('/customer-display');
  expect(await sent(page)).toEqual([{ v: 1, type: 'hello' }]);
  await push(page, snap({ mode: 'idle', lines: [], total: 0, itemCount: 0 }));
  await expect.poll(() => mode(page)).toBe('idle');
  await expect(page.getByTestId('display-idle')).toContainText('ร้านปุริม');
  expect(await sent(page)).toHaveLength(1);
});

test('ignores messages that are not v1 display snapshots', async ({ page }) => {
  await open(page);
  await push(page, snap({ mode: 'thanks' }));
  await expect.poll(() => mode(page)).toBe('thanks');
  await push(page, { ...snap({ mode: 'cart' }), v: 2 });
  await page.evaluate(() => window.postMessage({ type: 'other', snapshot: { v: 1, mode: 'cart' } }, '*'));
  await page.evaluate(() => window.postMessage('garbage', '*'));
  const bad = snap({ mode: 'cart' }) as unknown as Record<string, unknown>;
  await push(page, { ...bad, ads: null });
  await push(page, { ...bad, ads: { items: 'x' } });
  const noPayment = { ...bad };
  delete noPayment.payment;
  await push(page, noPayment);
  const noMember = { ...bad };
  delete noMember.member;
  await push(page, noMember);
  await page.waitForTimeout(300);
  expect(await mode(page)).toBe('thanks');
  await expect(page.getByText('ขอบคุณครับ')).toBeVisible();
});

for (const { w, h } of SIZES) {
  test(`every mode renders without horizontal scroll at ${w}x${h}`, async ({ page }) => {
    await open(page, w, h);
    const shot = (name: string) => saveShot(page, `display-${name}-${w}x${h}`);

    await push(page, snap({ mode: 'idle', lines: [], total: 0, itemCount: 0 }));
    await expect(page.getByTestId('display-idle')).toBeVisible();
    await shot('idle');

    await push(page, snap());
    await expect(page.getByTestId('display-cart')).toBeVisible();
    await expect(page.getByTestId('display-total')).toContainText('260.00');
    await expect(page.getByTestId('display-discount')).toContainText('15.00');
    await expect(page.getByText('ลด 5%')).toBeVisible();
    await shot('cart');

    await push(page, snap({ ads: { items: [{ id: 'x', kind: 'IMAGE', url: '/icon.svg', durationSec: 8 }], idleSec: 30, duringSale: true } }));
    await expect(page.getByTestId('display-ad-panel')).toBeVisible();
    await shot('cart-ads');

    await push(page, snap({ mode: 'payment', payment: { method: 'CASH', total: 260, received: 300, change: 40 } }));
    await expect(page.getByTestId('display-cash')).toContainText('260.00');
    await expect(page.getByTestId('display-cash')).toContainText('300.00');
    await expect(page.getByTestId('display-cash')).toContainText('40.00');
    await shot('payment-cash');

    await push(page, snap({ mode: 'payment', payment: { method: 'QR', amount: 260, qrPayload: PAYLOAD, qrImageUrl: null, accountName: 'ร้าน Purim' } }));
    await expect(page.getByTestId('display-qr')).toBeVisible();
    await expect(page.getByText('ร้าน Purim')).toBeVisible();
    await shot('payment-qr');

    await push(page, snap({ mode: 'payment', payment: { method: 'SPLIT', total: 260, cash: 100, qrAmount: 160, qrPayload: PAYLOAD, qrImageUrl: null, accountName: 'ร้าน Purim' } }));
    await expect(page.getByTestId('display-qr')).toBeVisible();
    await expect(page.getByTestId('display-split')).toContainText('100.00');
    await expect(page.getByTestId('display-split')).toContainText('160.00');
    await shot('payment-split');

    await push(page, snap({ mode: 'thanks' }));
    await expect(page.getByText('ขอบคุณครับ')).toBeVisible();
    await shot('thanks');

    expect(await noHScroll(page)).toBe(true);
  });
}

const ad = (id: string, url: string, durationSec = 8) => ({ id, kind: 'IMAGE' as const, url, durationSec });
const adImg = (page: Page) => page.getByTestId('display-ad').locator('img');

test('ads: a missing file is skipped and the next valid image is shown', async ({ page }) => {
  await open(page);
  await push(page, snap({ mode: 'idle', lines: [], total: 0, itemCount: 0, ads: { items: [ad('bad', '/missing-ad-file.png', 1), ad('ok', '/icon.svg', 8)], idleSec: 30, duringSale: true } }));
  await expect(adImg(page)).toHaveAttribute('src', '/icon.svg');
  await page.waitForTimeout(500);
  await expect(adImg(page)).toHaveAttribute('src', '/icon.svg');
});

test('ads: empty playlist or only broken files shows the store name', async ({ page }) => {
  await open(page);
  await push(page, snap({ mode: 'idle', lines: [], total: 0, itemCount: 0 }));
  await expect(page.getByTestId('display-idle')).toContainText('ร้านปุริม');
  await expect(page.getByTestId('display-ad')).toHaveCount(0);
  await push(page, snap({ mode: 'idle', lines: [], total: 0, itemCount: 0, ads: { items: [ad('bad', '/missing-ad-file.png')], idleSec: 30, duringSale: true } }));
  await expect(page.getByTestId('display-idle')).toContainText('ร้านปุริม');
  await expect(page.getByTestId('display-ad')).toHaveCount(0);
});

test('ads: a single image stays shown after its duration', async ({ page }) => {
  await open(page);
  await push(page, snap({ mode: 'idle', lines: [], total: 0, itemCount: 0, ads: { items: [ad('only', '/icon.svg', 1)], idleSec: 30, duringSale: true } }));
  await expect(adImg(page)).toBeVisible();
  await page.waitForTimeout(2600);
  await expect(adImg(page)).toHaveAttribute('src', '/icon.svg');
});

test('ads: a playlist update keeps the current item playing', async ({ page }) => {
  await open(page);
  const items = [ad('a', '/icon.svg', 60), ad('b', '/icon-192.png', 60)];
  await push(page, snap({ mode: 'idle', lines: [], total: 0, itemCount: 0, ads: { items, idleSec: 30, duringSale: true } }));
  await expect(adImg(page)).toHaveAttribute('src', '/icon.svg');
  await push(page, snap({ mode: 'idle', lines: [], total: 0, itemCount: 0, ads: { items: [ad('z', '/icon.svg?z', 60), ...items], idleSec: 30, duringSale: true } }));
  await page.waitForTimeout(300);
  await expect(adImg(page)).toHaveAttribute('src', '/icon.svg');
});

test('ads: duringSale false shows no side panel in cart mode', async ({ page }) => {
  await open(page);
  await push(page, snap({ ads: { items: [ad('x', '/icon.svg')], idleSec: 30, duringSale: false } }));
  await expect(page.getByTestId('display-cart')).toBeVisible();
  await expect(page.getByTestId('display-ad-panel')).toHaveCount(0);
});

test('QR with only an image URL renders an <img>', async ({ page }) => {
  await open(page);
  await push(page, snap({ mode: 'payment', payment: { method: 'QR', amount: 99, qrPayload: null, qrImageUrl: '/icon.svg', accountName: 'ร้าน Purim' } }));
  await expect(page.getByTestId('display-qr-image')).toBeVisible();
  await expect(page.getByTestId('display-qr')).toHaveCount(0);
});

for (const { w, h } of SIZES) {
  test(`120 long lines at ${w}x${h}: total visible, newest first, no horizontal scroll`, async ({ page }) => {
    await open(page, w, h);
    const lines = Array.from({ length: 120 }, (_, i) => ({
      key: `k${i}`,
      name: `สินค้าชื่อยาวมาก ${String(120 - i).padStart(3, '0')} ` + 'ก'.repeat(60),
      qty: 1, unitName: 'ชิ้น', unitPrice: 10, lineTotal: 10, discountNote: null, thumbUrl: null,
    }));
    await push(page, snap({ lines, total: 1200, itemCount: 120, discount: 0 }));
    const total = page.getByTestId('display-total');
    await expect(total).toContainText('1,200.00');
    await expect(total).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('display-line').first()).toContainText('สินค้าชื่อยาวมาก 120');
    expect(await page.getByTestId('display-line').count()).toBe(120);
    expect(await noHScroll(page)).toBe(true);
    const list = page.getByTestId('display-lines');
    expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await saveShot(page, `display-cart-long-${w}x${h}`);
  });
}

test('member keypad sends the digits, caps at 15, shows member states', async ({ page }) => {
  await open(page);
  await push(page, snap());
  await page.getByRole('button', { name: 'กดเบอร์สะสมแต้ม' }).click();
  for (const d of '0812345678') await page.getByRole('button', { name: d, exact: true }).click();
  await page.getByRole('button', { name: 'ลบ', exact: true }).click();
  await page.getByRole('button', { name: '8', exact: true }).click();
  await saveShot(page, `display-keypad-1280x800`);
  await page.getByRole('button', { name: 'ตกลง', exact: true }).click();
  expect(await sent(page)).toEqual([{ v: 1, type: 'hello' }, { v: 1, type: 'memberRequest', query: '0812345678' }]);

  await push(page, snap({ member: { pending: true } }));
  await expect(page.getByText('รอพนักงานยืนยัน')).toBeVisible();
  await push(page, snap({ member: { maskedName: 'สมชาย ใ***', points: 1250 } }));
  await expect(page.getByText('ใช้สมาชิกแล้ว: สมชาย ใ*** · แต้มสะสม 1,250 แต้ม')).toBeVisible();
  await push(page, snap({ member: { notFound: true } }));
  await expect(page.getByText('ไม่พบสมาชิก กรุณาแจ้งพนักงาน')).toBeVisible();
  await push(page, snap({ member: { rejected: true } }));
  await expect(page.getByText('พนักงานไม่ได้ยืนยัน')).toBeVisible();
  await saveShot(page, `display-cart-member-1280x800`);
});

test('keypad ignores the 16th digit; cancel sends nothing; hidden in payment mode', async ({ page }) => {
  await open(page);
  await push(page, snap());
  await page.getByRole('button', { name: 'กดเบอร์สะสมแต้ม' }).click();
  for (let i = 0; i < 16; i++) await page.getByRole('button', { name: String(i % 10), exact: true }).click();
  await expect(page.getByTestId('keypad-value')).toHaveText('012345678901234');
  await page.getByRole('button', { name: 'ตกลง', exact: true }).click();
  expect(await sent(page)).toEqual([{ v: 1, type: 'hello' }, { v: 1, type: 'memberRequest', query: '012345678901234' }]);

  await page.getByRole('button', { name: 'กดเบอร์สะสมแต้ม' }).click();
  await page.getByRole('button', { name: '5', exact: true }).click();
  await page.getByRole('button', { name: 'ยกเลิก', exact: true }).click();
  expect(await sent(page)).toHaveLength(2);

  await push(page, snap({ mode: 'payment', payment: { method: 'CASH', total: 260, received: 300, change: 40 } }));
  await expect(page.getByRole('button', { name: 'กดเบอร์สะสมแต้ม' })).toHaveCount(0);
});

test('the page makes no API calls and a tunnel request is still blocked', async ({ page, request }) => {
  const api: string[] = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/')) api.push(r.url()); });
  await open(page);
  await push(page, snap());
  await page.waitForTimeout(500);
  expect(api).toEqual([]);
  const blocked = await request.get('/customer-display', { headers: { 'cf-connecting-ip': '1.2.3.4', 'cf-ray': 'x' } });
  expect(blocked.status()).toBe(404);
});
