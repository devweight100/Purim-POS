import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, shopAddToCart } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Online shop storefront redesign (owner 2026-12-03, docs/online-shop-catalog-redesign.md): the shop opens on every
 * product in a photo grid; category dropdown + "♥ โปรด" / "↻ สั่งบ่อย" toggles filter the same grid; tapping a photo
 * opens a full-screen zoom viewer (swipe / arrows between photos, close by button, Esc or the back gesture); ♥ is kept
 * on the server per linked member (survives a reload), a visitor who is not linked is asked to link first.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const CAT_A = `หมวดกริด ${TAG}`;
const CAT_B = `หมวดกริดสอง ${TAG}`;
const DRILL = `สว่านกริด ${TAG}`;
const TAPE = `ตลับเมตรกริด ${TAG}`;
const PIPE = `ท่อไม่มีรูปกริด ${TAG}`;
const MEMBER = { name: `สมาชิกกริด ${TAG}`, phone: `084${TAG}55`.slice(0, 10) };
let adminToken = '';
let memberSession: { token: string; expiresAt: string };
let guestSession: { token: string; expiresAt: string };

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
/** search words that find exactly this spec's 3 products */
const Q = `กริด ${TAG}`;
const img = (b64: string, cover: boolean) => ({ dataUrl: `data:image/png;base64,${b64}`, thumbDataUrl: `data:image/png;base64,${b64}`, name: 'p.png', isCover: cover });

async function shopSession(dev: string) {
  return api<{ token: string; expiresAt: string }>('POST', '/public/shop/session', undefined, { dev: { id: `${dev}${TAG}`, name: `ลูกค้า ${dev}` } });
}

/** A browser whose shop page uses the given test-profile session (phone 390x844 unless a size is given). */
async function shopPage(browser: Browser, s: { token: string; expiresAt: string }, size?: { width: number; height: number }) {
  const phone = !size;
  const ctx = await browser.newContext({ viewport: size ?? { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  await ctx.addInitScript((v) => {
    if (!localStorage.getItem('purim-shop-session')) localStorage.setItem('purim-shop-session', v);
  }, JSON.stringify(s));
  return ctx.newPage();
}

const card = (page: Page, name: string) => page.getByTestId('shop-product').filter({ hasText: name });

/** Customer UI rules: no sideways scroll, big tap targets (>= 48 px) for the grid, the bar and the viewer. */
async function layoutOk(page: Page) {
  // the zoom viewer's photo strip is meant to be swiped sideways (one photo per screen width); nothing else may scroll
  expect((await horizontalOverflow(page)).filter((d) => !d.includes('snap-x snap-mandatory'))).toEqual([]);
  const small = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('main button, main a, main input, main select, [data-testid="shop-zoom"] button'))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && el.offsetParent !== null && !el.closest('p');
      })
      .filter((el) => el.getBoundingClientRect().height < 43.5 || el.getBoundingClientRect().width < 43.5)
      .map((el) => `${(el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 24)} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`),
  );
  expect(small).toEqual([]);
}

