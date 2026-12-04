import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Barcode sticker printing from the desktop app (docs/barcode-label-printing.md).
 * window.electronAPI is mocked: a NEW desktop app (printCapabilities.labelPages = 1) must get
 * format 'label' with the row size; an OLD one must never get a silent sticker job (it printed
 * blank stickers) and opens the Windows dialog with a hint instead.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-6);
const PRINTER = 'Xprinter XP-365B';
let adminToken = '';
const products: Array<{ id: string; sku: string; name: string }> = [];

type PrintCall = { html: string; format?: string; printerName?: string; showDialog?: boolean; label?: Record<string, unknown> };

async function mockDesktop(page: Page, opts: { labelPages: boolean; result?: unknown }) {
  await page.addInitScript(
    ({ labelPages, result, printer }) => {
      const w = window as unknown as { electronAPI: unknown; __printCalls: unknown[] };
      w.__printCalls = [];
      w.electronAPI = {
        isDesktop: true,
        ...(labelPages ? { printCapabilities: { labelPages: 1 } } : {}),
        getAppVersion: async () => (labelPages ? '1.5.18' : '1.5.11'),
        getPrinters: async () => [
          { name: 'EPSON TM-T82 Receipt', isDefault: true },
          { name: printer, isDefault: false },
        ],
        printSilent: async (o: unknown) => {
          w.__printCalls.push(o);
          return result ?? { success: true, printer };
        },
      };
    },
    { labelPages: opts.labelPages, result: opts.result ?? null, printer: PRINTER },
  );
}

const printCalls = (page: Page) => page.evaluate(() => (window as unknown as { __printCalls: PrintCall[] }).__printCalls);

async function openStudio(page: Page) {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto(`/barcode-labels?productId=${encodeURIComponent(products[0].id)}`);
  await expect(page.getByTestId('barcode-queue-row').first()).toContainText(products[0].name);
  // add the other products by SKU (scanner-style exact match + Enter)
  for (const p of products.slice(1)) {
    const box = page.getByTestId('barcode-product-search');
    await box.fill(p.sku);
    await box.press('Enter');
    await expect(page.getByTestId('barcode-queue-row').filter({ hasText: p.name })).toBeVisible();
  }
  await page.locator('#barcode-preset-select').selectOption('32x25x3');
  await expect(page.locator('#barcode-printer-select')).toHaveValue(PRINTER);
}

test.beforeAll(async () => {
  adminToken = await apiLogin(ADMIN);
  const names = [
    `ของเล่นรถตักทรายสีเหลืองคันใหญ่พร้อมพลั่ว ${TAG}`,
    `ปูนกาวซีเมนต์ตราช้างสูตรพิเศษ 20 กก. ${TAG}`,
    `ตุ๊กตาหมีขนนุ่มใส่ชุดนักบินอวกาศ ${TAG}`,
  ];
  for (let i = 0; i < names.length; i++) {
    const sku = `LB${TAG}${i}`;
    const p = await api<{ id: string }>('POST', '/products', adminToken, {
      name: names[i],
      sku,
      barcodes: [`88512${TAG}${i}1`, `88512${TAG}${i}2`],
      unit: 'ชิ้น',
      costPrice: 50 + i,
      basePrice: 129 + i * 10,
      priceLevel1: 129 + i * 10,
      priceLevel2: 109 + i * 10,
      priceLevel3: 99 + i * 10,
      priceLevel4: 95 + i * 10,
      priceLevel5: 90 + i * 10,
      stockQuantity: 20,
    });
    products.push({ id: p.id, sku, name: names[i] });
  }
});

