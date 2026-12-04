'use client';

import { create } from 'zustand';
import { toast } from 'sonner';
import { fetchCustomers, loadCustomers, type Customer } from '@/lib/customer-service';
import { memberForCode, type MemberLike } from '@/lib/pos/member-scan';
import { useCartStore } from '@/lib/store/cart-store';
import { isPaymentOpen } from '@/lib/pos/scan-burst';
import { maskMemberName } from './mask-name';
import { usePaymentDisplay } from './payment-display-store';
import { useDisplayMemberStore } from './use-customer-display';

/**
 * Member keypad of the customer display (docs/superpowers/specs/2026-12-04-android-dual-screen-pos-design.md 6.3):
 * the customer types a phone / member code on the second screen, the cashier confirms (Enter / ยืนยัน) or rejects
 * (Esc / ไม่ใช้) in a non-blocking panel before the member and the member's price level apply.
 */

export type MemberRequestResult<T> = { kind: 'match'; customer: T } | { kind: 'notFound' };

/** Same matching rules as the member picker / a member card scan: one member code, or one phone with these digits. */
export function resolveMemberRequest<T extends MemberLike>(customers: readonly T[], query: string): MemberRequestResult<T> {
  const customer = memberForCode(customers, query);
  return customer ? { kind: 'match', customer } : { kind: 'notFound' };
}

export interface PanelKeyState {
  /** text in the scan box (or in the field that has the focus) when the key was pressed */
  scanBoxValue: string;
  /** the product search dropdown is open */
  dropdownOpen: boolean;
  /** any POS dialog / question / alert is open */
  dialogOpen: boolean;
  /** a member request waits for the cashier */
  pending: boolean;
}

/** Enter / Esc belong to the member panel only when nothing else would use them; otherwise every key keeps its meaning. */
export function panelOwnsKeys(state: PanelKeyState): boolean {
  return state.pending && state.scanBoxValue.trim() === '' && !state.dropdownOpen && !state.dialogOpen;
}

interface MemberRequestState {
  /** the member the customer asked for, waiting for the cashier (one at a time; a new request replaces it) */
  customer: Customer | null;
}

export const useMemberRequest = create<MemberRequestState>(() => ({ customer: null }));

/** bumps on every request / bill end, so an older lookup that answers late is dropped */
let seq = 0;

/** The payment dialog is open (any step): the bill's member and price level must not change any more. */
const paymentInProgress = () => isPaymentOpen() || usePaymentDisplay.getState().phase === 'paying';

/** A memberRequest event from the customer display. Ignored while the payment dialog is open (any step). */
export async function handleMemberRequest(query: string): Promise<void> {
  if (paymentInProgress()) return;
  const mine = ++seq;
  // fresh list (a member registered a minute ago); offline: the list already in memory
  const customers = await fetchCustomers().catch(() => loadCustomers());
  if (mine !== seq || paymentInProgress()) return;
  const result = resolveMemberRequest(customers, query);
  if (result.kind === 'match') {
    useMemberRequest.setState({ customer: result.customer });
    useDisplayMemberStore.getState().setMember({ pending: true });
    return;
  }
  useMemberRequest.setState({ customer: null });
  useDisplayMemberStore.getState().setMember({ notFound: true });
  toast.info(`ลูกค้ากดหมายเลขสมาชิก ${query} แต่ไม่พบสมาชิก`, { id: 'display-member-not-found' });
}

/** Cashier confirmed: the same call as choosing the member in the member picker (price level, points). */
export function acceptMemberRequest(): void {
  const c = useMemberRequest.getState().customer;
  if (!c) return;
  seq++;
  useMemberRequest.setState({ customer: null });
  useCartStore.getState().setCustomer(c.id, c.name, c.priceLevel);
  useDisplayMemberStore.getState().setMember({ maskedName: maskMemberName(c.name, c.type === 'COMPANY'), points: c.points || 0 });
  toast.success(`ใช้สมาชิก: ${c.name}`, { id: 'display-member-accepted' });
}

/** Cashier rejected: nothing changes on the bill; the customer screen says so. */
export function rejectMemberRequest(): void {
  if (!useMemberRequest.getState().customer) return;
  seq++;
  useMemberRequest.setState({ customer: null });
  useDisplayMemberStore.getState().setMember({ rejected: true });
}

/** The payment dialog opened: a request still waiting is dropped (the customer screen stops saying "waiting"). */
export function dropMemberRequest(): void {
  seq++;
  if (!useMemberRequest.getState().customer) return;
  useMemberRequest.setState({ customer: null });
  const m = useDisplayMemberStore.getState().member;
  if (m && 'pending' in m) useDisplayMemberStore.getState().setMember(null);
}

/** The bill ended (sale saved, cart emptied, held): no request or customer-screen notice carries into the next bill. */
function endOfBill() {
  seq++;
  if (useMemberRequest.getState().customer) useMemberRequest.setState({ customer: null });
  const m = useDisplayMemberStore.getState().member;
  if (m && !('maskedName' in m)) useDisplayMemberStore.getState().setMember(null);
}

/**
 * Listens for memberRequest events (recorded by use-customer-display.ts) and ends the request with the bill.
 * Returns the stop function. Without the Android bridge no event ever arrives, so it does nothing.
 */
export function startMemberRequests(): () => void {
  const unsubs = [
    useDisplayMemberStore.subscribe((s, p) => {
      if (s.lastEvent !== p.lastEvent && s.lastEvent?.type === 'memberRequest') void handleMemberRequest(s.lastEvent.query);
    }),
    useCartStore.subscribe((s, p) => {
      if (p.items.length > 0 && s.items.length === 0) endOfBill();
      // the member changed by hand (picker, ✕): a notice about an earlier request (not found / rejected / confirmed)
      // is stale; the customer screen then shows the bill's member (use-customer-display.ts pickedMember)
      else if (s.customerId !== p.customerId) {
        const m = useDisplayMemberStore.getState().member;
        if (m && !('pending' in m)) useDisplayMemberStore.getState().setMember(null);
      }
    }),
    usePaymentDisplay.subscribe((s, p) => {
      if (s.phase === 'done' && p.phase !== 'done') endOfBill();
    }),
  ];
  return () => unsubs.forEach((u) => u());
}