test.beforeAll(async () => {
  adminToken = await apiLogin(ADMIN);
  const a = await api<{ id: string }>('POST', '/categories', adminToken, { name: CAT_A });
  const b = await api<{ id: string }>('POST', '/categories', adminToken, { name: CAT_B });
  const mk = (body: Record<string, unknown>) => api<{ id: string }>('POST', '/products', adminToken, { unit: 'ชิ้น', costPrice: 50, ...body });
  const drill = await mk({ name: DRILL, categoryId: a.id, basePrice: 1290, priceLevel1: 1290, images: [img(PNG, true), img(PNG, false)] });
  const tape = await mk({ name: TAPE, categoryId: a.id, basePrice: 129, priceLevel1: 129, images: [img(PNG, true)] });
  const pipe = await mk({ name: PIPE, categoryId: b.id, basePrice: 62, priceLevel1: 62 });
  for (const p of [drill, tape, pipe]) await api('POST', '/inventory/adjust', adminToken, { productId: p.id, type: 'ADD', amount: 50, reason: 'ปรับยอดเริ่มต้น' });
  await api('PUT', '/online-shop/config', adminToken, { enabled: true });
  // a linked member who ordered the tape measure online before
  const member = await api<{ id: string }>('POST', '/customers', adminToken, { name: MEMBER.name, phone: MEMBER.phone, priceLevel: 1 });
  memberSession = await shopSession('gridmember');
  await api('POST', '/public/shop/link', memberSession.token, { phone: MEMBER.phone });
  const reqs = await api<{ id: string; lineUserId: string }[]>('GET', '/online-shop/link-requests?status=PENDING', adminToken);
  const req = reqs.find((r) => r.lineUserId === `dev-gridmember${TAG}`)!;
  await api('POST', `/online-shop/link-requests/${req.id}/decide`, adminToken, { approve: true, customerId: member.id });
  await api('POST', '/public/shop/orders', memberSession.token, { contactName: MEMBER.name, contactPhone: MEMBER.phone, fulfillment: 'PICKUP', items: [{ productId: tape.id, unitId: null, quantity: 2 }] });
  guestSession = await shopSession('gridguest');
});

const chips = (page: Page) => page.getByTestId('shop-category-chips');

