import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, cartItems, scan, uiLogin, openCartTools } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Owner 2026-12-11 (docs/quotations-and-picking-check.md):
 * - ค่าส่ง button (F7) on the POS: member's fee by default (editable), member without a fee sets it first, no member
 *   types it; the fee line stays where it was put (item 5: it used to jump to the first line);
 * - เช็คของ (F6 / button, and in the order window): scans count against the bill, a wrong product pops the alert with
 *   "ใช้แทน" (choose the line; new product's price) and "ดูรูป" (choose the line), Esc closes; tick boxes;
 * - ใบเสนอราคา -> บิลสั่งของ (separate menus, works like LINE orders);
 * - red debtor bubble on the back-office menu.
 */
test.describe.configure({ mode: 'serial' });

const TAG = Date.now().toString(36).slice(-5);
const num = String(Date.now()).slice(-6);
const P = [
  { name: `ของเช็ค A ${TAG}`, barcode: `77100${num}1`, price: 20 },
  { name: `ของเช็ค B ${TAG}`, barcode: `77100${num}2`, price: 30 },
  { name: `ของแทน C ${TAG}`, barcode: `77100${num}3`, price: 45 },
];
const WITH_FEE = { name: `สมาชิกค่าส่ง ${TAG}`, phone: `091${num}1`.slice(0, 10), fee: 60 };
const NO_FEE = { name: `สมาชิกยังไม่ตั้งค่าส่ง ${TAG}`, phone: `092${num}2`.slice(0, 10) };
let A = '';
const ids: Record<string, string> = {};

test.beforeAll(async () => {
  A = await apiLogin(ADMIN);
  await apiLogin(CASHIER);
  for (const [i, p] of P.entries()) {
    const r = await api<{ id: string }>('POST', '/products', A, { name: p.name, barcodes: [p.barcode], unit: 'ชิ้น', basePrice: p.price, priceLevel1: p.price, costPrice: 1 });
    await api('POST', '/inventory/adjust', A, { productId: r.id, type: 'ADD', amount: 50, reason: 'e2e เช็คของ' });
    ids[`p${i}`] = r.id;
  }
  ids.withFee = (await api<{ id: string }>('POST', '/customers', A, { name: WITH_FEE.name, phone: WITH_FEE.phone, deliveryFee: WITH_FEE.fee })).id;
  ids.noFee = (await api<{ id: string }>('POST', '/customers', A, { name: NO_FEE.name, phone: NO_FEE.phone })).id;
  // one debtor for the menu bubble
  const shift = (await api<{ shift: { id: string } }>('POST', '/shifts/open', A, { startingCash: 0, terminalId: `pw-qt-${TAG}` })).shift;
  await api('POST', '/orders/checkout', A, {
    clientOrderId: randomUUID(), shiftId: shift.id, customerId: ids.noFee,
    items: [{ productId: ids.p0, quantity: 1, unitPrice: 20 }], payments: [{ method: 'CREDIT_DEBT', amount: 20 }],
  });
  await api('POST', `/shifts/${shift.id}/close`, A, { actualCash: 0 });
});

async function ensureShift(page: Page) {
  const dlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await dlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor();
  if (await dlg.isVisible()) {
    await dlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true }).fill('500');
    await dlg.getByRole('button', { name: 'ตกลง' }).click();
    await expect(dlg).toBeHidden();
  }
}

async function openPos(page: Page, mode: 'list_view' | 'touch_screen') {
  await page.addInitScript((m) => localStorage.setItem('pos_screen_mode', m), mode);
  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  await page.reload();
  await ensureShift(page);
}

async function pickMember(page: Page, phone: string, name: string) {
  await page.keyboard.press('Control+m');
  const picker = page.getByTestId('pos-member-picker');
  await picker.getByPlaceholder(/ค้นหาชื่อ/).pressSequentially(phone, { delay: 90 });
  await expect(picker.getByText(name)).toBeVisible();
  await picker.getByPlaceholder(/ค้นหาชื่อ/).press('Enter');
  await expect(picker).toBeHidden();
}

