import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Owner 2026-12-21 (docs/quotation-save-feedback.md): "ตอนนี้กดบันทึกแล้วหน้าจอนิ่งเลย แบบดูไม่ออกว่าบันทึกแล้วหรือยัง
 * จริงๆน่าจะมีเด้งบอกหน่อยว่าบันทึกสำเร็จหรือไม่ ติดอะไร แล้วสำเร็จก็เด้งกลับไปหน้าหลักของใบเสนอราคารอ".
 * E2E_SHOTS=<dir> also saves the screens.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAME = `ลูกค้าบันทึก ${TAG}`;
const SHOTS = process.env.E2E_SHOTS || '';
let admin = '';
let qid = '';
let qno = '';

test.beforeAll(async () => {
  admin = await apiLogin(ADMIN);
  const p = await api<{ id: string }>('POST', '/products', admin, { name: `สินค้าใบเสนอ ${TAG}`, unit: 'ใบ', basePrice: 12, priceLevel1: 12 });
  const q = await api<{ id: string; quotationNo: string }>('POST', '/quotations', admin, { contactName: NAME, fulfillment: 'PICKUP', items: [{ productId: p.id, unitId: null, quantity: 2 }] });
  qid = q.id;
  qno = q.quotationNo;
});

async function openQuotation(page: Page, qty: string) {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/quotations');
  const row = page.getByTestId('quotation-row').filter({ hasText: NAME });
  await row.click();
  const ed = page.getByTestId('quotation-editor');
  await expect(ed).toBeVisible();
  await expect(ed.getByTestId('doc-cell-qty-0')).toHaveValue(qty);
  return ed;
}

test('saved: a green message says so, back to the list with the quotation picked out; "เปิดอีกครั้ง" opens it', async ({ page }) => {
  const ed = await openQuotation(page, '2');
  await ed.getByTestId('doc-cell-qty-0').fill('5');
  await ed.getByTestId('doc-save').click();
  const msg = page.getByText(`บันทึกใบเสนอราคา ${qno} แล้ว`, { exact: true });
  await expect(msg).toBeVisible();
  // at the top of the window, not under the footer's save button
  expect((await msg.boundingBox())!.y).toBeLessThan(150);
  if (SHOTS) {
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${SHOTS}/quotation-saved-message.png` });
  }
  await expect(ed).toBeHidden();
  const row = page.getByTestId('quotation-row').filter({ hasText: NAME });
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(row).toContainText('฿60.00');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/quotation-saved-${size.width}x${size.height}.png` });
  }
  expect((await api<{ items: { quantity: number }[] }>('GET', `/quotations/${qid}`, admin)).items[0].quantity).toBe(5);
  await page.getByRole('button', { name: 'เปิดอีกครั้ง' }).click();
  await expect(ed).toBeVisible();
  await expect(ed.getByTestId('doc-cell-qty-0')).toHaveValue('5');
});

test('not saved: a red message and a box say what is wrong; the editor stays with the changes', async ({ page }) => {
  const ed = await openQuotation(page, '5');
  // a check on this page: no customer name
  await ed.locator('#doc-contact-name').fill('');
  await page.keyboard.press('Control+s');
  await expect(page.getByText('บันทึกไม่สำเร็จ', { exact: true })).toBeVisible();
  await expect(ed.getByTestId('doc-save-error')).toHaveText(/ยังไม่ได้บันทึก: กรุณาใส่ชื่อลูกค้า/);
  await expect(ed.locator('#doc-contact-name')).toBeFocused();
  await ed.locator('#doc-contact-name').fill(NAME);

  // the server refuses (its reason is shown as it is)
  await page.route(`**/api/quotations/${qid}`, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ statusCode: 400, message: 'ใบเสนอราคานี้เปลี่ยนเป็นบิลสั่งของแล้ว แก้ไขไม่ได้' }) })
      : route.continue(),
  );
  await ed.getByTestId('doc-cell-qty-0').fill('7');
  await ed.getByTestId('doc-save').click();
  await expect(ed.getByTestId('doc-save-error')).toHaveText(/ยังไม่ได้บันทึก: ใบเสนอราคานี้เปลี่ยนเป็นบิลสั่งของแล้ว แก้ไขไม่ได้/);
  await expect(page.getByText('บันทึกไม่สำเร็จ', { exact: true })).toBeVisible();
  await expect(ed).toBeVisible();
  await expect(ed.getByTestId('doc-cell-qty-0')).toHaveValue('7');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    await expect(ed.getByTestId('doc-save')).toBeInViewport();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/quotation-error-${size.width}x${size.height}.png` });
  }
  expect((await api<{ items: { quantity: number }[] }>('GET', `/quotations/${qid}`, admin)).items[0].quantity).toBe(5);
});
