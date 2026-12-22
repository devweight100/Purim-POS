import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ADMIN } from './env';
import { api, apiLogin, uiLogin } from './helpers';

/**
 * Owner 2026-12-21 (docs/a4-pdf-thai-text.md): "แก้ไขการปริ้น A4 ให้หน่อยอันนี้ส่งออกมาเป็น pdf ก่อนแล้วสั่งปริ้น ตัวหนังสือ
 * แสดงไม่ครบ ตำแหน่ง ต้นฉบับกับชำระแล้วขาดครึ่งๆกลางๆ". The A4 PDF is a picture drawn by html2canvas; its text was drawn
 * about 1/3 line too low (font baselines measured wrong), so clipped text was cut in half. This checks the picture
 * itself: the white letters of the "ชำระงวดที่ 1" / "ต้นฉบับ (ORIGINAL)" badges sit in the middle of their badge, and
 * the item name is not pushed to the bottom of its cell. The picture is 384 ppi PNG (was 240 ppi JPEG, printed blurry).
 */
test.describe.configure({ mode: 'serial' });

const TAG = String(Date.now()).slice(-5);
const NAME = `ท่อพีวีซี ชั้น 13.5 ขนาด 1 นิ้ว ยาว 4 เมตร ตราช้าง ${TAG}`;
let orderNumber = '';

test.beforeAll(async () => {
  const a = await apiLogin(ADMIN);
  const p = await api<{ id: string }>('POST', '/products', a, { name: NAME, unit: 'ชิ้น', basePrice: 100, priceLevel1: 100, stockQuantity: 50 });
  const cust = await api<{ id: string }>('POST', '/customers', a, { name: `คุณผ่อน ${TAG}`, phone: `08${TAG}999`, creditLimit: 90000, creditTerms: 30 });
  const shift = await api<{ shift?: { id: string }; id?: string }>('POST', '/shifts/open', a, { startingCash: 500, terminalId: `a4pdf-${TAG}` });
  const shiftId = shift.shift?.id || shift.id;
  orderNumber = (await api<{ orderNumber: string }>('POST', '/orders/checkout', a, {
    clientOrderId: randomUUID(), shiftId, customerId: cust.id, items: [{ productId: p.id, quantity: 4, unitPrice: 100 }],
    payments: [{ method: 'CREDIT_DEBT', amount: 400 }], totalAmount: 400,
  })).orderNumber;
  const debts = await api<{ data: { id: string }[] }>('GET', `/debts?customerId=${cust.id}`, a);
  await api('POST', `/debts/${debts.data[0].id}/pay`, a, { amount: 150, paymentMethod: 'CASH', shiftId, shiftChoice: shiftId, clientPaymentId: randomUUID() });
});

