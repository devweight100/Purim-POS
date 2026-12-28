import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';

/**
 * Owner 2026-12-28 (docs/a4-pdf-sharp-text.md): "ตัวหนังสือในตารางเอกสาร A4 เบลอ ดูแล้วลายตา". The A4 PDF was a picture of
 * each sheet; printed, the letters' grey edges became a dot pattern. In the desktop app the PDF now comes from the app
 * (electronAPI.a4Pdf: Chromium writes it from the print HTML, text stays text). This checks the web side with a stand-in
 * bridge: the print HTML of the shown document goes to the app and its PDF is what is saved / opened; when the app
 * cannot make it, the picture PDF is still made. desktop/a4-pdf.e2e.js checks the real app's PDF (fonts, no picture).
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAME = `สายไฟ VCT 2x1.5 ตัวหนังสือคม ${TAG}`;
const FAKE_PDF = '%PDF-1.4\n% purim desktop a4 pdf stand-in\n%%EOF\n';
let orderNumber = '';

test.beforeAll(async () => {
  const a = await apiLogin(ADMIN);
  const p = await api<{ id: string }>('POST', '/products', a, { name: NAME, unit: 'ม้วน', basePrice: 850, priceLevel1: 850, stockQuantity: 20 });
  const shift = await api<{ shift?: { id: string }; id?: string }>('POST', '/shifts/open', a, { startingCash: 500, terminalId: `a4text-${TAG}` });
  orderNumber = (await api<{ orderNumber: string }>('POST', '/orders/checkout', a, {
    clientOrderId: randomUUID(), shiftId: shift.shift?.id || shift.id, items: [{ productId: p.id, quantity: 2, unitPrice: 850 }],
    payments: [{ method: 'CASH', amount: 1700 }], totalAmount: 1700,
  })).orderNumber;
});

/** a desktop bridge whose a4Pdf answers with FAKE_PDF (or fails), remembering the HTML it was given */
async function standInApp(page: Page, works: boolean) {
  await page.addInitScript(([pdf, ok]) => {
    const w = window as unknown as { electronAPI: unknown; __a4Jobs: string[] };
    w.__a4Jobs = [];
    w.electronAPI = {
      isDesktop: true,
      printCapabilities: { labelPages: 1, a4Pdf: 1 },
      getAppVersion: async () => '1.5.43',
      a4Pdf: async ({ html }: { html: string }) => {
        w.__a4Jobs.push(html);
        return ok ? { success: true, pdf: new TextEncoder().encode(pdf as string) } : { success: false, error: 'stand-in failure' };
      },
    };
  }, [FAKE_PDF, works] as const);
}

async function openReceipt(page: Page) {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/orders');
  await page.getByPlaceholder(/ค้นหาตามเลขออเดอร์/).fill(orderNumber);
  await page.getByRole('button', { name: /A4/ }).first().click();
  const modal = page.getByTestId('receipt-a4-modal');
  await expect(modal.locator('.a4-page')).toContainText(NAME);
  return modal;
}

test('desktop app: "ดาวน์โหลด PDF" and "เปิดแท็บใหม่" use the app\'s PDF with real text', async ({ page }) => {
  await standInApp(page, true);
  const modal = await openReceipt(page);
  const download = page.waitForEvent('download');
  await modal.getByRole('button', { name: 'ดาวน์โหลด PDF' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(new RegExp(`${orderNumber}(_COPY)?\\.pdf$`));
  expect(readFileSync((await file.path())!, 'latin1')).toBe(FAKE_PDF);
  // the app got the print HTML of this document: one A4 sheet, the item, the A4 print format
  const jobs = await page.evaluate(() => (window as unknown as { __a4Jobs: string[] }).__a4Jobs);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toContain('<meta name="purim-print-format" content="a4" />');
  expect(jobs[0]).toContain(NAME);
  expect(jobs[0]).toMatch(/class="[^"]*a4-page/);

  // "เปิดแท็บใหม่": the same PDF in a new tab (window.open is recorded; headless Chromium does not show PDFs)
  await page.evaluate(() => {
    const w = window as unknown as { __opened: string[] };
    w.__opened = [];
    window.open = ((url?: string | URL) => {
      w.__opened.push(String(url));
      return null;
    }) as typeof window.open;
  });
  await modal.getByRole('button', { name: /แท็บใหม่/ }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened.length)).toBe(1);
  const opened = await page.evaluate(async () => {
    const url = (window as unknown as { __opened: string[] }).__opened[0];
    return { url, text: await (await fetch(url)).text() };
  });
  expect(opened.url).toMatch(/^blob:/);
  expect(opened.text).toBe(FAKE_PDF);
  expect(await page.evaluate(() => (window as unknown as { __a4Jobs: string[] }).__a4Jobs.length)).toBe(2);
});

test('the app cannot make it: the PDF is still made (sheet pictures), nothing lost', async ({ page }) => {
  await standInApp(page, false);
  const modal = await openReceipt(page);
  const download = page.waitForEvent('download');
  await modal.getByRole('button', { name: 'ดาวน์โหลด PDF' }).click();
  const bytes = readFileSync((await (await download).path())!, 'latin1');
  expect(bytes.startsWith('%PDF-')).toBe(true);
  expect(bytes).not.toContain('stand-in');
  expect(bytes).toMatch(/\/Subtype\s*\/Image/);
});
