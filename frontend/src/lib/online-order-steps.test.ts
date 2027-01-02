import { describe, expect, it } from 'vitest';
import { nextStatuses } from '@shared/online-shop';
import { isPickingAction, onlineOrderStep, PAY_BEFORE_ACCEPT } from './online-order-steps';

describe('onlineOrderStep', () => {
  it('NEW: one button รับงาน, payment disabled with the reason, hint asks for the fee on delivery', () => {
    const d = onlineOrderStep({ status: 'NEW', fulfillment: 'DELIVERY', paid: false });
    expect(d.primary).toEqual({ action: 'accept', label: 'รับงาน' });
    expect(d.payment).toEqual({ state: 'disabled', reason: PAY_BEFORE_ACCEPT });
    expect(d.hint).toBe('ตรวจรายการ ใส่ค่าส่ง แล้วกดรับงาน');
    expect(d.todo).toBe('รอรับงาน');
    expect(d.current).toBe(0);
    expect(onlineOrderStep({ status: 'NEW', fulfillment: 'PICKUP', paid: false }).hint).not.toContain('ค่าส่ง');
  });

  it('steps: ใหม่ -> รับงาน · รอชำระ -> เสร็จ for both (owner 2027-01-02, docs/online-orders-accept-then-pay.md)', () => {
    for (const f of ['PICKUP', 'DELIVERY'] as const) {
      expect(onlineOrderStep({ status: 'NEW', fulfillment: f, paid: false }).steps.map((s) => s.label)).toEqual(['ใหม่', 'รับงาน · รอชำระ', 'เสร็จ']);
    }
  });

  it('after รับงาน the one step is รับเงิน (no จัดของ / ส่งของ steps); orders left in the old steps are the same', () => {
    for (const f of ['PICKUP', 'DELIVERY'] as const) {
      for (const s of ['ACCEPTED', 'PREPARING', 'READY', 'DELIVERING'] as const) {
        const d = onlineOrderStep({ status: s, fulfillment: f, paid: false });
        expect(d.primary).toEqual({ action: 'pay', label: 'รับเงิน' });
        expect(d.todo).toBe('รอรับชำระ');
        expect(d.current).toBe(1);
        expect(d.payment).toEqual({ state: 'available' });
        // paid before the change but still open: close it
        const p = onlineOrderStep({ status: s, fulfillment: f, paid: true });
        expect(p.primary).toEqual({ action: 'done', label: 'ปิดออเดอร์' });
        expect(p.payment).toEqual({ state: 'paid' });
      }
    }
    expect(onlineOrderStep({ status: 'DONE', fulfillment: 'PICKUP', paid: true })).toMatchObject({ primary: null, todo: 'เสร็จแล้ว', current: 2, payment: { state: 'paid' } });
    expect(onlineOrderStep({ status: 'CANCELLED', fulfillment: 'PICKUP', paid: false })).toMatchObject({ primary: null, todo: 'ยกเลิกแล้ว', current: -1, payment: { state: 'hidden' } });
  });

  it('every status change it offers is one the server allows (status buttons only)', () => {
    const to = { prepare: 'PREPARING', deliver: 'DELIVERING', done: 'DONE' } as const;
    for (const f of ['PICKUP', 'DELIVERY'] as const) {
      for (const s of ['ACCEPTED', 'PREPARING', 'READY', 'DELIVERING'] as const) {
        for (const paid of [false, true]) {
          const a = onlineOrderStep({ status: s, fulfillment: f, paid }).primary?.action;
          if (a && a in to) expect(nextStatuses(s, f)).toContain(to[a as keyof typeof to]);
        }
      }
    }
  });

  it('picking actions are the claim-locked ones', () => {
    expect(['accept', 'prepare', 'picked'].every((a) => isPickingAction(a as never))).toBe(true);
    expect(['deliver', 'done', 'pay'].some((a) => isPickingAction(a as never))).toBe(false);
  });
});
