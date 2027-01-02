/**
 * The online-order step flow (owner 2026-11-26, docs/online-orders-flow.md): ONE "next step" per status, a step
 * indicator, a one-line hint, the list's "what to do now" text and the state of the always-visible รับเงิน button.
 * Pure: used by the online orders list, the full-screen detail and the POS held-bills sheet.
 *
 * Server rules: shared/src/online-shop.ts nextStatuses + accept / pos. Path since 2027-01-02: ใหม่ -> รับงาน (รอรับชำระ)
 * -> เสร็จ (the POS payment closes it).
 */
import type { Fulfillment, OnlineOrderStatus } from '@shared/online-shop';

export type StepAction = 'accept' | 'prepare' | 'picked' | 'deliver' | 'done' | 'pay';

export interface StepInput {
  status: OnlineOrderStatus;
  fulfillment: Fulfillment;
  /** a POS bill is linked (ชำระแล้ว) */
  paid: boolean;
}

export interface FlowStep {
  key: 'NEW' | 'ACCEPTED' | 'PREPARING' | 'READY' | 'DELIVERING' | 'DONE';
  label: string;
}

export interface StepInfo {
  steps: FlowStep[];
  /** index of the current step in `steps`; -1 when cancelled */
  current: number;
  /** the one next-step button, or null (closed order) */
  primary: { action: StepAction; label: string } | null;
  /** one line: what to do now */
  hint: string;
  /** short text for the list row ("รอรับงาน") */
  todo: string;
  /** the รับเงิน slot: disabled (with reason) before accepting, available while open + unpaid, paid, or hidden */
  payment: { state: 'disabled'; reason: string } | { state: 'available' } | { state: 'paid' } | { state: 'hidden' };
}

// owner 2027-01-02 (docs/online-orders-accept-then-pay.md): "เอาสถานะออก มีแค่รับออเดอร์ หลังจากนั้นรอรับชำระเลย" —
// ใหม่ -> รับงาน (รอรับชำระ) -> เสร็จ, closed by the POS payment (pickup and delivery). Orders still in the old
// steps (PREPARING / READY / DELIVERING) show as รอรับชำระ too.
const STEPS: FlowStep[] = [
  { key: 'NEW', label: 'ใหม่' },
  { key: 'ACCEPTED', label: 'รับงาน · รอชำระ' },
  { key: 'DONE', label: 'เสร็จ' },
];

export const PAY_BEFORE_ACCEPT = 'รับงานก่อนจึงรับเงินได้';

export function onlineOrderStep({ status, fulfillment, paid }: StepInput): StepInfo {
  const delivery = fulfillment === 'DELIVERY';
  const steps = STEPS;
  const waiting = status === 'ACCEPTED' || status === 'PREPARING' || status === 'READY' || status === 'DELIVERING';
  const current = status === 'CANCELLED' ? -1 : waiting ? 1 : steps.findIndex((s) => s.key === status);
  const payment: StepInfo['payment'] = paid
    ? { state: 'paid' }
    : status === 'NEW'
      ? { state: 'disabled', reason: PAY_BEFORE_ACCEPT }
      : waiting
        ? { state: 'available' }
        : { state: 'hidden' };
  if (status === 'NEW') {
    return {
      steps, current, payment,
      primary: { action: 'accept', label: 'รับงาน' },
      hint: delivery ? 'ตรวจรายการ ใส่ค่าส่ง แล้วกดรับงาน' : 'ตรวจรายการ แล้วกดรับงาน',
      todo: 'รอรับงาน',
    };
  }
  if (waiting) {
    // paid but still open: only orders paid before 2027-01-02 (a delivery payment did not close the order then)
    return paid
      ? { steps, current, payment, primary: { action: 'done', label: 'ปิดออเดอร์' }, hint: 'รับเงินแล้ว กดปิดออเดอร์', todo: 'รับเงินแล้ว · รอปิด' }
      : { steps, current, payment, primary: { action: 'pay', label: 'รับเงิน' }, hint: 'รอรับชำระ: กดรับเงิน (เปิดบิลที่หน้าขาย) ชำระแล้วออเดอร์เสร็จเอง', todo: 'รอรับชำระ' };
  }
  if (status === 'DONE') return { steps, current, payment, primary: null, hint: 'ออเดอร์นี้เสร็จแล้ว', todo: 'เสร็จแล้ว' };
  return { steps, current, payment, primary: null, hint: 'ออเดอร์นี้ถูกยกเลิก', todo: 'ยกเลิกแล้ว' };
}

/** Picking steps are under the claim lock (another staff member's claim disables them). */
export function isPickingAction(a: StepAction): boolean {
  return a === 'accept' || a === 'prepare' || a === 'picked';
}