const names = async (page: Page) => (await cartItems(page)).map((i) => i.name);
const lineOf = async (page: Page, name: string) => (await cartItems(page) as unknown as Array<{ name: string; originalPrice: number; customPrice: number | null }>).find((i) => i.name === name);

test('POS ค่าส่ง (F7 / button): typed for a walk-in bill, stays the last line when more goods are added', async ({ page }) => {
  await openPos(page, 'list_view');
  await scan(page, P[0].barcode);
  await scan(page, P[1].barcode);
  await expect.poll(() => names(page)).toEqual([P[0].name, P[1].name]);

  await page.keyboard.press('F7');
  const dlg = page.getByTestId('delivery-fee-dialog');
  await expect(dlg).toBeVisible();
  await expect(page.getByTestId('delivery-fee-hint')).toContainText('ลูกค้าทั่วไป');
  await expect(dlg.locator('#pos-delivery-fee')).toBeFocused();
  await dlg.locator('#pos-delivery-fee').fill('45');
  await page.keyboard.press('Enter');
  await expect(dlg).toBeHidden();
  await expect.poll(() => names(page)).toEqual([P[0].name, P[1].name, 'ค่าส่ง']);

  // more goods after the fee: the fee line keeps its place (owner item 5)
  await scan(page, P[2].barcode);
  await scan(page, P[0].barcode);
  await expect.poll(() => names(page)).toEqual([P[0].name, P[1].name, 'ค่าส่ง', P[2].name]);
  expect((await lineOf(page, 'ค่าส่ง'))?.originalPrice).toBe(45);

  // the button opens the same window with the bill's fee; 0 / เอาค่าส่งออก removes it
  await openCartTools(page);
  await page.getByTestId('pos-delivery-fee-btn').click();
  await expect(dlg.locator('#pos-delivery-fee')).toHaveValue('45');
  await dlg.getByRole('button', { name: 'เอาค่าส่งออก' }).click();
  await expect.poll(() => names(page)).toEqual([P[0].name, P[1].name, P[2].name]);
});

test('POS ค่าส่ง: member fee is the default (editable); a member without a fee sets it first', async ({ page }) => {
  await openPos(page, 'list_view');
  await scan(page, P[0].barcode);
  await pickMember(page, WITH_FEE.phone, WITH_FEE.name);
  await page.keyboard.press('F7');
  const dlg = page.getByTestId('delivery-fee-dialog');
  await expect(page.getByTestId('delivery-fee-hint')).toContainText(`ค่าส่งของ ${WITH_FEE.name}`);
  await expect(dlg.locator('#pos-delivery-fee')).toHaveValue(String(WITH_FEE.fee));
  await dlg.locator('#pos-delivery-fee').fill('75');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await lineOf(page, 'ค่าส่ง'))?.originalPrice).toBe(75);
  // this bill only: the member keeps 60
  const m1 = await api<{ profile?: { deliveryFee?: number | null } }>('GET', `/customers/${ids.withFee}`, A);
  expect(Number(m1.profile?.deliveryFee)).toBe(WITH_FEE.fee);

  await page.keyboard.press('Control+e');
  await scan(page, P[1].barcode);
  await pickMember(page, NO_FEE.phone, NO_FEE.name);
  await page.keyboard.press('F7');
  await expect(dlg.getByRole('heading', { name: 'ตั้งค่าส่งของสมาชิก' })).toBeVisible();
  await expect(dlg.locator('#pos-delivery-fee')).toHaveValue('');
  await dlg.locator('#pos-delivery-fee').fill('35');
  await page.getByTestId('delivery-fee-save').click();
  await expect(dlg).toBeHidden();
  await expect.poll(async () => (await lineOf(page, 'ค่าส่ง'))?.originalPrice).toBe(35);
  await expect.poll(async () => Number((await api<{ profile?: { deliveryFee?: number | null } }>('GET', `/customers/${ids.noFee}`, A)).profile?.deliveryFee)).toBe(35);
});

