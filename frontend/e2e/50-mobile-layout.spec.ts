import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ADMIN, FRONTEND_URL } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Mobile layout & readability overhaul (docs/mobile-view-layout.md):
 * 1. Explicit device-width viewport meta on /login, /m, and back-office pages; >= 16px inputs on /login (no iOS zoom).
 * 2. /m scales Thai typography for effortless phone reading and expands to responsive multi-column grids on tablets/desktops
 *    with zero horizontal scroll across 360x740, 390x844, 820x1180, 1093x614, 1366x768, 1920x1080.
 * 3. Tapping "เปิดหน้าจัดการเต็ม" on a phone renders a sticky mobile top bar with store name, thumb-friendly drawer,
 *    and a 1-tap "มุมมองมือถือ" return link back to /m, while keeping desktop (>= 1024px) chrome untouched.
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString(36).slice(-5);

test.beforeAll(async () => {
  const token = await apiLogin(ADMIN);
  const p1 = await api<{ id: string }>('POST', '/products', token, {
    name: `สินค้ามือถือหนึ่ง ${TAG}`,
    basePrice: 150,
    priceLevel1: 150,
    unit: 'ชิ้น',
    stockQuantity: 12,
  });
  const p2 = await api<{ id: string }>('POST', '/products', token, {
    name: `สินค้ามือถือสอง ${TAG}`,
    basePrice: 220,
    priceLevel1: 220,
    unit: 'ชิ้น',
    stockQuantity: 8,
  });

  let shiftId = '';
  try {
    shiftId = (await api<{ shift: { id: string } }>('POST', '/shifts/open', token, { startingCash: 500, terminalId: `pw-mob-${TAG}` })).shift.id;
  } catch {
    shiftId = (await api<{ shift?: { id: string } } | null>('GET', `/shifts/current?terminalId=pw-mob-${TAG}`, token))?.shift?.id || '';
  }

  for (const [prod, amt] of [
    [p1, 150],
    [p2, 220],
  ] as const) {
    await api('POST', '/orders/checkout', token, {
      clientOrderId: randomUUID(),
      shiftId,
      items: [{ productId: prod.id, quantity: 1, unitPrice: amt }],
      payments: [{ method: 'CASH', amount: amt }],
    });
  }
});

test('phone login, /m typography & responsive grids, and back-office mobile top bar with 1-tap return to /m', async ({ browser }) => {
  const ctx = await browser.newContext({
    baseURL: FRONTEND_URL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();

  // 1. /login viewport meta & >= 16px inputs (prevents iOS Safari auto-zoom)
  await page.goto('/login');
  const vpContent = await page.locator('meta[name="viewport"]').first().getAttribute('content');
  expect(vpContent).toContain('width=device-width');
  expect(vpContent).toContain('initial-scale=1');

  const inputFontPx = await page.locator('#username').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(inputFontPx).toBeGreaterThanOrEqual(16);
  expect(await horizontalOverflow(page)).toEqual([]);

  // 2. Sign in on phone -> lands on /m with scaled-up Thai typography
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/m$/);
  await expect(page.getByTestId('net-sales')).toBeVisible();

  const salesFonts = await page.evaluate(() => ({
    store: parseFloat(getComputedStyle(document.querySelector('[data-testid="mobile-store-name"]')!).fontSize),
    hero: parseFloat(getComputedStyle(document.querySelector('[data-testid="net-sales"]')!).fontSize),
    stat: parseFloat(getComputedStyle(document.querySelector('[data-testid="bill-count"]')!).fontSize),
  }));
  expect(salesFonts.store).toBeGreaterThanOrEqual(19);
  expect(salesFonts.hero).toBeGreaterThanOrEqual(38);
  expect(salesFonts.stat).toBeGreaterThanOrEqual(23);

  await page.getByTestId('tab-stock').click();
  await expect(page.getByTestId('stock-card').first()).toBeVisible();
  const stockFonts = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="stock-card"]')!;
    return {
      title: parseFloat(getComputedStyle(card.querySelector('h3')!).fontSize),
      qty: parseFloat(getComputedStyle(card.querySelector('[data-testid="stock-text"]')!).fontSize),
    };
  });
  expect(stockFonts.title).toBeGreaterThanOrEqual(18);
  expect(stockFonts.qty).toBeGreaterThanOrEqual(20);

  // 3. Tapping "เปิดหน้าจัดการเต็ม" on a phone shows sticky mobile top bar + 1-tap "มุมมองมือถือ" return link
  await page.getByTestId('tab-more').click();
  await page.getByRole('link', { name: 'เปิดหน้าจัดการเต็ม' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  const mobileBar = page.getByTestId('mobile-backoffice-bar');
  await expect(mobileBar).toBeVisible();
  await expect(mobileBar.getByTestId('mobile-backoffice-to-m')).toBeVisible();
  expect(await horizontalOverflow(page)).toEqual([]);

  // Drawer opens & closes cleanly
  await mobileBar.getByRole('button', { name: 'Toggle Menu' }).click();
  await expect(page.getByRole('button', { name: 'ปิดเมนู' })).toBeVisible();
  await page.getByRole('button', { name: 'ปิดเมนู' }).click();

  // 1-tap return to /m
  await mobileBar.getByTestId('mobile-backoffice-to-m').click();
  await expect(page).toHaveURL(/\/m$/);

  // 4. Zero horizontal overflow across phone, tablet, and all 3 required desktop sizes; multi-column grid on tablet/desktop
  const allViewports = [{ width: 360, height: 740 }, { width: 390, height: 844 }, { width: 820, height: 1180 }, ...SIZES];
  for (const vp of allViewports) {
    await page.setViewportSize(vp);
    for (const tab of ['sales', 'stock', 'bills', 'more'] as const) {
      await page.getByTestId(`tab-${tab}`).click();
      await page.waitForTimeout(150);
      expect(await horizontalOverflow(page), `/m ${tab} at ${vp.width}x${vp.height}`).toEqual([]);
    }
    if (vp.width >= 820) {
      await page.getByTestId('tab-stock').click();
      await expect(page.getByTestId('stock-card').nth(1)).toBeVisible();
      const ys = await page.getByTestId('stock-card').evaluateAll((els) => els.slice(0, 2).map((e) => Math.round(e.getBoundingClientRect().top)));
      expect(ys[0], `2-col stock grid at ${vp.width}`).toBe(ys[1]);
    }
  }

  await ctx.close();
});
