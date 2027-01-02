import { expect, type Locator, type Page } from '@playwright/test';
import { BACKEND_URL } from './env';

export type Account = { username: string; defaultPassword: string; password: string; pin: string };

/** Direct backend call (setup / checks that the UI is not under test for). */
export async function api<T = unknown>(method: string, path: string, token?: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BACKEND_URL}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

// Shapes of the API responses the specs read (only the fields they use).
export interface ApiOrder {
  id: string;
  orderNumber: string;
  totalAmount: string | number;
  payments: { method: string }[];
  customer?: { name: string } | null;
}
export interface ApiShift {
  isOpen: boolean;
  openingCash: number;
  actualCash: number | null;
  difference: number | null;
  status: string;
  orderCount: number;
}
export interface ApiReturn {
  refundAmount: string | number;
  refundMethod: string;
}
export interface ApiProduct {
  id: string;
  sku: string;
  name: string;
  unit: string;
  packagingUnits: { name: string; qtyPerPrev: number; barcode: string | null; priceLevel1: string | number | null }[];
}

/** Token for an account; changes the default password first when the account still has it. */
export async function apiLogin(acc: Account): Promise<string> {
  try {
    return (await login(acc.username, acc.password)).access_token;
  } catch {
    const t = (await login(acc.username, acc.defaultPassword)).access_token;
    await api('POST', '/auth/change-password', t, { currentPassword: acc.defaultPassword, newPassword: acc.password, newPin: acc.pin });
    return (await login(acc.username, acc.password)).access_token;
  }
}

const login = (username: string, password: string) =>
  api<{ access_token: string }>('POST', '/auth/login', undefined, { username, password });

/**
 * Log in through the login page. Users with both the POS and the back office land on the start screen
 * (/start, docs/round-start-dashboard.md); by default this picks "หน้าขาย (POS)" there like the older specs
 * expect ("หลังบ้าน" for a user who may not sell). `{ start: 'stay' }` leaves the start screen open.
 */
export async function uiLogin(page: Page, username: string, password: string, opts: { start?: 'pos' | 'stay' } = {}) {
  await page.goto('/login');
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.locator('button[type=submit]').click();
  // leaves /login, or the login is refused (error toast; the page stays)
  const left = await Promise.race([
    page.waitForURL((u) => u.pathname !== '/login', { timeout: 15_000 }).then(() => true),
    page.locator('[data-sonner-toast][data-type="error"]').first().waitFor({ timeout: 15_000 }).then(() => false),
  ]).catch(() => false);
  if (!left || opts.start === 'stay') return; // wrong password: stays on /login
  // the start screen may still be redirecting a POS-only user: wait until the URL settles
  await page.waitForURL((u) => u.pathname !== '/', { timeout: 10_000 }).catch(() => undefined);
  if (new URL(page.url()).pathname === '/start') {
    const pos = page.getByTestId('start-pos');
    const shown = await Promise.race([
      pos.waitFor({ timeout: 15_000 }).then(() => true),
      page.waitForURL((u) => u.pathname !== '/start', { timeout: 15_000 }).then(() => false),
    ]).catch(() => false);
    if (shown && new URL(page.url()).pathname === '/start') {
      // the chooser is always shown (owner 2026-11-20); a user without the POS opens the back office
      if (await pos.isEnabled()) await pos.click();
      else await page.getByTestId('start-backoffice').click();
    }
  }
}

/** The hidden barcode-scanner input of the POS screen. */
export const scannerInput = (page: Page) => page.locator('input.sr-only[tabindex="-1"]');

/** Type a code like a barcode scanner (fast keystrokes + Enter). */
export async function scan(page: Page, code: string) {
  const input = scannerInput(page);
  await input.focus();
  await page.keyboard.type(code, { delay: 5 });
  await page.keyboard.press('Enter');
}

/** Cart as persisted by the POS (localStorage). */
export async function cartItems(page: Page): Promise<{ sku: string; quantity: number; name: string }[]> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('purim-pos-cart');
    return raw ? JSON.parse(raw).state.items : [];
  });
}

export async function expectCartQty(page: Page, sku: string, qty: number) {
  await expect.poll(async () => (await cartItems(page)).find((i) => i.sku === sku)?.quantity ?? 0).toBe(qty);
}