test('POS เช็คของ (F6): scanner scans count, wrong product -> ใช้แทน (new price) / ดูรูป, tick, Esc', async ({ page }) => {
  await openPos(page, 'list_view');
  await scan(page, P[0].barcode);
  await scan(page, P[0].barcode);
  await scan(page, P[1].barcode);
  await expect.poll(() => names(page)).toEqual([P[0].name, P[1].name]);

  await page.keyboard.press('F6');
  const dlg = page.getByTestId('picking-check-dialog');
  await expect(dlg).toBeVisible();
  await expect(page.getByTestId('picking-check-scan')).toBeFocused();
  await expect(page.getByTestId('picking-check-progress')).toHaveText('ครบ 0/2 รายการ');

  // a real scanner types into the focused check box (fast keys + Enter): counted here, never added to the cart
  for (let i = 0; i < 2; i++) {
    await page.keyboard.type(P[0].barcode, { delay: 5 });
    await page.keyboard.press('Enter');
  }
  await expect(page.getByTestId('picking-check-scan')).toHaveValue('');
  await expect(page.getByTestId('picking-check-progress')).toHaveText('ครบ 1/2 รายการ');
  expect((await cartItems(page)).map((i) => i.quantity)).toEqual([2, 1]);

  // typed by hand + Enter
  await page.getByTestId('picking-check-scan').fill(P[2].barcode);
  await page.getByTestId('picking-check-scan').press('Enter');
  const alert = page.getByTestId('picking-check-mismatch');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(P[2].name);
  await page.keyboard.press('1');
  await expect(page.getByTestId('picking-check-choose-line')).toHaveCount(2);
  await page.keyboard.press('2'); // line 2 = ของเช็ค B
  await expect(alert).toBeHidden();
  await expect.poll(() => names(page)).toEqual([P[0].name, P[2].name]);
  expect((await lineOf(page, P[2].name))?.originalPrice).toBe(P[2].price);
  await expect(page.getByTestId('picking-check-progress')).toHaveText('ครบ 2/2 รายการ');
  // every line ครบ: ticked by themselves, a big "จัดของครบแล้ว" in the middle with fireworks (owner 2026-12-15)
  await expect(page.getByTestId('picking-check-tick').nth(0)).toBeChecked();
  await expect(page.getByTestId('picking-check-tick').nth(1)).toBeChecked();
  await expect(page.getByTestId('picking-check-complete')).toBeVisible();
  await expect(page.getByTestId('picking-check-complete')).toContainText('จัดของครบแล้ว');
  await expect(page.getByTestId('picking-check-fireworks')).toBeAttached();
  await expect(page.getByTestId('picking-check-scan')).toBeFocused(); // scanning goes on
  // one more than the bill: a red notice in the middle; Esc closes only the notice
  // A person cannot choose with "2" and pull the scanner trigger within a quarter second: without this pause the
  // POS burst detector may bridge the typed "1", "2" into the next code (SCAN_BRIDGE_MAX_GAP_MS = 250).
  await page.waitForTimeout(300);
  await page.keyboard.type(P[0].barcode, { delay: 5 });
  await page.keyboard.press('Enter');
  const over = page.getByTestId('picking-check-over');
  await expect(over).toBeVisible();
  await expect(over).toContainText('เกินมา 1');
  await expect(page.getByTestId('picking-check-complete')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(over).toBeHidden();
  await expect(dlg).toBeVisible();

  // ดูรูป: choose a line, its photo window; Esc back to the check
  await page.getByTestId('picking-check-scan').fill(P[1].barcode);
  await page.getByTestId('picking-check-scan').press('Enter');
  await expect(alert).toBeVisible();
  await alert.getByTestId('picking-check-opt-photo').click();
  await page.getByTestId('picking-check-choose-line').first().click();
  const photo = page.getByTestId('picking-check-photo');
  await expect(photo).toContainText(P[0].name);
  await page.keyboard.press('Escape');
  await expect(photo).toBeHidden();
  await expect(dlg).toBeVisible();

  // the alert's Esc only closes the alert
  await page.getByTestId('picking-check-scan').fill(P[1].barcode);
  await page.getByTestId('picking-check-scan').press('Enter');
  await expect(alert).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(alert).toBeHidden();
  await expect(dlg).toBeVisible();

  // tick by hand
  await page.getByTestId('picking-check-tick').first().click();
  await expect(page.getByTestId('picking-check-line').first()).toHaveAttribute('data-done', 'true');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(200);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
  }
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  // after the check, scans go to the cart again
  await scan(page, P[1].barcode);
  await expect.poll(() => names(page)).toEqual([P[0].name, P[2].name, P[1].name]);
});