test('the product list shows every product; category chips filter the same grid; photo-less products get a placeholder', async ({ browser }) => {
  const page = await shopPage(browser, memberSession);
  await page.goto('/shop/products');
  await expect(page.getByRole('heading', { name: /สินค้าทั้งหมด/ })).toBeVisible();
  const all = await api<{ total: number }>('GET', '/public/shop/products?limit=1', memberSession.token);
  await expect(page.getByTestId('shop-total')).toHaveText(`ทั้งหมด ${all.total.toLocaleString('th-TH')} รายการ`);
  await expect(chips(page).getByRole('button', { name: 'ทั้งหมด' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('shop-product').first()).toBeVisible();
  // 2 cards per row on a phone, square photos
  const boxes = await page.getByTestId('shop-product').evaluateAll((els) => els.slice(0, 2).map((e) => e.getBoundingClientRect().top));
  expect(Math.abs(boxes[0] - boxes[1])).toBeLessThan(1);
  await layoutOk(page);

  await chips(page).getByRole('button', { name: CAT_A }).click();
  await expect(page).toHaveURL(/category=/);
  await expect(page.getByRole('heading', { name: new RegExp(CAT_A) })).toBeVisible();
  await expect(page.getByTestId('shop-total')).toHaveText('ทั้งหมด 2 รายการ');
  await expect(page.getByTestId('shop-product')).toHaveCount(2);
  await expect(card(page, DRILL)).toBeVisible();
  await expect(card(page, TAPE)).toBeVisible();
  const square = await card(page, DRILL).getByRole('button', { name: `ดู ${DRILL}` }).boundingBox();
  expect(Math.abs(square!.width - square!.height)).toBeLessThan(2);

  await chips(page).getByRole('button', { name: CAT_B }).click();
  await expect(page.getByTestId('shop-product')).toHaveCount(1);
  await expect(card(page, PIPE).getByTestId('shop-no-photo')).toBeVisible();

  // the choice survives a reload; "ทั้งหมด" brings every product back
  await page.reload();
  await expect(chips(page).getByRole('button', { name: CAT_B })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('shop-product')).toHaveCount(1);
  await chips(page).getByRole('button', { name: 'ทั้งหมด' }).click();
  await expect(page.getByRole('heading', { name: /สินค้าทั้งหมด/ })).toBeVisible();
  // search still works inside the grid
  await page.getByLabel('ค้นหาสินค้า').fill(Q);
  await page.getByLabel('ค้นหาสินค้า').press('Enter');
  await expect(page.getByTestId('shop-product')).toHaveCount(3);
  await page.context().close();
});

test('search keeps the chosen category: the header 🔍 button only moves to the search box, the box says it searches in this category', async ({ browser }) => {
  const page = await shopPage(browser, memberSession);
  await page.goto('/shop/products');
  await chips(page).getByRole('button', { name: CAT_A }).click();
  await expect(page).toHaveURL(/category=/);
  await expect(page.getByTestId('shop-product')).toHaveCount(2);
  const box = page.getByLabel('ค้นหาสินค้า');
  await expect(box).toHaveAttribute('placeholder', 'ค้นในหมวดนี้');
  const before = page.url();

  // the header search button keeps the filter (it used to open /shop/products?search=1: every product)
  await page.getByTestId('shop-search-link').click();
  await expect(box).toBeFocused();
  expect(page.url()).toBe(before);
  await expect(chips(page).getByRole('button', { name: CAT_A })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.type(Q);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/q=/);
  expect(new URL(page.url()).searchParams.get('category')).toBe(new URL(before).searchParams.get('category'));
  await expect(page.getByTestId('shop-product')).toHaveCount(2);
  await expect(card(page, PIPE)).toHaveCount(0);
  await expect(chips(page).getByRole('button', { name: CAT_A })).toHaveAttribute('aria-pressed', 'true');

  // from another page the button still opens the product list with the cursor in the box
  await page.goto('/shop/cart');
  await page.getByTestId('shop-search-link').click();
  await expect(page).toHaveURL(/\/shop\/products\?search=1/);
  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute('placeholder', 'ค้นหาสินค้า เช่น ปูน');
  await page.context().close();
});

test('♥ is saved on the server: survives a reload, the ♥ โปรด toggle filters the grid and pressing it again shows everything', async ({ browser }) => {
  const page = await shopPage(browser, memberSession);
  await page.goto(`/shop/products?q=${encodeURIComponent(Q)}`);
  const heart = card(page, DRILL).getByTestId('shop-fav');
  await expect(heart).toHaveAttribute('aria-pressed', 'false');
  await heart.click();
  await expect(heart).toHaveAttribute('aria-pressed', 'true');
  await expect(heart).toBeEnabled();
  await page.reload();
  await expect(card(page, DRILL).getByTestId('shop-fav')).toHaveAttribute('aria-pressed', 'true');
  await expect(card(page, TAPE).getByTestId('shop-fav')).toHaveAttribute('aria-pressed', 'false');

  await page.getByLabel('ค้นหาสินค้า').fill('');
  await page.getByLabel('ค้นหาสินค้า').press('Enter');
  await page.getByTestId('shop-view-favorites').click();
  await expect(page.getByTestId('shop-view-favorites')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/view=favorites/);
  await expect(page.getByRole('heading', { name: /สินค้าโปรด/ })).toBeVisible();
  await expect(page.getByTestId('shop-total')).toHaveText('ทั้งหมด 1 รายการ');
  await expect(page.getByTestId('shop-product')).toHaveCount(1);
  await expect(card(page, DRILL)).toBeVisible();
  await layoutOk(page);
  // again = every product
  await page.getByTestId('shop-view-favorites').click();
  await expect(page.getByTestId('shop-view-favorites')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('heading', { name: /สินค้าทั้งหมด/ })).toBeVisible();
  await expect(page).not.toHaveURL(/view=/);
  await page.context().close();
});

test('↻ สั่งบ่อย shows what this customer bought before, with how often', async ({ browser }) => {
  const page = await shopPage(browser, memberSession);
  // the home page has a สั่งบ่อย row with it
  await page.goto('/shop');
  await expect(page.getByTestId('shop-frequent-row').getByTestId('shop-product').filter({ hasText: TAPE })).toBeVisible();
  await page.goto('/shop/products');
  await page.getByTestId('shop-view-frequent').click();
  await expect(page.getByTestId('shop-view-frequent')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: /สั่งบ่อย/ })).toBeVisible();
  await expect(page.getByTestId('shop-total')).toHaveText('ทั้งหมด 1 รายการ');
  await expect(card(page, TAPE)).toBeVisible();
  await expect(card(page, TAPE).getByTestId('shop-bought')).toHaveText(/สั่งแล้ว 1 ครั้ง/);
  // add again from here
  await shopAddToCart(page, card(page, TAPE));
  await expect(page.getByTestId('shop-cart-count')).toHaveText('1');
  await layoutOk(page);
  await page.getByTestId('shop-view-frequent').click();
  await expect(page.getByRole('heading', { name: /สินค้าทั้งหมด/ })).toBeVisible();
  await page.context().close();
});

