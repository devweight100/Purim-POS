import { BadRequestException } from '@nestjs/common';
import { validateCheckoutInput, lineAmounts, checkPointsDiscount, claimOverQuotaReasons, stockShortReasons } from './checkout-guards';
import { shiftFigures, refundKind } from '../shifts/shifts.service';

const base = () => ({
  clientOrderId: 'c-1234567890abcdef',
  shiftId: 's1',
  items: [{ productId: 'p1', quantity: 1, unitPrice: 10 }],
  payments: [{ method: 'CASH', amount: 10 }],
});

describe('validateCheckoutInput', () => {
  const bad = (patch: (d: any) => void) => {
    const d: any = base();
    patch(d);
    expect(() => validateCheckoutInput(d)).toThrow(BadRequestException);
  };
  it('accepts a normal bill', () => expect(() => validateCheckoutInput(base())).not.toThrow());
  it('rejects malformed / overflowing input with 400', () => {
    bad((d) => (d.items = [null]));
    bad((d) => delete d.items[0].productId);
    bad((d) => (d.clientOrderId = { a: 1 }));
    bad((d) => (d.items[0].quantity = 1e9));
    bad((d) => (d.items[0].quantity = '2'));
    bad((d) => (d.items[0].unitPrice = 1e12));
    bad((d) => (d.payments = [null]));
    bad((d) => (d.orderNumber = { x: 1 }));
    bad((d) => (d.items[0].claimQuantity = 5));
    bad((d) => (d.priceLevel = 7));
    bad((d) => (d.priceLevel = 'x'));
    expect(() => validateCheckoutInput(null)).toThrow(BadRequestException);
  });
  it('accepts quantities with up to 2 decimals (the store setting is checked in the transaction)', () => {
    const d: any = base();
    d.items[0].quantity = 1.25;
    d.payments[0].amount = 12.5;
    expect(() => validateCheckoutInput(d)).not.toThrow();
    bad((x) => (x.items[0].quantity = 1.255));
    bad((x) => (x.items[0].quantity = 0));
    bad((x) => (x.items[0].quantity = -0.5));
  });
  it('prices a decimal-quantity line to the satang', () => {
    expect(lineAmounts(1.25, 39, 0).total).toBe(48.75);
    expect(lineAmounts(2.33, 15.5, 0).total).toBe(36.12); // 36.115 -> 36.12
  });
});

describe('lineAmounts', () => {
  it('keeps stored rows consistent when the price has more than 2 decimals', () => {
    const r = lineAmounts(3, 15.005, 0);
    expect(r.total).toBe(45.02);
    expect(r.storedUnitPrice).toBe(15.01);
    expect(Math.round((3 * r.storedUnitPrice - r.storedDiscount) * 100) / 100).toBe(r.total);
  });
  it('leaves 2-decimal prices alone', () => {
    expect(lineAmounts(2, 189, 10)).toEqual({ storedUnitPrice: 189, total: 368, storedDiscount: 10 });
  });
});

describe('checkPointsDiscount', () => {
  it('requires a multiple of the redeem rate and the exact value', () => {
    expect(() => checkPointsDiscount(150, 1, 100, 1, false)).toThrow(BadRequestException);
    expect(() => checkPointsDiscount(100, 5, 100, 1, false)).toThrow(BadRequestException);
    expect(() => checkPointsDiscount(0, 3, 100, 1, false)).toThrow(BadRequestException);
    expect(() => checkPointsDiscount(200, 2, 100, 1, false)).not.toThrow();
    expect(() => checkPointsDiscount(200, 1.5, 100, 1, true)).not.toThrow(); // bill fully covered
  });
});