test('installment receipt A4 PDF: badges and item names drawn inside their boxes (not cut in half)', async ({ page }) => {
  // keep every sheet picture the PDF is made of (one PNG per .a4-page)
  await page.addInitScript(() => {
    const w = window as unknown as { __a4Shots: HTMLCanvasElement[]; __a4Widths: number[] };
    w.__a4Shots = [];
    w.__a4Widths = [];
    const orig = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (this: HTMLCanvasElement, type?: string, q?: number) {
      if (type === 'image/png' && this.width > 1000) {
        w.__a4Shots.push(this);
        // the sheet's width right when its picture was taken (the layout may shift a little afterwards)
        w.__a4Widths.push(document.querySelector<HTMLElement>('.a4-page')?.getBoundingClientRect().width ?? 0);
      }
      return orig.call(this, type, q);
    };
  });
  await uiLogin(page, ADMIN.username, ADMIN.password, { start: 'stay' });
  await page.goto('/orders');
  await page.getByPlaceholder(/ค้นหาตามเลขออเดอร์/).fill(orderNumber);
  await page.getByRole('button', { name: 'ประวัติชำระ' }).first().click();
  await page.getByRole('button', { name: /พิมพ์ A4/ }).first().click();
  const modal = page.getByTestId('receipt-a4-modal');
  await expect(modal).toContainText('ชำระงวดที่ 1');
  await modal.getByRole('button', { name: 'ต้นฉบับ', exact: true }).click();
  await expect(modal.locator('.a4-page').getByText('ต้นฉบับ (ORIGINAL)')).toBeVisible();
  const download = page.waitForEvent('download');
  await modal.getByRole('button', { name: 'ดาวน์โหลด PDF' }).click();
  expect((await download).suggestedFilename()).toBe(`Receipt_Inst1_${orderNumber}.pdf`);

  const r = await modal.evaluate((root, name) => {
    const sheet = root.querySelector<HTMLElement>('.a4-page')!;
    const shots = window as unknown as { __a4Shots: HTMLCanvasElement[]; __a4Widths: number[] };
    const shot = shots.__a4Shots[0];
    const s = sheet.getBoundingClientRect();
    const kx = shot.width / s.width;
    const ky = shot.height / s.height;
    const px = shot.getContext('2d')!.getImageData(0, 0, shot.width, shot.height).data;
    const box = (el: Element) => {
      const b = el.getBoundingClientRect();
      // 2 px in from every edge: the rounded corners / anti-aliased border show the white page
      const inset = 2;
      return {
        x0: Math.round((b.left - s.left + inset) * kx), x1: Math.round((b.right - s.left - inset) * kx),
        y0: Math.round((b.top - s.top) * ky), y1: Math.round((b.bottom - s.top) * ky),
      };
    };
    /** where the ink of `b` is: weighted centre of its pixels, and the share of it in the top / bottom fifth (0..1) */
    const inkRows = (b: ReturnType<typeof box>, ink: (r: number, g: number, bl: number) => boolean) => {
      const h = b.y1 - b.y0;
      let n = 0;
      let sum = 0;
      let top = 0;
      let bottom = 0;
      for (let y = b.y0; y < b.y1; y++) {
        for (let x = b.x0; x < b.x1; x++) {
          const i = (y * shot.width + x) * 4;
          if (!ink(px[i], px[i + 1], px[i + 2])) continue;
          const f = (y - b.y0) / h;
          n++;
          sum += f;
          if (f < 0.2) top++;
          if (f > 0.8) bottom++;
        }
      }
      return n ? { mean: sum / n, top: top / n, bottom: bottom / n, n } : null;
    };
    const white = (r: number, g: number, b: number) => r > 225 && g > 225 && b > 225;
    const dark = (r: number, g: number, b: number) => r < 90 && g < 90 && b < 90;
    const badges = Array.from(sheet.querySelectorAll('span')).filter((el) => /^(ชำระงวดที่ 1|ต้นฉบับ \(ORIGINAL\))$/.test(el.textContent!.trim()));
    const nameCell = Array.from(sheet.querySelectorAll('[data-a4-row] div')).find((el) => el.textContent === name)!;
    return {
      ppi: shot.width / (210 / 25.4),
      // capture scale: picture pixels per CSS pixel of the sheet (the sheet's width depends on the window)
      scale: shot.width / (shots.__a4Widths[0] || sheet.getBoundingClientRect().width),
      badges: badges.map((el) => ({ text: el.textContent, ink: inkRows(box(el), white) })),
      name: inkRows(box(nameCell), dark),
    };
  }, NAME);

  // sharp on paper (owner: "ปริ้นออกมาก็ไม่ค่อยชัด"): captured at 4x = ~384 ppi lossless, was 2.5x = 240 ppi JPEG.
  // The exact ppi follows the sheet's on-screen width (CI 2026-12-21: 377 ppi at a 780 px sheet), so check the scale,
  // against the width at capture time. CI 2026-12-22 measured 3.94 against the width read later; 3.9 still fails the
  // old 2.5x.
  expect(r.scale).toBeGreaterThan(3.9);
  expect(r.ppi).toBeGreaterThan(360);
  expect(r.badges).toHaveLength(2);
  for (const b of r.badges) {
    // the letters are in the middle of the badge (the bug put them ~1/3 line low, half below the badge)
    expect(b.ink, `${b.text}: letters drawn in the badge`).not.toBeNull();
    expect(b.ink!.mean, `${b.text}: letters centred`).toBeGreaterThan(0.3);
    expect(b.ink!.mean, `${b.text}: letters centred`).toBeLessThan(0.65);
    // with the bug about 40 % of the letters lay in the bottom fifth of the badge (measured 2026-12-21); now ~1 %
    expect(b.ink!.bottom, `${b.text}: not pushed to the bottom edge`).toBeLessThan(0.1);
  }
  // the item name (2 lines): with the bug 75 % of its ink was in the bottom fifth of the cell, cut off below; now ~10 %
  expect(r.name, 'item name drawn').not.toBeNull();
  expect(r.name!.bottom, 'item name not pushed down and cut').toBeLessThan(0.3);
});