for (const mode of ['list_view', 'touch_screen'] as const) {
  test(`${mode}: เช็คของ + ค่าส่ง buttons, no sideways scroll at the 3 sizes`, async ({ page }) => {
    await openPos(page, mode);
    await scan(page, P[0].barcode);
    await openCartTools(page);
    await expect(page.getByTestId('pos-picking-check-btn')).toBeEnabled();
    await expect(page.getByTestId('pos-delivery-fee-btn')).toBeVisible();
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.waitForTimeout(250);
      expect(await horizontalOverflow(page), `${mode} ${size.width}x${size.height}`).toEqual([]);
      // the new buttons' own areas (the cart rows' small icon buttons are older and not part of this change)
      expect(await spacingIssues(page, mode === 'list_view' ? '[data-testid="pos-list-action-bar"]' : '#pos-cart > div'), `${mode} ${size.width}x${size.height}`).toEqual([]);
    }
    await page.getByTestId('pos-picking-check-btn').click();
    await expect(page.getByTestId('picking-check-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('picking-check-dialog')).toBeHidden();
  });
}

test('agreed line discount of a บิลสั่งของ: carried to the POS and not the cashier\'s own discount (no approval)', async () => {
  const order = await api<{ id: string; orderNo: string }>('POST', '/online-shop/backoffice-orders', A, {
    customerId: null, contactName: `ลดตามบิล ${TAG}`, contactPhone: '', address: '', fulfillment: 'PICKUP', deliveryFee: 0, note: '',
    items: [{ productId: ids.p2, unitId: null, quantity: 2, unitPrice: 45, discountType: 'percent', discountValue: 50 }],
  });
  // invalid discounts are refused
  await expect(api('POST', '/online-shop/backoffice-orders', A, {
    customerId: null, contactName: 'x', fulfillment: 'PICKUP', deliveryFee: 0,
    items: [{ productId: ids.p2, unitId: null, quantity: 1, unitPrice: 45, discountType: 'baht', discountValue: 46 }],
  })).rejects.toThrow(/ส่วนลดต่อหน่วยมากกว่าราคาต่อหน่วย/);
  const pos = await api<{ lines: { productId: string; quantity: number; unitPrice: number; unitId: string | null; unitName: string; factor: number; discountType: string | null; discountValue: number | null }[] }>(
    'POST', `/online-shop/orders/${order.id}/pos`, A, { terminalId: `pw-qtd-${TAG}` });
  expect(pos.lines.map((l) => [l.quantity, l.unitPrice, l.discountType, l.discountValue])).toEqual([[2, 45, 'percent', 50]]);
  // 50 % is far above a cashier's limit (10 %), but it was agreed on the order: paid without a manager
  const C = await apiLogin(CASHIER);
  let shift = (await api<{ shift?: { id: string } } | null>('GET', `/shifts/current?terminalId=pw-qtd-${TAG}`, C))?.shift;
  if (!shift) shift = (await api<{ shift: { id: string } }>('POST', '/shifts/open', C, { startingCash: 0, terminalId: `pw-qtd-${TAG}` })).shift;
  const paid = await api<{ totalAmount: number | string }>('POST', '/orders/checkout', C, {
    clientOrderId: randomUUID(), shiftId: shift.id, onlineOrderId: order.id,
    items: pos.lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, unitId: l.unitId, unitName: l.unitName, conversionFactor: l.factor, discountType: 'percent', discountValue: 50, discountAmount: 45 })),
    payments: [{ method: 'CASH', amount: 45 }],
  });
  expect(Number(paid.totalAmount)).toBe(45);
  // the same 50 % on a walk-in bill still needs the manager
  await expect(api('POST', '/orders/checkout', C, {
    clientOrderId: randomUUID(), shiftId: shift.id,
    items: [{ productId: ids.p2, quantity: 2, unitPrice: 45, discountType: 'percent', discountValue: 50, discountAmount: 45 }],
    payments: [{ method: 'CASH', amount: 45 }],
  })).rejects.toThrow(/อนุมัติ/);
  await api('POST', `/shifts/${shift.id}/close`, C, { actualCash: 45 });
});

