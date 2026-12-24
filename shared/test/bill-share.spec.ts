/** Bill picture payment details (shared/src/bill-share.ts). Runs under backend jest and frontend vitest. */
import { billForwardText, billImagePages, billQrKind, billShareText, closedBillDue, isBillShareMethod } from '../src/bill-share';

const kbank = { bankName: 'ธนาคารกสิกรไทย', accountNumber: '123-4-56789-0', accountName: 'บจก. ปุริม' };

describe('bill-share', () => {
  it('methods', () => {
    expect(isBillShareMethod('COD')).toBe(true);
    expect(isBillShareMethod('TRANSFER')).toBe(true);
    expect(isBillShareMethod('PAID')).toBe(true);
    expect(isBillShareMethod('CASH')).toBe(false);
    expect(isBillShareMethod(undefined)).toBe(false);
  });

  it('QR: PromptPay (amount locked) first, then the fixed picture, else none', () => {
    expect(billQrKind({ ...kbank, promptpayType: 'MOBILE', promptpayId: '0812345678', qrCodeUrl: 'data:image/png;base64,AA' }, 10)).toBe('promptpay');
    expect(billQrKind({ ...kbank, promptpayType: 'MOBILE', promptpayId: '0812345678' }, 0)).toBe('none');
    expect(billQrKind({ ...kbank, qrCodeUrl: 'data:image/png;base64,AA' }, 10)).toBe('image');
    expect(billQrKind({ ...kbank, qrImageUrl: '/x.png' }, 10)).toBe('image');
    expect(billQrKind(kbank, 10)).toBe('none');
    expect(billQrKind(null, 10)).toBe('none');
  });

  it('closed bill: credit asks for the remaining debt, otherwise paid', () => {
    expect(closedBillDue({ totalAmount: '360.00', debt: { remainingAmount: '200.50' } })).toEqual({ due: 200.5, paid: 159.5 });
    expect(closedBillDue({ totalAmount: 240, debt: null })).toEqual({ due: 0, paid: 240 });
    expect(closedBillDue({ totalAmount: 240, debt: { remainingAmount: 0 } })).toEqual({ due: 0, paid: 240 });
  });

  it('pictures: 12 lines each, numbered on', () => {
    const n = (k: number) => Array.from({ length: k }, (_, i) => i + 1);
    expect(billImagePages(n(1)).map((p) => p.lines.length)).toEqual([1]);
    expect(billImagePages(n(12)).map((p) => p.lines.length)).toEqual([12]);
    expect(billImagePages(n(13)).map((p) => [p.from, p.lines.length])).toEqual([[1, 12], [13, 1]]);
    expect(billImagePages(n(30)).flatMap((p) => p.lines)).toEqual(n(30));
    expect(billImagePages([])).toEqual([]);
  });

  it('shop group: whose bill; the text for a walk-in has no name', () => {
    expect(billForwardText({ customerName: 'สมชาย', phone: '0812345678', orderNumber: 'IN1', sentBy: 'แคชเชียร์' })).toBe(
      'บิลรอส่งต่อให้ลูกค้า\nลูกค้า: สมชาย 0812345678\nบิลเลขที่ IN1\nส่งจากหน้าขายโดย แคชเชียร์\nส่งต่อข้อความและรูปด้านล่างนี้ให้ลูกค้าได้เลย',
    );
    expect(billForwardText({})).toContain('ลูกค้า: ลูกค้าทั่วไป\nส่งต่อ');
    expect(billShareText({ storeName: 'ร้านปุริม', method: 'PAID' })).toMatch(/^รายการสินค้าในบิล จากร้านปุริม\n/);
  });

  it('LINE text', () => {
    const base = { customerName: 'สมชาย', storeName: 'ร้านปุริม' };
    expect(billShareText(base)).toBe('รายการสินค้าในบิลของคุณสมชาย จากร้านปุริม');
    expect(billShareText({ ...base, method: 'COD', amount: 1234.5 })).toBe(
      'รายการสินค้าในบิลของคุณสมชาย จากร้านปุริม\nยอดที่ต้องชำระ ฿1,234.50\nวิธีชำระ: เงินสด เก็บเงินปลายทาง (ชำระตอนรับสินค้า)',
    );
    const t = billShareText({ ...base, method: 'TRANSFER', amount: 99, bank: kbank, qr: 'promptpay' });
    expect(t).toContain('ยอดที่ต้องชำระ ฿99.00');
    expect(t).toContain('ธนาคารกสิกรไทย\nเลขที่บัญชี 123-4-56789-0\nชื่อบัญชี บจก. ปุริม');
    expect(t).toContain('ล็อกยอด ฿99.00');
    expect(billShareText({ ...base, method: 'TRANSFER', amount: 99, bank: kbank, qr: 'image' })).toContain('สแกน QR ในรูปสุดท้าย แล้วใส่ยอดตามบิล');
    expect(billShareText({ ...base, method: 'TRANSFER', amount: 99, bank: kbank, qr: 'none' })).not.toContain('QR');
    const credit = billShareText({ ...base, orderNumber: 'IN2612-0002', closed: true, method: 'COD', amount: 200.5, paidSoFar: 159.5 });
    expect(credit).toContain('บิลเลขที่ IN2612-0002\nยอดค้างชำระ ฿200.50 (ชำระแล้ว ฿159.50)');
    expect(billShareText({ ...base, orderNumber: 'IN2612-0001', method: 'PAID' })).toBe(
      'รายการสินค้าในบิลของคุณสมชาย จากร้านปุริม\nบิลเลขที่ IN2612-0001\nบิลนี้ชำระเงินครบแล้ว ขอบคุณที่ใช้บริการ',
    );
  });
});