test('screenshots of the print panel (LABEL_SHOTS_DIR)', async ({ browser }) => {
  const dir = process.env.LABEL_SHOTS_DIR;
  test.skip(!dir, 'screenshots only on request');
  const tag = process.env.LABEL_SHOTS_TAG || 'after';
  for (const kind of [{ name: 'new-client', labelPages: true }, ...(tag === 'after' ? [{ name: 'old-client', labelPages: false }] : [])]) {
    for (const s of SIZES) {
      const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: 2, locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
      const page = await ctx.newPage();
      await mockDesktop(page, { labelPages: kind.labelPages });
      await openStudio(page);
      // the printer / print-actions panel fully in view, without toasts on top of it
      await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 12_000 });
      await page.evaluate(() =>
        document.querySelector('#barcode-printer-select')?.closest('.rounded-xl')?.scrollIntoView({ block: 'end' }),
      );
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${dir}/${tag}-${kind.name}-${s.width}x${s.height}.png` });
      await ctx.close();
    }
  }
});

test('new desktop app: print sends format "label" with the row size; test print sends 1 sticker; failures are shown', async ({ page }) => {
  await mockDesktop(page, { labelPages: true });
  await openStudio(page);
  await expect(page.getByTestId('barcode-page-size-note')).toContainText('100 × 25 มม.');
  await expect(page.getByTestId('barcode-old-client-note')).toHaveCount(0);

  await page.getByTestId('barcode-print-panel-btn').click();
  await expect(page.getByText(`ส่งพิมพ์สติ๊กเกอร์ 3 ดวง ไปยัง ${PRINTER} แล้ว (หน้า 100 × 25 มม.)`)).toBeVisible();
  let calls = await printCalls(page);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    format: 'label',
    printerName: PRINTER,
    showDialog: false,
    label: { widthMm: 100, heightMm: 25, dpi: 203, render: 'image' },
  });
  expect(calls[0].html).toContain('size: 100mm 25mm');
  expect((calls[0].html.match(/class="sticker-row/g) || []).length).toBe(1);
  expect((calls[0].html.match(/class="sticker"/g) || []).length).toBe(3);

  // test print: one sticker, same size; vector mode is remembered
  await page.getByTestId('barcode-render-select').selectOption('vector');
  await page.getByTestId('barcode-test-print-btn').click();
  await expect(page.getByText(`ส่งพิมพ์สติ๊กเกอร์ทดสอบ 1 ดวง ไปยัง ${PRINTER} แล้ว`)).toBeVisible();
  calls = await printCalls(page);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({ format: 'label', label: { widthMm: 100, heightMm: 25, render: 'vector' } });
  expect((calls[1].html.match(/class="sticker"/g) || []).length).toBe(1);

  // 50x30 mm, 1 across
  await page.locator('#barcode-preset-select').selectOption('50x30x1');
  await page.getByTestId('barcode-print-btn').click();
  calls = await printCalls(page);
  expect(calls[2]).toMatchObject({ format: 'label', label: { widthMm: 50, heightMm: 30 } });
  expect((calls[2].html.match(/class="sticker-row/g) || []).length).toBe(3);

  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await horizontalOverflow(page), `overflow @ ${s.width}x${s.height}`).toEqual([]);
    expect(await spacingIssues(page, 'main'), `spacing @ ${s.width}x${s.height}`).toEqual([]);
  }
});

test('new desktop app: a driver failure is shown with its reason', async ({ page }) => {
  await mockDesktop(page, { labelPages: true, result: { success: false, failureReason: 'Invalid deviceName provided' } });
  await openStudio(page);
  await page.getByTestId('barcode-test-print-btn').click();
  await expect(page.getByText('พิมพ์สติ๊กเกอร์ทดสอบ 1 ดวงไม่สำเร็จ: Invalid deviceName provided')).toBeVisible();
});

test('old desktop app: never a silent sticker job, the Windows dialog opens with a hint', async ({ page }) => {
  await mockDesktop(page, { labelPages: false });
  await openStudio(page);
  await expect(page.getByTestId('barcode-old-client-note')).toContainText('100 × 25 มม.');
  await page.getByTestId('barcode-print-panel-btn').click();
  await expect(page.getByText(/โปรแกรม POS เครื่องนี้เป็นรุ่นเก่า พิมพ์สติ๊กเกอร์อัตโนมัติไม่ได้/)).toBeVisible();
  const calls = await printCalls(page);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ format: 'a4', printerName: '', showDialog: true });
  expect(calls[0].label).toBeUndefined();

  // keyboard: the test-print button is reachable and works with Enter
  await page.getByTestId('barcode-test-print-btn').focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await printCalls(page)).length).toBe(2);

  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    expect(await horizontalOverflow(page), `overflow @ ${s.width}x${s.height}`).toEqual([]);
    expect(await spacingIssues(page, 'main'), `spacing @ ${s.width}x${s.height}`).toEqual([]);
  }
});
