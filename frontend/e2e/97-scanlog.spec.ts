import { spawn } from 'node:child_process';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, scannerInput, uiLogin } from './helpers';

/**
 * Diagnostic, not a regression test: logs the time of every key of a scan (plain / focus moved to the search box /
 * member window opened in the middle) and counts lost scans. Runs only with SCANLOG=1.
 * OSKEYS=1 (--headed, needs xdotool and an X display) sends real OS key events, GAP = xdotool delay in ms (the keys
 * arrive about half of it apart), CPU = slow-down factor, N = rounds.
 * Found 2026-12-25: after a focus change only the FIRST late key is bridged (use-pos-scan-burst.ts), so a second key
 * more than 35 ms late cuts the code. OS keys 5-26 ms apart never failed; 34 ms and more did in the window case.
 */
test.skip(!process.env.SCANLOG, 'diagnostic: run with SCANLOG=1');
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const CODES = Array.from({ length: 12 }, (_, i) => `8853${TAG}${String(i).padStart(2, '0')}`);
const NAME = (i: number) => `ท่อพีวีซี ขนาด 1/2 นิ้ว ชั้น 8.5 ยาว 4 เมตร ${i}-${TAG}`;

type Key = { k: string; t: number; h?: number };
type LogWindow = { __k: Key[] };
type Line = { name: string; quantity: number };
const lines = (page: Page): Promise<Line[]> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.items || []);
const has = async (page: Page, i: number) => (await lines(page)).some((l) => l.name === NAME(i));
const alertBox = (page: Page) => page.getByTestId('pos-unknown-scan-alert');

/**
 * The page has finished the previous step's work (cart flash, toast, re-render): a busy main thread can hold a key
 * past the scanner's 35 ms gap and split one scan into two codes (seen locally: the first keys of a code lost).
 */
async function settled(page: Page) {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50)))));
}

async function burst(page: Page, code: string) {
  await settled(page);
  await page.keyboard.type(code, { delay: 0 });
  await page.keyboard.press('Enter');
}

/** half a scan, then `mid` (the focus moves), then the rest of the same scan */
async function splitBurst(page: Page, code: string, mid: () => Promise<unknown>, at = 4) {
  await settled(page);
  await page.keyboard.type(code.slice(0, at), { delay: 0 });
  await mid();
  await page.keyboard.type(code.slice(at), { delay: 0 });
  await page.keyboard.press('Enter');
}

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

async function posPage(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
  const page = await ctx.newPage();
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  const loaded = page.waitForResponse((r) => ['/api/products', '/api/products/sync'].includes(new URL(r.url()).pathname) && r.ok(), { timeout: 30_000 });
  await page.reload();
  await loaded;
  await ensureShift(page);
  await expect(page.getByTestId('pos-product-card').first()).toBeVisible();
  await page.waitForTimeout(300);
  return { ctx, page };
}

let ctxPage: { ctx: import('@playwright/test').BrowserContext; page: Page };

test.beforeAll(async ({ browser }) => {
  const admin = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  await api('PATCH', '/settings', admin, { posAskCustomerAtStart: false, posPickMemberAfterSale: false });
  for (let i = 0; i < CODES.length; i++) {
    const r = await api<{ id: string }>('POST', '/products', admin, { name: NAME(i), barcodes: [CODES[i]], unit: 'เส้น', basePrice: 45, priceLevel1: 45, costPrice: 30 });
    await api('POST', '/inventory/adjust', admin, { productId: r.id, type: 'ADD', amount: 100, reason: 'ปรับยอดเริ่มต้น' });
  }
  ctxPage = await posPage(browser);
});
test.afterAll(async () => {
  await ctxPage?.ctx.close();
});


