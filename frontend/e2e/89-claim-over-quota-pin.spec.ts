import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, scan, uiLogin, openLineTools } from './helpers';
import { horizontalOverflow, SIZES } from './layout';

/**
 * Claim above the customer's claim quota (owner 2026-12-23, docs/claim-over-quota-pin.md): "กรณี มีสิทธิ์ 2 ชิ้น
 * ... พอจะเคลม 3 ชิ้นกลับเคลมไม่ได้ ต้องการให้เมื่อไม่มีสิทธิ์ให้เด้งให้ใส่ PIN เพื่อยืนยัน" + the bug "ลองไม่ใส่สมาชิก
 * แล้วทำเคลมก่อน แล้วค่อยใส่สมาชิกทีหลังกลับทำได้". The claim window now takes any quantity up to the cart line and
 * warns; at payment the server asks a manager / owner PIN for every claimed unit the member's purchases do not
 * cover, whether the member was picked before or after the claim.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const ITEM = { name: `หลอดไฟ LED 9W เคลม-${TAG}`, barcode: `8858${TAG}01`, price: 89 };
const BOUGHT_TWO = { name: `คุณเคลม ซื้อสองชิ้น-${TAG}`, phone: `081${TAG}21` };
const BOUGHT_NONE = { name: `คุณเคลม ซื้อก่อนใช้โปรแกรม-${TAG}`, phone: `081${TAG}22` };

test.beforeAll(async () => {
  await apiLogin(CASHIER);
  const admin = await apiLogin(ADMIN);
  const p = await api<{ id: string }>('POST', '/products', admin, {
    name: ITEM.name, barcodes: [ITEM.barcode], unit: 'ชิ้น', basePrice: ITEM.price, priceLevel1: ITEM.price, priceLevel2: ITEM.price,
    priceLevel3: ITEM.price, priceLevel4: 0, priceLevel5: 0, costPrice: 50,
  });
  await api('POST', '/inventory/adjust', admin, { productId: p.id, type: 'ADD', amount: 200, reason: 'ปรับยอดเริ่มต้น' });
  const two = await api<{ id: string }>('POST', '/customers', admin, { name: BOUGHT_TWO.name, phone: BOUGHT_TWO.phone, type: 'INDIVIDUAL', priceLevel: 1 });
  await api('POST', '/customers', admin, { name: BOUGHT_NONE.name, phone: BOUGHT_NONE.phone, type: 'INDIVIDUAL', priceLevel: 1 });
  // the member bought 2 with this program (an owner sale: no approval)
  const shift = await api<{ shift: { id: string } }>('POST', '/shifts/open', admin, { startingCash: 0, terminalId: `e2e-claim-${TAG}` });
  await api('POST', '/orders/checkout', admin, {
    clientOrderId: randomUUID(), shiftId: shift.shift.id, customerId: two.id,
    items: [{ productId: p.id, quantity: 2, unitPrice: ITEM.price }], payments: [{ method: 'CASH', amount: ITEM.price * 2 }],
  });
  await api('POST', `/shifts/${shift.shift.id}/close`, admin, { actualCash: ITEM.price * 2 });
});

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
  await page.waitForTimeout(300);
  return { ctx, page };
}

const cartQty = (page: Page) =>
  page.evaluate((name) => {
    const items = JSON.parse(localStorage.getItem('purim-pos-cart') || '{"state":{"items":[]}}').state.items as { name: string; quantity: number }[];
    return items.find((i) => i.name === name)?.quantity ?? 0;
  }, ITEM.name);

async function pickMember(page: Page, m: { name: string; phone: string }) {
  await page.keyboard.press('Control+m');
  const dlg = page.getByRole('dialog').filter({ hasText: 'เลือกลูกค้า' });
  const search = dlg.getByPlaceholder(/ค้นหาชื่อ/);
  await expect(search).toBeFocused();
  await search.fill(m.phone);
  await expect(dlg.getByText(m.name)).toBeVisible();
  await search.press('Enter');
  await expect(dlg).toBeHidden();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('purim-pos-cart') || '{}').state?.customerName ?? null)).toBe(m.name);
}

function claimDialog(page: Page) {
  return page.getByRole('dialog').filter({ hasText: 'บันทึกสินค้าเคลม' });
}

async function payCashAndApprove(page: Page, reason: RegExp) {
  await page.keyboard.press('F12');
  const pay = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await expect(pay).toBeVisible();
  const cashCard = pay.getByRole('button', { name: /เงินสด \(Cash\)/ });
  await cashCard.focus();
  await page.keyboard.press('Enter');
  const cash = page.locator('#pos-cash-received');
  await cash.fill('1000');
  await cash.press('Enter');
  // the manager PIN pops up with the claim reason
  const appr = page.getByTestId('approval-pin-dialog');
  await expect(appr).toBeVisible();
  await expect(appr).toContainText(reason);
  const pin = appr.getByLabel('PIN ผู้อนุมัติ');
  await expect(pin).toBeFocused();
  // a person's speed: keys 5 ms apart + Enter are a barcode scanner and are not typed into the PIN
  for (const d of ADMIN.pin) {
    await page.keyboard.press(`Digit${d}`);
    await page.waitForTimeout(120);
  }
  await expect(pin).toHaveValue(ADMIN.pin);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').filter({ hasText: 'ชำระเงินสำเร็จ!' })).toBeVisible();
}

test('member with 2 left claims 3: the window allows it with a warning, payment asks a manager PIN', async ({ browser }) => {
  const { ctx, page } = await posPage(browser);
  await pickMember(page, BOUGHT_TWO);
  // 4 in the cart (one is paid, so the bill goes through the cash payment)
  for (let i = 0; i < 4; i++) await scan(page, ITEM.barcode);
  await expect.poll(() => cartQty(page)).toBe(4);

  await openLineTools(page);
  await page.getByRole('button', { name: 'เคลม', exact: true }).first().click();
  const claim = claimDialog(page);
  await expect(claim).toContainText('มีสิทธิ์เคลมคงเหลือ 2');
  const qty = claim.getByLabel('จำนวนที่เคลม');
  await expect(qty).toBeFocused();
  await qty.fill('3');
  // was refused ("เกินโควตาสิทธิคงเหลือ"); now kept, with the PIN warning
  await expect(qty).toHaveValue('3');
  await expect(claim.getByTestId('claim-over-quota')).toContainText('เคลมเกินสิทธิ์ 1');
  await expect(claim.getByTestId('claim-over-quota')).toContainText('ต้องให้ผู้จัดการ/เจ้าของใส่ PIN');
  for (const s of SIZES) {
    await page.setViewportSize(s);
    expect(await horizontalOverflow(page), `${s.width}x${s.height}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await qty.press('Enter');
  await expect(claim).toBeHidden();

  await payCashAndApprove(page, /เกินสิทธิ์เคลมที่เหลือ 2/);
  await ctx.close();
});

test('claim first without a member, member picked afterwards: still checked at payment (bug)', async ({ browser }) => {
  const { ctx, page } = await posPage(browser);
  await scan(page, ITEM.barcode);
  await scan(page, ITEM.barcode);
  await expect.poll(() => cartQty(page)).toBe(2);
  await openLineTools(page);
  await page.getByRole('button', { name: 'เคลม', exact: true }).first().click();
  const claim = claimDialog(page);
  const qty = claim.getByLabel('จำนวนที่เคลม');
  await qty.fill('1');
  await expect(claim.getByTestId('claim-over-quota')).toContainText('ยังไม่ได้เลือกสมาชิก');
  await qty.press('Enter');
  await expect(claim).toBeHidden();

  // the member (bought before the program: nothing in the system) is picked after the claim
  await pickMember(page, BOUGHT_NONE);
  await payCashAndApprove(page, /ไม่มีสิทธิ์เคลมสินค้านี้/);
  await ctx.close();
});