test('บิลสั่งของ: full-page editor like the PO screen, keys, line discount, no sideways scroll', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/customer-orders');
  await page.getByTestId('new-backoffice-order').click();
  const ed = page.getByTestId('backoffice-order-editor');
  await expect(ed).toBeVisible();
  // the editor takes the main area (the list is gone until Esc / กลับ)
  await expect(page.getByTestId('new-backoffice-order')).toHaveCount(0);
  await expect(ed.locator('#doc-contact-name')).toBeFocused();
  await ed.locator('#doc-contact-name').fill(`ลูกค้าบิล ${TAG}`);
  await page.keyboard.press('F2');
  await expect(ed.getByTestId('doc-cell-code-0')).toBeFocused();
  await ed.getByTestId('doc-cell-code-0').fill(P[0].barcode);
  await page.keyboard.press('Enter');
  await expect(ed.getByTestId('doc-cell-qty-0')).toBeFocused();
  await ed.getByTestId('doc-cell-qty-0').fill('2');
  // F4 = ร้านไปส่ง: the cursor goes to ค่าส่ง -> ที่อยู่ -> back to the grid
  await page.keyboard.press('F4');
  await expect(ed.locator('#doc-fee')).toBeFocused();
  await ed.locator('#doc-fee').fill('40');
  await page.keyboard.press('Enter');
  await expect(ed.locator('#doc-address')).toBeFocused();
  await ed.locator('#doc-address').fill('ที่อยู่ทดสอบ');
  await page.keyboard.press('Enter');
  await expect(ed.getByTestId('doc-cell-code-1')).toBeFocused();
  // 2 baht off each unit: 2 x (20 - 2) + 40
  await ed.getByTestId('doc-cell-discount-0').fill('2');
  await expect(ed.getByTestId('doc-total')).toContainText('76.00');
  await expect(ed.getByTestId('doc-cell-total-0')).toContainText('ลด ฿4.00');
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(250);
    expect(await horizontalOverflow(page), `${size.width}x${size.height}`).toEqual([]);
    expect(await spacingIssues(page, '[data-testid="doc-header"]'), `header ${size.width}x${size.height}`).toEqual([]);
    expect(await spacingIssues(page, '[data-testid="doc-footer"]'), `footer ${size.width}x${size.height}`).toEqual([]);
  }
  // Esc with unsaved changes asks first; Esc again stays in the editor
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  // the second Esc belongs to the question: wait until it has the keyboard (CI pressed it while it was still opening)
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="confirm-dialog"]'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('confirm-dialog')).toBeHidden();
  await expect(ed).toBeVisible();
  await page.keyboard.press('Control+s');
  const order = page.getByRole('dialog').filter({ has: page.getByTestId('step-actions') });
  await expect(order).toContainText(/SO/);
  await expect(order.getByTestId('order-line-discount')).toHaveText('2');
  await expect(order).toContainText('76.00');
});