const OS = !!process.env.OSKEYS; // real X11 key events (like a USB scanner) instead of Playwright's
test('log', async () => {
  test.setTimeout(250000);
  const { page } = ctxPage;
  const cdp = await page.context().newCDPSession(page);
  if (process.env.CPU) await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.CPU) });
  await page.evaluate(() => {
    const w = window as unknown as LogWindow; w.__k = [];
    window.addEventListener('keydown', (e) => w.__k.push({ k: e.key, t: +e.timeStamp.toFixed(1), h: +performance.now().toFixed(1) }), true);
    document.addEventListener('focusin', () => w.__k.push({ k: 'FOCUS', t: +performance.now().toFixed(1) }), true);
    document.addEventListener('focusout', () => w.__k.push({ k: 'BLUR', t: +performance.now().toFixed(1) }), true);
    new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__k.push({ k: 'LONG' + Math.round(e.duration), t: +e.startTime.toFixed(1) }))).observe({ entryTypes: ['longtask'] });
  });
  const search = page.getByLabel(/ค้นหาสินค้า/);
  const picker = page.getByTestId('pos-member-picker');
  const qty = async (i: number) => (await lines(page)).find((l) => l.name === NAME(i))?.quantity ?? 0;
  const sum: Record<string, string[]> = { plain: [], search: [], dialog: [] };
  const N = Number(process.env.N || 25);
  for (let r = 0; r < N; r++) for (const mode of ['plain', 'search', 'dialog']) {
    const c = r % 12; const code = CODES[c];
    await scannerInput(page).focus();
    const before = await qty(c);
    await page.evaluate(() => { (window as unknown as LogWindow).__k.length = 0; });
    if (OS) {
      // the focus change is made by the page itself, on the 4th key of the scan; the keys never wait for it
      await settled(page);
      await page.evaluate((m) => {
        if (m === 'plain') return;
        let n = 0;
        const on = () => { if (++n < 4) return; window.removeEventListener('keyup', on, true);
          if (m === 'search') (document.querySelector('input[aria-label*="ค้นหาสินค้า"]') as HTMLInputElement).focus();
          else (Array.from(document.querySelectorAll('button')).find((b) => ['เลือกลูกค้า', 'เปลี่ยน'].includes(b.textContent?.trim() || '')) as HTMLButtonElement).click(); };
        window.addEventListener('keyup', on, true);
      }, mode);
      await new Promise<void>((res, rej) => spawn('xdotool', ['type', '--delay', process.env.GAP || '8', code + '\n']).on('exit', (x) => x ? rej(new Error('xdotool')) : res()));
    } else {
      if (mode === 'plain') await burst(page, code);
      if (mode === 'search') await splitBurst(page, code, () => search.focus());
      if (mode === 'dialog') await splitBurst(page, code, async () => {
        await page.evaluate(() => (Array.from(document.querySelectorAll('button')).find((b) => ['เลือกลูกค้า', 'เปลี่ยน'].includes(b.textContent?.trim() || '')) as HTMLButtonElement).click());
        await expect(picker).toBeVisible();
      });
    }
    await page.waitForTimeout(process.env.CPU ? 900 : 400);
    const ok = (await qty(c)) === before + 1;
    const log = await page.evaluate(() => (window as unknown as LogWindow).__k.slice());
    const keys = log.filter((x: Key) => x.h);
    const gaps = keys.slice(1).map((x: Key, i: number) => Math.round(x.t - keys[i].t));
    const late = Math.round(Math.max(0, ...keys.map((x: Key) => (x.h ?? x.t) - x.t)));
    const al = (await alertBox(page).count()) ? await page.getByTestId('pos-unknown-scan-code').textContent() : '-';
    sum[mode].push(ok ? 'ok' : 'FAIL');
    console.log(`R ${mode} ${ok ? 'ok  ' : 'FAIL'} code=${code} alert=${al} keys=${keys.map((x: Key) => x.k === 'Enter' ? '!' : x.k).join('')} gaps=${gaps.join(',')} maxHandlerDelay=${late} search="${await search.inputValue()}"`);
    if (!ok) console.log('L ' + log.map((x: Key) => `${x.k}@${Math.round(x.t)}${x.h ? '/' + Math.round(x.h) : ''}`).join(' '));
    if (al !== '-') await page.keyboard.press('Escape');
    if (await picker.isVisible()) { await page.keyboard.press('Escape'); await expect(picker).toBeHidden(); }
    await search.fill('');
  }
  for (const m in sum) console.log('S', m, sum[m].filter((x) => x === 'FAIL').length + '/' + sum[m].length + ' failed');
});
