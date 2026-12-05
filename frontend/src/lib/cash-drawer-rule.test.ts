import { describe, expect, it } from 'vitest';
import { debtCashGoesToThisDrawer, paymentTakesCash } from './cash-drawer-service';

/** Owner 2026-12-05: "รับชำระเป็นเงินโอนให้หน้าต่างขายหน้าร้านไม่ต้องเด้งลิ้นชัก ... รับชำระหนี้เป็นเงินสดที่เครื่องแคชเชียร์ก็ให้เด้งลิ้นชัก" */
describe('cash drawer: when money goes into the drawer', () => {
  it('a sale: only a cash line with money opens it', () => {
    expect(paymentTakesCash([{ method: 'CASH', amount: 120 }])).toBe(true);
    expect(paymentTakesCash([{ method: 'QR_PROMPTPAY', amount: 120 }])).toBe(false); // transfer: never
    expect(paymentTakesCash([{ method: 'CREDIT_DEBT', amount: 120 }])).toBe(false);
    expect(paymentTakesCash([{ method: 'QR_PROMPTPAY', amount: 100 }, { method: 'CASH', amount: 20 }])).toBe(true); // split
    expect(paymentTakesCash([{ method: 'CASH', amount: 0 }])).toBe(false); // ฿0 bill
    expect(paymentTakesCash([])).toBe(false);
  });

  it('a cash debt payment: on the POS, or into an open shift of this machine', () => {
    const shifts = [{ id: 's1', terminalId: 'T-HERE' }, { id: 's2', terminalId: 'T-OTHER' }];
    const base = { method: 'CASH', amount: 500, terminalId: 'T-HERE', openShifts: shifts };
    expect(debtCashGoesToThisDrawer({ ...base, chooseShift: false })).toBe(true);
    expect(debtCashGoesToThisDrawer({ ...base, chooseShift: true, shiftChoice: 's1' })).toBe(true);
    expect(debtCashGoesToThisDrawer({ ...base, chooseShift: true, shiftChoice: 's2' })).toBe(false);
    expect(debtCashGoesToThisDrawer({ ...base, chooseShift: true, shiftChoice: 'NONE' })).toBe(false);
    expect(debtCashGoesToThisDrawer({ ...base, method: 'TRANSFER', chooseShift: false })).toBe(false);
    expect(debtCashGoesToThisDrawer({ ...base, method: 'QR_PROMPTPAY', chooseShift: false })).toBe(false);
  });
});
