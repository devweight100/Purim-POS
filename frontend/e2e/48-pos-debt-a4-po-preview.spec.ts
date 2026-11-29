import { expect, test, type Page } from '@playwright/test';
import { ADMIN, CASHIER } from './env';
import { api, apiLogin, scan, uiLogin } from './helpers';
import { horizontalOverflow, SIZES, spacingIssues } from './layout';

/**
 * Round 2 owner requests (docs/pos-debt-a4-po-preview.md):
 * 1. Ctrl+M on POS (both touch_screen and list_view, even when key repeats) opens the member picker and keeps it open.
 * 2. POS "ลูกหนี้" button with Facebook-style red debtor count badge + "ดูบิลพัก / พักบิล" held-bill badge.
 *    Collecting full payment from a debtor on POS opens the debt receipt with "ใบเสร็จ A4" and decrements the badge.
 * 3. A4 Receipt ("ใบเสร็จ A4") on payment success, POS history, and debt receipts + A4 Billing Note ("เอกสารวางบิล A4")
 *    in both Multi-bill Customer Summary and Single-bill Itemized formats.
 * 4. Purchase Order A4 preview (`PurchaseOrderPdfModal`) paginates across explicit 210mm x 297mm `.a4-page` sheets
 *    with zero horizontal overflow and non-overlapping header buttons.
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-6);
const SUP_NAME = `บจก. สยามวัสดุอุตสาหกรรม ${TAG}`;
const CUST_A = `บจก. เจริญกิจการช่าง ${TAG}`;
const CUST_B = `ช่างสมหมาย รับเหมา ${TAG}`;

let adminToken = '';
let cashierToken = '';
let supId = '';
let custAId = '';
let custBId = '';
let poNumber = '';
const prodIds: string[] = [];

async function ensureShift(page: Page) {
  const shiftDlg = page.getByRole('dialog').filter({ hasText: 'ระบุเงินในลิ้นชัก' });
  await shiftDlg.or(page.getByRole('button', { name: 'ปิดกะ', exact: true })).first().waitFor({ timeout: 20_000 });
  if (await shiftDlg.isVisible()) {
    const reuse = shiftDlg.getByRole('button', { name: 'ใช้กะนี้ต่อที่เครื่องนี้' }).first();
    if (await reuse.isVisible()) {
      await reuse.click();
    } else {
      const total = shiftDlg.getByLabel('ยอดเงินรวมในลิ้นชัก', { exact: true });
      await total.fill('500');
      await total.press('Enter');
    }
    await expect(shiftDlg).toBeHidden();
  }
}

test.beforeAll(async () => {
  adminToken = await apiLogin(ADMIN);
  cashierToken = await apiLogin(CASHIER);

  supId = (
    await api<{ id: string }>('POST', '/suppliers', adminToken, {
      name: SUP_NAME,
      contactName: 'คุณวิชัย ฝ่ายขาย',
      phone: '02-555-7788',
      address: '99/18 ถนนพหลโยธิน เขตจตุจักร กรุงเทพฯ 10900',
      creditTerms: 30,
    })
  ).id;

  const createdProds: Array<{ id: string; packagingUnits?: Array<{ id: string }> }> = [];
  for (let i = 1; i <= 15; i++) {
    const p = await api<{ id: string; packagingUnits?: Array<{ id: string }> }>('POST', '/products', adminToken, {
      name: `ท่อพีวีซี ชั้น 13.5 ขนาด ${i} นิ้ว ยาว 4 เมตร รุ่นอุตสาหกรรม ${TAG}`,
      sku: `88577${TAG}${String(i).padStart(2, '0')}`,
      barcodes: [`88588${TAG}${String(i).padStart(2, '0')}`],
      unit: 'เส้น',
      costPrice: 100 + i * 10,
      basePrice: 150 + i * 15,
      priceLevel1: 150 + i * 15,
      packagingUnits: [
        {
          name: 'มัด',
          qtyPerPrev: 10,
          priceLevel1: (150 + i * 15) * 9.5,
          barcode: `88599${TAG}${String(i).padStart(2, '0')}`,
        },
      ],
      supplierEntries: [
        {
          supplierId: supId,
          unitCost: 100 + i * 10,
          supplierProductName: `PVC-IND-${i}IN-4M-${TAG}`,
          supplierSku: `SCG-CODE-${String(i).padStart(3, '0')}-${TAG}`,
        },
      ],
    });
    await api('POST', '/inventory/adjust', adminToken, {
      productId: p.id,
      type: 'ADD',
      amount: 100,
      reason: 'สต็อกเริ่มต้นทดสอบ',
    });
    prodIds.push(p.id);
    createdProds.push(p);
  }

  custAId = (
    await api<{ id: string }>('POST', '/customers', adminToken, {
      type: 'COMPANY',
      name: CUST_A,
      companyName: CUST_A,
      phone: `081${TAG.slice(0, 7)}`,
      taxId: '0105566099887',
      address: '128 หมู่ 4 ถนนมิตรภาพ อ.เมือง จ.ขอนแก่น',
      creditLimit: 200000,
      creditTerms: 30,
      priceLevel: 1,
    })
  ).id;

  custBId = (
    await api<{ id: string }>('POST', '/customers', adminToken, {
      type: 'INDIVIDUAL',
      name: CUST_B,
      phone: `089${TAG.slice(0, 7)}`,
      address: '45 ซอยเทศบาล 3 อ.เมือง จ.มหาสารคาม',
      creditLimit: 50000,
      creditTerms: 15,
      priceLevel: 1,
    })
  ).id;

  // Open a shift for cashier to record 3 credit bills across 2 debtors (CUST_A = 2 bills, CUST_B = 1 bill)
  const shiftRes = await api<{ shift?: { id: string }; id?: string }>('POST', '/shifts/open', cashierToken, {
    startingCash: 500,
    terminalId: `e2e-r2-${TAG}`,
  });
  const shiftId = shiftRes.shift?.id || shiftRes.id!;

  await api('POST', '/orders/checkout', cashierToken, {
    clientOrderId: `r2-cred-a1-${TAG}`,
    shiftId,
    customerId: custAId,
    items: [{ productId: prodIds[0], quantity: 4, unitPrice: 165, unitName: 'เส้น', unitFactor: 1 }],
    payments: [{ method: 'CREDIT_DEBT', amount: 660 }],
    subtotal: 660,
    discount: 0,
    totalAmount: 660,
  });
  await api('POST', '/orders/checkout', cashierToken, {
    clientOrderId: `r2-cred-a2-${TAG}`,
    shiftId,
    customerId: custAId,
    items: [{ productId: prodIds[1], quantity: 3, unitPrice: 180, unitName: 'เส้น', unitFactor: 1 }],
    payments: [{ method: 'CREDIT_DEBT', amount: 540 }],
    subtotal: 540,
    discount: 0,
    totalAmount: 540,
  });
  await api('POST', '/orders/checkout', cashierToken, {
    clientOrderId: `r2-cred-b1-${TAG}`,
    shiftId,
    customerId: custBId,
    items: [{ productId: prodIds[2], quantity: 2, unitPrice: 195, unitName: 'เส้น', unitFactor: 1 }],
    payments: [{ method: 'CREDIT_DEBT', amount: 390 }],
    subtotal: 390,
    discount: 0,
    totalAmount: 390,
  });

  // Create 15-item PO in SUPPLIER name mode with VAT + discounts + pack unit
  const po = await api<{ poNumber: string }>('POST', '/purchase-orders', adminToken, {
    supplierId: supId,
    status: 'ISSUED',
    docNameMode: 'SUPPLIER',
    notes: 'ส่งของที่หน้าร้านก่อน 16:00 น. พร้อมใบส่งของ',
    billDiscountType: 'baht',
    billDiscountValue: 200,
    items: createdProds.map((p, idx) => ({
      productId: p.id,
      unitId: idx % 3 === 0 && p.packagingUnits?.[0]?.id ? p.packagingUnits[0].id : undefined,
      quantity: idx + 1,
      unitCost: idx % 3 === 0 ? (100 + (idx + 1) * 10) * 10 : 100 + (idx + 1) * 10,
      discountType: idx % 4 === 0 ? 'percent' : 'baht',
      discountValue: idx % 4 === 0 ? 5 : 0,
      vatType: 'EXCLUDED',
      vatRate: 7,
    })),
  });
  poNumber = po.poNumber;
});

test('POS: Ctrl+M stays open in touch & list views (even with key repeat), debtor & held-bill badges update, and A4 receipts/billing notes work', async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    locale: 'th-TH',
    timezoneId: 'Asia/Bangkok',
  });
  await ctx.addInitScript((tid) => {
    localStorage.setItem('pos-terminal-id', tid);
  }, `e2e-r2-${TAG}`);
  const page = await ctx.newPage();

  await uiLogin(page, CASHIER.username, CASHIER.password);
  await expect(page).toHaveURL(/\/pos/);
  await ensureShift(page);
  await page.evaluate(() => localStorage.removeItem('purim-pos-cart'));
  await page.reload();
  await ensureShift(page);
  await expect(page.getByTestId('pos-product-card').first()).toBeVisible({ timeout: 20_000 });

  // Verify top bar stays single-row (< 80px) at 1366x768 and zero horizontal overflow across all 3 sizes
  const topBarBox = await page.getByTestId('pos-top-bar').boundingBox();
  expect(topBarBox!.height).toBeLessThan(80);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `POS touch overflow at ${size.width}`).toEqual([]);
    expect(await spacingIssues(page), `POS touch spacing at ${size.width}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // 1. Ctrl+M in touch_screen mode (+ synthetic key repeat) stays open!
  const picker = page.getByTestId('pos-member-picker');
  await page.keyboard.press('Control+m');
  await expect(picker).toBeVisible();
  // Dispatch synthetic repeated Ctrl+M keydowns to simulate holding Ctrl+M down on Windows
  await page.evaluate(() => {
    for (let i = 0; i < 3; i++) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', ctrlKey: true, repeat: true, bubbles: true }),
      );
    }
  });
  await page.waitForTimeout(350);
  await expect(picker).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();

  // 2. Check debtor count badge (>= 2 owing customers) & held-bill badge (initially hidden, then 2)
  const debtorBadge = page.getByTestId('pos-debtors-badge').first();
  await expect(debtorBadge).toBeVisible();
  const initialDebtors = Number(await debtorBadge.innerText());
  expect(initialDebtors).toBeGreaterThanOrEqual(2);

  await expect(page.getByTestId('pos-held-badge')).toHaveCount(0);

  // Hold 2 bills on POS
  await scan(page, `88588${TAG}01`);
  await expect(page.getByRole('button', { name: 'พักบิล' })).toBeVisible();
  await page.keyboard.press('F10');
  await expect(page.getByTestId('pos-held-badge')).toHaveText('1');

  await scan(page, `88588${TAG}02`);
  await expect(page.getByRole('button', { name: 'พักบิล' })).toBeVisible();
  await page.keyboard.press('F10');
  await expect(page.getByTestId('pos-held-badge')).toHaveText('2');

  // 3. Switch to list_view -> check layout, badges, AND Ctrl+M staying open!
  await page.locator('select[title="สลับรูปแบบหน้าจอขาย"]').selectOption('list_view');
  await expect(page.getByTestId('pos-list-action-bar')).toBeVisible();
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `POS list overflow at ${size.width}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  await expect(page.getByTestId('pos-held-badge')).toHaveText('2');
  await expect(page.getByTestId('pos-debtors-badge')).toHaveText(String(initialDebtors));

  // Press Ctrl+M in list_view (previously flashed and immediately closed due to duplicate window listener!)
  await page.keyboard.press('Control+m');
  await expect(picker).toBeVisible();
  await page.waitForTimeout(500);
  await expect(picker).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();

  // Switch back to touch_screen
  await page.locator('select[aria-label="รูปแบบหน้าจอขาย"]').selectOption('touch_screen');
  await expect(page.getByTestId('pos-product-card').first()).toBeVisible();

  // 4. Open POS Debtor modal -> check A4 Billing Notes & collect full payment from CUST_B
  await page.getByTestId('pos-debtors-btn').click();
  const debtModal = page.getByRole('dialog').filter({ hasText: 'รับชำระหนี้ / บิลเงินเชื่อหน้าร้าน (POS)' });
  await expect(debtModal).toBeVisible();

  // Open Multi-bill summary billing note from POS debtor modal
  await debtModal.getByTestId('pos-open-billing-note-btn').click();
  const multiBilling = page.getByTestId('billing-note-a4-modal');
  await expect(multiBilling).toBeVisible();
  await expect(multiBilling).toContainText('ใบวางบิล / ใบแจ้งหนี้');
  await page.keyboard.press('Escape');
  await expect(multiBilling).toBeHidden();
  // Stacked Escape keeps the underlying POS Debtor modal open!
  await expect(debtModal).toBeVisible();
  await debtModal.getByPlaceholder(/ค้นหาตามชื่อลูกค้า/).fill(CUST_B);
  const custBRow = debtModal.getByTestId('pos-debt-row').filter({ hasText: CUST_B });
  await expect(custBRow).toHaveCount(1);

  // Quick check itemized billing note from POS debtor row
  await custBRow.getByTestId('pos-debt-itemized-billing-btn').click();
  const itemizedModal = page.getByTestId('itemized-billing-note-a4-modal');
  await expect(itemizedModal).toBeVisible();
  await expect(itemizedModal).toContainText('ไม่ใช่ใบเสร็จรับเงิน');
  await page.keyboard.press('Escape');
  await expect(itemizedModal).toBeHidden();

  // Pay CUST_B's debt in full
  await custBRow.getByRole('button', { name: 'รับชำระ' }).click();
  const payDebtDlg = page.getByRole('dialog').filter({ hasText: 'รับชำระหนี้ / ชำระบิลเงินเชื่อ' });
  await expect(payDebtDlg).toBeVisible();
  await payDebtDlg.getByRole('button', { name: /ยืนยันรับชำระ/ }).click();

  // DebtReceiptPdfModal opens with "ใบเสร็จ A4" button
  const debtReceiptBtnA4 = page.getByTestId('debt-receipt-a4-btn');
  await expect(debtReceiptBtnA4).toBeVisible();
  await debtReceiptBtnA4.click();
  const receiptA4 = page.getByTestId('receipt-a4-modal');
  await expect(receiptA4).toBeVisible();
  await expect(receiptA4).toContainText('ใบเสร็จรับเงิน');
  await page.keyboard.press('Escape');
  await expect(receiptA4).toBeHidden();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(debtModal).toBeHidden();

  // Debtor count badge decremented by 1 because CUST_B now owes 0!
  await expect(page.getByTestId('pos-debtors-badge')).toHaveText(String(initialDebtors - 1));

  // 5. Make a cash sale on POS -> verify "ใบเสร็จ A4" on payment success screen + POS Ctrl+H history
  await scan(page, `88588${TAG}03`);
  await expect(page.getByRole('button', { name: 'พักบิล' })).toBeVisible();
  await page.keyboard.press('F12');
  const payDlg = page.getByRole('dialog').filter({ hasText: 'เลือกช่องทางการชำระเงิน' });
  await expect(payDlg).toBeVisible();
  await payDlg.getByRole('button', { name: /เงินสด \(Cash\)/ }).click();
  await page.locator('#pos-cash-received').fill('500');
  await page.locator('#pos-cash-received').press('Enter');

  await expect(page.getByText('ชำระเงินสำเร็จ!')).toBeVisible();
  await expect(page.getByRole('button', { name: 'ดูตัวอย่าง / PDF' })).toBeVisible();
  await page.getByTestId('payment-success-a4-btn').click();
  await expect(receiptA4).toBeVisible();
  await expect(receiptA4).toContainText('ใบเสร็จรับเงินเต็มรูปแบบ');
  await page.keyboard.press('Escape');
  await expect(receiptA4).toBeHidden();
  await page.keyboard.press('Enter');

  // Ctrl+H Sales History -> click A4 button
  await page.keyboard.press('Control+h');
  const histDlg = page.getByRole('dialog').filter({ hasText: 'ประวัติการขาย' });
  await expect(histDlg).toBeVisible();
  await histDlg.getByTestId('pos-history-a4-btn').first().click();
  await expect(receiptA4).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(receiptA4).toBeHidden();
  await page.keyboard.press('Escape');

  await ctx.close();
});

test('Back-office /debts & /purchase-orders: Multi-bill & Itemized A4 Billing Notes + 15-item PO A4 preview without overflow', async ({
  page,
}) => {
  // Seed a wide partial-payment row (4-digit amount + ชำระบางส่วน chip + 3 action buttons)
  const wideCust = await api<{ id: string }>('POST', '/customers', adminToken, {
    type: 'INDIVIDUAL',
    name: `คุณประหยัด มีเงินเชื่อ ลูกค้าประจำ-${TAG}`,
    phone: `086${TAG.slice(0, 7)}`,
    creditLimit: 50000,
    creditTerms: 30,
  });
  const wideShift = await api<{ shift?: { id: string }; id?: string }>('POST', '/shifts/open', adminToken, {
    startingCash: 500,
    terminalId: `e2e-r2-wide-${TAG}`,
  });
  const wideOrder = await api<{ id: string }>('POST', '/orders/checkout', adminToken, {
    clientOrderId: `r2-cred-wide-${TAG}`,
    shiftId: wideShift.shift?.id || wideShift.id!,
    customerId: wideCust.id,
    items: [{ productId: prodIds[0], quantity: 10, unitPrice: 189, unitName: 'เส้น', unitFactor: 1 }],
    payments: [{ method: 'CREDIT_DEBT', amount: 1890 }],
    subtotal: 1890,
    discount: 0,
    totalAmount: 1890,
  });
  const wideDebts = await api<{ data: Array<{ id: string; orderId: string }> }>(
    'GET',
    `/debts?customerId=${wideCust.id}`,
    adminToken
  );
  const wideDebtId = wideDebts.data.find((d) => d.orderId === wideOrder.id)?.id || wideDebts.data[0]?.id;
  if (wideDebtId) {
    await api('POST', `/debts/${wideDebtId}/pay`, adminToken, {
      amount: 150,
      paymentMethod: 'CASH',
      clientPaymentId: `r2-pay-wide-${TAG}`,
      shiftChoice: 'NONE',
    });
  }

  await uiLogin(page, ADMIN.username, ADMIN.password);

  // 1. /debts page layout & A4 Billing Notes
  await page.goto('/debts');
  await expect(page.locator('table tbody tr').first()).toBeVisible({ timeout: 20_000 });
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `/debts overflow at ${size.width}`).toEqual([]);
    expect(await spacingIssues(page), `/debts spacing at ${size.width}`).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // Open Multi-bill summary A4 Billing Note for CUST_A (2 bills: 660 + 540 = 1,200.00)
  await page.getByTestId('open-billing-note-btn').click();
  const multiModal = page.getByTestId('billing-note-a4-modal');
  await expect(multiModal).toBeVisible();
  const custSelect = multiModal.getByTestId('billing-note-customer-select');
  await custSelect.selectOption({ value: custAId });
  await expect(multiModal).toContainText(CUST_A);
  await expect(multiModal).toContainText('1,200.00');
  await expect(multiModal).toContainText('ผู้รับวางบิล');
  await page.keyboard.press('Escape');
  await expect(multiModal).toBeHidden();

  // Open Single-bill Itemized A4 Billing Note from row button
  await page.getByPlaceholder(/ค้นหาเลขบิล|ค้นหา/).first().fill(CUST_A);
  const custARow = page.locator('table tbody tr', { hasText: CUST_A }).first();
  await expect(custARow).toBeVisible();
  await custARow.getByTestId('debt-row-billing-note').click();
  const itemizedModal = page.getByTestId('itemized-billing-note-a4-modal');
  await expect(itemizedModal).toBeVisible();
  await expect(itemizedModal).toContainText('ใบวางบิล / ใบแจ้งหนี้');
  await expect(itemizedModal).toContainText('ไม่ใช่ใบเสร็จรับเงิน');
  await expect(itemizedModal).toContainText(CUST_A);
  await page.keyboard.press('Escape');
  await expect(itemizedModal).toBeHidden();

  // 2. /purchase-orders -> 15-item PO PDF preview must split into >= 2 A4 pages with 0 horizontal overflow & non-overlapping close button
  await page.goto('/purchase-orders');
  const poRow = page.locator('table tbody tr', { hasText: poNumber }).first();
  await expect(poRow).toBeVisible({ timeout: 20_000 });
  await poRow.click();

  const detailDlg = page.getByRole('dialog').filter({ hasText: poNumber }).first();
  await expect(detailDlg).toBeVisible();
  await detailDlg.getByRole('button', { name: 'ดู/พิมพ์ PDF' }).click();

  const poPdfModal = page.getByTestId('po-pdf-modal');
  await expect(poPdfModal).toBeVisible();

  // Must paginate into >= 2 A4 sheets so summary + signatures never overflow 297mm
  const a4Pages = poPdfModal.getByTestId('po-a4-page');
  const pageCount = await a4Pages.count();
  expect(pageCount).toBeGreaterThanOrEqual(2);
  await expect(poPdfModal.getByTestId('po-pdf-line-name')).toHaveCount(15);
  await expect(poPdfModal.getByTestId('po-pdf-supplier-code')).toHaveCount(15);

  // Every `.a4-page` sheet must fit strictly horizontally (`scrollWidth <= clientWidth + 1`)
  const sheetOverflows = await a4Pages.evaluateAll((els) =>
    els
      .map((el, idx) => ({ idx, sw: el.scrollWidth, cw: el.clientWidth }))
      .filter((x) => x.sw > x.cw + 1),
  );
  expect(sheetOverflows).toEqual([]);

  // Close (X) button must not overlap "ดาวน์โหลด PDF" button at any of the 3 screen sizes
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(150);
    expect(await horizontalOverflow(page), `PO PDF modal page overflow at ${size.width}`).toEqual([]);
    const dlBox = await poPdfModal.getByTestId('po-pdf-download-btn').boundingBox();
    const closeBtn = poPdfModal.locator('[data-slot="dialog-close"]').first();
    if ((await closeBtn.count()) > 0 && dlBox) {
      const closeBox = await closeBtn.boundingBox();
      if (closeBox) {
        const overlapsHorizontally = dlBox.x < closeBox.x + closeBox.width && dlBox.x + dlBox.width > closeBox.x;
        const overlapsVertically = dlBox.y < closeBox.y + closeBox.height && dlBox.y + dlBox.height > closeBox.y;
        expect(overlapsHorizontally && overlapsVertically, `close button overlaps download PDF at ${size.width}`).toBe(false);
      }
    }
  }
});