/** "1,234.50" / "฿1,234.50" -> 1234.5 */
export const money = (s: string) => Number(s.replace(/[^\d.-]/g, ''));

/** Every data export asks for a manager / owner PIN (Round B): type it in the export PIN dialog and press Enter. */
export async function approveExportPin(page: import('@playwright/test').Page, pin: string) {
  const dlg = page.getByTestId('export-pin-dialog');
  await dlg.waitFor({ state: 'visible' });
  const input = dlg.getByLabel('PIN ผู้อนุมัติ');
  await input.fill(pin);
  await input.press('Enter');
  await dlg.waitFor({ state: 'hidden' });
}

/** The text box of a type-to-pick dropdown (SearchableSelect, docs/searchable-pickers.md): the box itself or inside it. */
async function comboOf(loc: Locator): Promise<Locator> {
  return (await loc.evaluate((el) => el.getAttribute('role') === 'combobox')) ? loc : loc.getByRole('combobox');
}

/** The open list of a type-to-pick dropdown (it floats in the dialog / page, not inside the box). */
async function comboList(input: Locator): Promise<Locator> {
  const id = await input.getAttribute('aria-controls');
  return input.page().locator(`[id="${id}"]`);
}

/**
 * Picks `text` in a type-to-pick dropdown (SearchableSelect): click the box, type the text (a string narrows the
 * list), click the first choice whose text contains it. `loc` = the box (getByLabel) or its wrapper (getByTestId).
 */
export async function pickOption(loc: Locator, text: string | RegExp) {
  const input = await comboOf(loc);
  await input.click();
  if (typeof text === 'string') await input.fill(text);
  const list = await comboList(input);
  await list.getByRole('option').filter({ hasText: text }).first().click();
  await expect(list).toBeHidden();
}

/** The choices of a type-to-pick dropdown, in the order shown (opens the list, reads it, closes it with Esc). */
export async function comboOptions(loc: Locator): Promise<string[]> {
  const input = await comboOf(loc);
  await input.click();
  const list = await comboList(input);
  await expect(list).toBeVisible();
  const texts = await list.getByRole('option').allInnerTexts();
  await input.press('Escape');
  await expect(list).toBeHidden();
  return texts.map((t) => t.replace(/\s+/g, ' ').trim());
}

/**
 * Online shop (docs/online-shop-home.md): a card's round cart button opens the order sheet; choose a unit, set the
 * quantity, "เพิ่มลงตะกร้า". Waits until the sheet has closed.
 */
export async function shopAddToCart(page: Page, card: Locator, opts: { unit?: RegExp; qty?: number } = {}) {
  await card.getByTestId('shop-card-cart').click();
  const sheet = page.getByTestId('shop-sheet');
  await expect(sheet).toBeVisible();
  if (opts.unit) await sheet.getByRole('radio', { name: opts.unit }).click();
  for (let i = 1; i < (opts.qty ?? 1); i++) await sheet.getByRole('button', { name: 'เพิ่มจำนวน' }).click();
  await sheet.getByRole('button', { name: /เพิ่มลงตะกร้า/ }).click();
  await expect(sheet).toBeHidden();
}

/**
 * Touch POS (docs/pos-touch-clean.md): the cart's rarely used tools (ใบจัดของ, เช็คของ, ค่าส่ง, สิทธิ์เคลม, รูปบิล,
 * ส่ง LINE, ไลน์ร้าน) fold into the ⋯ "เครื่องมือบิล" button; this opens it. The list view shows them all: nothing to do.
 */
export async function openCartTools(page: Page) {
  const more = page.getByTestId('pos-cart-more');
  if ((await more.isVisible()) && (await more.getAttribute('aria-expanded')) !== 'true') await more.click();
}

/** Touch POS: shows a cart line's ส่วนลด / เคลม / ลบ icons (behind its ⋯); default the first line. */
export async function openLineTools(scope: Page | Locator) {
  const more = scope.getByTestId('pos-line-more').first();
  if ((await more.isVisible()) && (await more.getAttribute('aria-expanded')) !== 'true') await more.click();
}
