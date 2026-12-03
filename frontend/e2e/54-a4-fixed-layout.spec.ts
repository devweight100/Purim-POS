import { expect, test, type Locator, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow } from './layout';

/**
 * Owner 2026-12-03 (docs/a4-fixed-layout.md): on every A4 document the header and the footer sit at the SAME place on
 * every sheet, whether the document has 1 item or 30. Each `.a4-page` is header band / table band / footer band of
 * fixed height; non-final sheets show "ยอดยกไป"; every sheet prints "หน้า X/Y".
 * Also (docs/pos-line-discount-per-unit.md): a reprint from the bill history shows the per-unit discount "(฿5.00/หน่วย)".
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-6);
let admin = '';
let supplierId = '';
const prods: string[] = [];
const orders: Record<'one' | 'many', string> = { one: '', many: '' };
const pos: Record<'one' | 'many', string> = { one: '', many: '' };
let customerName = '';

/** section tops are in mm from the sheet top */
type Frame = { pages: number; tops: { header: number; body: number; footer: number }[]; over: number; labels: string[]; carried: number };

/** section tops (relative to their sheet), worst section overflow, page labels and "ยอดยกไป" boxes of an A4 document */
async function frame(doc: Locator): Promise<Frame> {
  await expect(doc.locator('.a4-page').first()).toBeVisible();
  return doc.evaluate((root) => {
    const sheets = Array.from(root.querySelectorAll<HTMLElement>('.a4-page'));
    let over = 0;
    const tops = sheets.map((pg) => {
      // in mm of the sheet (the preview may be scaled to fit the dialog)
      const r = pg.getBoundingClientRect();
      const t: Record<string, number> = {};
      for (const s of Array.from(pg.querySelectorAll<HTMLElement>('[data-a4-section]'))) {
        t[s.dataset.a4Section!] = ((s.getBoundingClientRect().top - r.top) / r.height) * 297;
        over = Math.max(over, s.scrollHeight - s.clientHeight);
      }
      return t as Frame['tops'][number];
    });
    const labels = sheets.map((pg) => pg.querySelector('[data-a4-page-number]')?.textContent?.trim() ?? '');
    return { pages: sheets.length, tops, over, labels, carried: root.querySelectorAll('[data-a4-carried]').length };
  });
}

function expectFixed(a: Frame, b: Frame, what: string) {
  const ref = a.tops[0];
  for (const f of [a, b]) {
    f.tops.forEach((t, i) => {
      for (const k of ['header', 'body', 'footer'] as const) {
        expect(Math.abs(t[k] - ref[k]), `${what}: ${k} top of sheet ${i + 1}/${f.pages} (${t[k].toFixed(1)} vs ${ref[k].toFixed(1)} mm)`).toBeLessThan(0.5);
      }
    });
    expect(f.over, `${what}: nothing spills out of a band`).toBeLessThanOrEqual(1);
    expect(f.labels).toEqual(Array.from({ length: f.pages }, (_, i) => `หน้า ${i + 1}/${f.pages}`));
    expect(f.carried, `${what}: ยอดยกไป on every sheet but the last`).toBe(f.pages - 1);
  }
}

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  supplierId = (await api<{ id: string }>('POST', '/suppliers', admin, { name: `บจก. สยามวัสดุ A4 ${TAG}`, phone: '02-555-7788', creditTerms: 30 })).id;
  for (let i = 0; i < 30; i++) {
    const p = await api<{ id: string }>('POST', '/products', admin, {
      name: `ท่อพีวีซี ชั้น 13.5 ขนาด ${i + 1} นิ้ว ยาว 4 เมตร ${TAG}`, sku: `A4F${TAG}${String(i).padStart(2, '0')}`, unit: 'เส้น',
      costPrice: 50, basePrice: 120 + i, priceLevel1: 120 + i, stockQuantity: 500,
    });
    prods.push(p.id);
  }
  customerName = `บจก. เจริญกิจ A4 ${TAG}`;
  const customer = await api<{ id: string }>('POST', '/customers', admin, { type: 'COMPANY', name: customerName, companyName: customerName, phone: `08${TAG}11`, creditLimit: 900000, creditTerms: 30 });
  const shift = await api<{ shift?: { id: string }; id?: string }>('POST', '/shifts/open', admin, { startingCash: 500, terminalId: `a4f-${TAG}` });
  const shiftId = shift.shift?.id || shift.id!;
  const sale = (items: { productId: string; quantity: number; unitPrice: number; discountAmount?: number; discountType?: string; discountValue?: number }[], method = 'CASH') => {
    const total = items.reduce((s, i) => s + i.quantity * i.unitPrice - (i.discountAmount || 0), 0);
    return api<{ orderNumber: string }>('POST', '/orders/checkout', admin, {
      clientOrderId: `a4f-${TAG}-${Math.random()}`, shiftId, customerId: customer.id, items, payments: [{ method, amount: total }], totalAmount: total,
    });
  };
  // 1 line: 3 x 121 with 5 baht off EACH unit (stored per-unit discount, Task A)
  orders.one = (await sale([{ productId: prods[0], quantity: 3, unitPrice: 120, discountAmount: 15, discountType: 'baht', discountValue: 5 }])).orderNumber;
  orders.many = (await sale(prods.map((productId, i) => ({ productId, quantity: 1, unitPrice: 120 + i })))).orderNumber;
  await sale([{ productId: prods[1], quantity: 2, unitPrice: 121 }], 'CREDIT_DEBT');
  const po = (items: string[]) => api<{ poNumber: string }>('POST', '/purchase-orders', admin, {
    supplierId, status: 'ISSUED', items: items.map((productId, i) => ({ productId, quantity: i + 1, unitCost: 50 })),
  });
  pos.one = (await po(prods.slice(0, 1))).poNumber;
  pos.many = (await po(prods)).poNumber;
});