test('ใบเสนอราคา -> บิลสั่งของ -> เช็คของ in the order window; debtor bubble on the menu', async ({ page }) => {
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/quotations');
  await page.getByTestId('new-quotation').click();
  const ed = page.getByTestId('quotation-editor');
  await expect(ed).toBeVisible();
  // full-page editor like the PO screen, keyboard only: name -> phone -> the grid
  await expect(ed.locator('#doc-contact-name')).toBeFocused();
  await ed.locator('#doc-contact-name').fill(`ลูกค้าเสนอราคา ${TAG}`);
  await page.keyboard.press('Enter');
  await expect(ed.locator('#doc-contact-phone')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(ed.getByTestId('doc-cell-code-0')).toBeFocused();
  // an exact barcode picks the product -> qty -> unit -> price -> discount -> next row
  await ed.getByTestId('doc-cell-code-0').fill(P[0].barcode);
  await page.keyboard.press('Enter');
  await expect(ed.getByTestId('doc-cell-qty-0')).toBeFocused();
  await ed.getByTestId('doc-cell-qty-0').fill('3');
  for (let k = 0; k < 4; k++) await page.keyboard.press('Enter');
  await expect(ed.getByTestId('doc-cell-code-1')).toBeFocused();
  // any other text opens the PO grid's product search (Enter picks)
  await ed.getByTestId('doc-cell-code-1').fill(P[1].name);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('po-search-dialog')).toBeVisible();
  await expect(page.getByTestId('po-search-option').first()).toContainText(P[1].name);
  await expect(page.getByTestId('search-sell-price').first()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(ed.getByTestId('doc-cell-qty-1')).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(ed.getByTestId('doc-cell-price-1')).toBeFocused();
  await ed.getByTestId('doc-cell-price-1').fill('28');
  await page.keyboard.press('Enter');
  // the line discount: 10% of the line
  await expect(ed.getByTestId('doc-cell-discount-1')).toBeFocused();
  await ed.getByTestId('doc-cell-discount-1').fill('10%');
  await page.keyboard.press('Enter');
  await expect(ed.getByTestId('doc-cell-code-2')).toBeFocused();
  await expect(ed.getByTestId('doc-line')).toHaveCount(2);
  await expect(ed.getByTestId('doc-discount-total')).toContainText('2.80');
  await expect(ed.getByTestId('doc-total')).toContainText('85.20');
  await page.keyboard.press('Control+s');
  // saved: a message says so and the page goes back to the list with the new quotation picked out (owner 2026-12-21)
  await expect(page.getByText(/^สร้างใบเสนอราคา QT\d{4}-\d{4} แล้ว$/)).toBeVisible();
  await expect(ed).toBeHidden();
  const row = page.getByTestId('quotation-row').filter({ hasText: `ลูกค้าเสนอราคา ${TAG}` });
  await expect(row).toBeFocused();
  await expect(row).toContainText('รออนุมัติ');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('quotation-status')).toContainText('รออนุมัติ');
  const qt = await ed.getByRole('heading').first().textContent();
  expect(qt).toMatch(/ใบเสนอราคา QT/);

  await page.getByTestId('quotation-print-open').click();
  await expect(page.getByTestId('quotation-a4-page')).toHaveCount(1);
  await expect(page.getByTestId('quotation-a4-page')).toContainText('ใบเสนอราคา');
  await page.keyboard.press('Escape');

  await page.getByTestId('quotation-convert').click();
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'เปลี่ยนเป็นบิลสั่งของ' }).click();
  await expect(page).toHaveURL(/\/customer-orders\?id=/);
  const order = page.getByRole('dialog').filter({ has: page.getByTestId('step-actions') });
  await expect(order).toContainText(/SO/);
  await expect(order).toContainText('จากใบเสนอราคา QT');
  await expect(order).not.toContainText('LINE:');

  // a fresh page (no product catalogue in memory yet): the check loads it for its scans
  await page.reload();
  await expect(order).toContainText(/SO/);
  await page.getByTestId('order-picking-check').click();
  const dlg = page.getByTestId('picking-check-dialog');
  await expect(dlg).toBeVisible();
  await page.getByTestId('picking-check-scan').fill(P[1].barcode);
  await page.getByTestId('picking-check-scan').press('Enter');
  await expect(page.getByTestId('picking-check-progress')).toHaveText('ครบ 1/2 รายการ');
  // substitute in an order: saved on the order at the new product's price
  await page.getByTestId('picking-check-scan').fill(P[2].barcode);
  await page.getByTestId('picking-check-scan').press('Enter');
  await page.getByTestId('picking-check-opt-substitute').click();
  await page.getByTestId('picking-check-choose-line').first().click();
  await expect(page.getByTestId('picking-check-mismatch')).toBeHidden();
  await expect(page.getByTestId('picking-check-progress')).toHaveText('ครบ 1/2 รายการ');
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await expect(order).toContainText(P[2].name);
  const id = new URL(page.url()).searchParams.get('id')!;
  const saved = await api<{ items: { name: string; quantity: number; unitPrice: number; discountType: string | null; discountValue: number | null; total: number }[] }>('GET', `/online-shop/orders/${id}`, A);
  expect(saved.items.map((i) => [i.name, i.quantity, i.unitPrice])).toEqual([[P[2].name, 3, P[2].price], [P[1].name, 1, 28]]);
  // the quotation's line discount came along (and stayed when the other line was replaced)
  expect(saved.items.map((i) => [i.discountType, i.discountValue, i.total])).toEqual([[null, null, 3 * P[2].price], ['percent', 10, 25.2]]);
  await expect(order.getByTestId('order-line-discount').last()).toHaveText('10%');

  // the quotation is CONVERTED and read only
  await page.keyboard.press('Escape');
  await page.goto('/quotations');
  await page.getByRole('button', { name: 'เปลี่ยนเป็นบิลแล้ว' }).click();
  await expect(page.getByTestId('quotation-row').first()).toContainText('เปลี่ยนเป็นบิลสั่งของแล้ว');

  // LINE orders page does not list back-office orders
  const line = await api<{ data: { orderNo: string }[] }>('GET', '/online-shop/orders?status=all&source=LINE&limit=100', A);
  expect(line.data.some((o) => o.orderNo.startsWith('SO'))).toBe(false);

  // debtor bubble = customers who owe money
  const sum = await api<{ customerCount: number }>('GET', '/debts/credit-summary', A);
  expect(sum.customerCount).toBeGreaterThan(0);
  // /customers is in the งานขาย group: the group is open, the bubble sits on ลูกหนี้
  await page.goto('/customers');
  await expect(page.getByTestId('debts-badge').first()).toHaveText(String(sum.customerCount));
  // one menu item (the sidebar must fit 1366x768), two tabs; the item is current on both pages
  for (const path of ['/quotations', '/customer-orders']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('order-doc-tabs').getByRole('link', { name: path === '/quotations' ? 'ใบเสนอราคา' : 'บิลสั่งของ (คีย์หลังบ้าน)' })).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#backoffice-sidebar').getByRole('link', { name: 'ใบเสนอราคา & บิลสั่งของ' })).toHaveAttribute('aria-current', 'page');
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.waitForTimeout(200);
      expect(await horizontalOverflow(page), `${path} ${size.width}x${size.height}`).toEqual([]);
    }
  }
});