describe('shiftFigures', () => {
  const shift = {
    status: 'OPEN', closedAt: null, startingCash: 100,
    orders: [
      { status: 'COMPLETED', discountAmount: 5, items: [{ discountAmount: 2 }], payments: [{ method: 'CASH', amount: 50 }], returns: [{ refundAmount: 10, refundMethod: 'CASH' }, { refundAmount: 5, refundMethod: 'DEBT_REDUCTION' }] },
      { status: 'VOIDED', discountAmount: 0, items: [], payments: [{ method: 'CASH', amount: 30 }], returns: [] },
    ],
    cashMovements: [
      { type: 'IN', category: 'DEBT_PAYMENT', amount: 20, reason: 'รับชำระหนี้ REC-1' },
      { type: 'IN', category: 'GENERAL', amount: 7, reason: 'เติม' },
      { type: 'OUT', category: 'REFUND', amount: 10, reason: 'คืนเงินสดคืนสินค้า RET-1 (บิล ORD-1)' },
      { type: 'OUT', category: 'REFUND', amount: 4, reason: 'คืนเงินสดเคลมสินค้า #CLM-1' },
    ],
  };
  it('counts completed bills, real discounts, returns, debt collections and refund kinds', () => {
    const f = shiftFigures(shift);
    expect(f.orderCount).toBe(1);
    expect(f.voidCount).toBe(1);
    expect(f.discountTotal).toBe(7);
    expect(f.netSales).toBe(35);
    expect(f.debtCollectionCash).toBe(20);
    expect(f.otherCashIn).toBe(7);
    expect(f.cashIn).toBe(27);
    expect(f.returnRefundCount).toBe(1);
    expect(f.claimRefundCount).toBe(1);
    expect(f.expectedCash).toBe(100 + 50 + 27 - 14);
  });
  it('classifies refund movements', () => {
    expect(refundKind('คืนเงินสดยกเลิกบิลข้ามกะ #ORD-1')).toBe('VOID');
    expect(refundKind('คืนเงินสดคืนสินค้า RET-1')).toBe('RETURN');
    expect(refundKind('อื่นๆ')).toBe('CLAIM');
  });
});

describe('claimOverQuotaReasons (owner 2026-12-23: claim above the customer\'s quota needs a PIN)', () => {
  const line = (claimQty: number, verifiedClaimQty: number, claimLeftBase?: number, factor = 1) => ({ name: 'หลอดไฟ', claimQty, verifiedClaimQty, factor, claimLeftBase });
  it('no reason when every claimed unit is backed by a purchase, or nothing is claimed', () => {
    expect(claimOverQuotaReasons([line(2, 2, 2), line(0, 0)], true)).toEqual([]);
  });
  it('3 claimed, 2 left: asks for a PIN and says how many are left', () => {
    const r = claimOverQuotaReasons([line(3, 0, 2)], true);
    expect(r).toEqual([{ code: 'CLAIM_OVER_QUOTA', message: '"หลอดไฟ" เคลม 3 ชิ้น เกินสิทธิ์เคลมที่เหลือ 2 ชิ้น' }]);
  });
  it('nothing left (bought before the program) and no member on the bill', () => {
    expect(claimOverQuotaReasons([line(1, 0, 0)], true)[0].message).toContain('ไม่มีสิทธิ์เคลม');
    expect(claimOverQuotaReasons([line(1, 0)], false)[0].message).toContain('ไม่ได้ระบุสมาชิก');
  });
  it('quota left in base units is shown in the sale unit (pack of 12, 24 left = 2)', () => {
    expect(claimOverQuotaReasons([line(3, 0, 24, 12)], true)[0].message).toContain('ที่เหลือ 2 ชิ้น');
  });
});

describe('stockShortReasons (owner 2026-12-27: more than the stock needs a manager PIN)', () => {
  it('one reason per product that takes more than it had, in base units', () => {
    expect(stockShortReasons([
      { name: 'น้ำ', unit: 'ขวด', had: 1, need: 3 },
      { name: 'พอดี', unit: 'ชิ้น', had: 2, need: 2 },
      { name: 'หมด', unit: '', had: 0, need: 1 },
      { name: 'ติดลบ', unit: 'กล่อง', had: -2.5, need: 0.25 },
    ])).toEqual([
      { code: 'STOCK_SHORT', message: '"น้ำ" เหลือในสต็อก 1 ขวด แต่ขาย 3 ขวด' },
      { code: 'STOCK_SHORT', message: '"หมด" ไม่มีสต็อก (0 ชิ้น) แต่ขาย 1 ชิ้น' },
      { code: 'STOCK_SHORT', message: '"ติดลบ" ไม่มีสต็อก (-2.5 กล่อง) แต่ขาย 0.25 กล่อง' },
    ]);
  });
  it('nothing when the stock covers the bill', () => {
    expect(stockShortReasons([{ name: 'a', unit: 'ชิ้น', had: 5.5, need: 5.5 }])).toEqual([]);
  });
});