test('a card opens the order sheet; its photo opens the zoom viewer: photos switch, closes by ปิด, Esc and the back gesture', async ({ browser }) => {
  const page = await shopPage(browser, memberSession);
  await page.goto(`/shop/products?q=${encodeURIComponent(DRILL)}`);
  const sheet = page.getByTestId('shop-sheet');
  await card(page, DRILL).getByRole('button', { name: `ดู ${DRILL}` }).click();
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute('role', 'dialog');
  await expect(sheet.getByTestId('shop-sheet-price')).toContainText('฿1,290');
  await layoutOk(page);
  const zoomBtn = sheet.getByRole('button', { name: `ขยายรูป ${DRILL}` });
  await zoomBtn.click();
  const viewer = page.getByTestId('shop-zoom');
  await expect(viewer).toBeVisible();
  await expect(viewer).toHaveAttribute('role', 'dialog');
  await expect(page.getByTestId('shop-zoom-count')).toHaveText('1 / 2');
  await expect(viewer.getByRole('img').first()).toHaveAttribute('src', /size=full/);
  await layoutOk(page);
  await viewer.getByRole('button', { name: 'รูปถัดไป' }).click();
  await expect(page.getByTestId('shop-zoom-count')).toHaveText('2 / 2');
  await viewer.getByRole('button', { name: 'ขยายรูป' }).click();
  await expect(viewer.getByRole('button', { name: 'ย่อรูป' })).toBeEnabled();
  await viewer.getByRole('button', { name: 'ปิดรูป' }).click();
  await expect(viewer).toHaveCount(0);
  await expect(sheet).toBeVisible(); // back on the order sheet
  await expect(page).toHaveURL(/\/shop\/products\?q=/);

  // Esc closes the viewer, then the sheet
  await zoomBtn.click();
  await expect(viewer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(card(page, DRILL)).toBeVisible();

  // the phone's back gesture closes the viewer, then the sheet, not the shop
  await card(page, DRILL).getByTestId('shop-card-cart').click();
  await zoomBtn.click();
  await expect(viewer).toBeVisible();
  await page.goBack();
  await expect(viewer).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/shop\/products\?q=/);
  await expect(card(page, DRILL)).toBeVisible();
  // a tap outside the sheet closes it too
  await card(page, DRILL).getByTestId('shop-card-cart').click();
  await expect(sheet).toBeVisible();
  await page.getByTestId('shop-sheet-backdrop').click({ position: { x: 20, y: 20 } });
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/shop\/products\?q=/);
  await page.context().close();
});

test('a visitor not linked to a member is asked to link when pressing ♥ or ♥ โปรด', async ({ browser }) => {
  const page = await shopPage(browser, guestSession);
  await page.goto(`/shop/products?q=${encodeURIComponent(Q)}`);
  await card(page, TAPE).getByTestId('shop-fav').click();
  const prompt = page.getByTestId('shop-link-prompt');
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText('ผูกบัญชี');
  await expect(card(page, TAPE).getByTestId('shop-fav')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(prompt).toHaveCount(0);
  await page.getByTestId('shop-view-favorites').click();
  await expect(prompt).toBeVisible();
  await prompt.getByRole('link', { name: 'ผูกบัญชีลูกค้าประจำ' }).click();
  await expect(page).toHaveURL(/\/shop\/link/);
  await page.context().close();
});

test('the grid fits the owner\'s 3 window sizes (no sideways scroll, gaps and edges)', async ({ browser }) => {
  for (const size of SIZES) {
    const page = await shopPage(browser, memberSession, size);
    for (const url of ['/shop', '/shop/products']) {
      await page.goto(url);
      await expect(page.getByTestId('shop-product').first()).toBeVisible();
      expect(await horizontalOverflow(page), `${url} ${size.width}x${size.height}`).toEqual([]);
      expect(await spacingIssues(page, 'main'), `${url} ${size.width}x${size.height}`).toEqual([]);
    }
    await page.context().close();
  }
});