async function openOrder(page: Page, orderNumber: string) {
  await page.goto('/orders');
  await page.getByPlaceholder(/ค้นหาตามเลขออเดอร์/).fill(orderNumber);
  await page.getByText(orderNumber, { exact: true }).first().click();
  const detail = page.getByRole('dialog').filter({ hasText: orderNumber }).last();
  await expect(detail).toBeVisible();
  return detail;
}

async function receiptA4(page: Page, orderNumber: string) {
  const detail = await openOrder(page, orderNumber);
  await detail.getByRole('button', { name: /ใบเสร็จ.*\(A4\)/ }).first().click();
  const modal = page.getByTestId('receipt-a4-modal');
  await expect(modal).toBeVisible();
  return modal;
}

test('A4 receipt reprint: header / footer at the same place with 1 and 30 items, on every sheet; per-unit discount shown', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });

  // Task A: history detail + 80mm + A4 reprints show the stored per-unit discount
  const detail = await openOrder(page, orders.one);
  await expect(detail.getByTestId('history-line-discount')).toContainText('฿5.00/หน่วย');
  await expect(detail).toContainText('345.00');
  await detail.getByRole('button', { name: /พิมพ์สลิป 80mm/ }).click();
  const slip = page.getByRole('dialog').filter({ hasText: 'ตัวอย่างใบเสร็จรับเงิน' });
  await expect(slip).toContainText('฿5.00/หน่วย');
  await page.keyboard.press('Escape');
  await expect(slip).toBeHidden();

  const one = await receiptA4(page, orders.one);
  await expect(one).toContainText('฿5.00/หน่วย');
  const f1 = await frame(one);
  expect(f1.pages).toBe(1);
  await page.keyboard.press('Escape');
  await expect(one).toBeHidden();

  const many = await receiptA4(page, orders.many);
  const f30 = await frame(many);
  expect(f30.pages).toBeGreaterThanOrEqual(2);
  await expect(many.getByText('ยอดยกไป (Carried Forward)')).toHaveCount(f30.pages - 1);
  expectFixed(f1, f30, 'receipt A4');
  expect(await horizontalOverflow(page)).toEqual([]);
});

test('PO A4: header / footer at the same place with 1 and 30 items, on every sheet', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  const open = async (poNumber: string) => {
    await page.goto('/purchase-orders');
    const row = page.locator('table tbody tr', { hasText: poNumber }).first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.click();
    await page.getByRole('dialog').filter({ hasText: poNumber }).first().getByRole('button', { name: 'ดู/พิมพ์ PDF' }).click();
    const modal = page.getByTestId('po-pdf-modal');
    await expect(modal).toBeVisible();
    return modal;
  };
  const f1 = await frame(await open(pos.one));
  expect(f1.pages).toBe(1);
  const many = await open(pos.many);
  await expect(many.getByTestId('po-pdf-line-name')).toHaveCount(30);
  const f30 = await frame(many);
  expect(f30.pages).toBeGreaterThanOrEqual(2);
  expectFixed(f1, f30, 'PO A4');
});

test('Billing note A4: fixed bands and page label', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/debts');
  await page.getByTestId('open-billing-note-btn').click();
  const modal = page.getByTestId('billing-note-a4-modal');
  await expect(modal).toBeVisible();
  const select = modal.getByTestId('billing-note-customer-select');
  const option = select.locator('option', { hasText: customerName }).first();
  await expect(option).toBeAttached({ timeout: 20_000 });
  await select.selectOption((await option.getAttribute('value'))!);
  await expect(modal).toContainText(customerName);
  await expect(modal.getByTestId('billing-note-row')).toHaveCount(1);
  const f = await frame(modal);
  expect(f.pages).toBe(1);
  expectFixed(f, f, 'billing note A4');
});
