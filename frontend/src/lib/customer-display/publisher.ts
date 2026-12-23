'use client';

import { useEffect } from 'react';
import { create } from 'zustand';
import { apiFetch, getAuthToken } from '@/lib/api';
import { getTerminalId } from '@/lib/terminal-id';
import { useCartStore } from '@/lib/store/cart-store';
import { useProductStore } from '@/lib/store/product-store';
import { useShiftStore } from '@/lib/store/shift-store';
import { loadCustomers } from '@/lib/customer-service';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { DISPLAY_HEARTBEAT_MS, DISPLAY_IDLE_AFTER_MS, DISPLAY_THANKS_MS, isLineFriendUrl, maskMemberName, type DisplayLineQr, type DisplayMember, type DisplaySnapshot } from '@shared/customer-display';
import { buildSnapshot } from './build-snapshot';
import { usePaymentDisplay } from './payment-display-store';
import { useShownPhoto } from './shown-photo-store';
import { FRIEND_QR_MS, useDisplayLineQr } from './line-qr-store';
import type { CartItem } from '@/lib/types';

/** One snapshot per 100 ms at most; the last state always goes out (trailing edge). */
const COALESCE_MS = 100;
const RETRY_MS = 1500;
const REFRESH_DEBOUNCE_MS = 300;

export interface TillDisplay {
  id: string;
  label: string;
  connected: boolean;
  lastSeenAt: string | null;
}

interface TillDisplaysState {
  devices: TillDisplay[];
  loaded: boolean;
  setDevices: (devices: TillDisplay[]) => void;
}

/** Customer displays paired with THIS till (the POS button and dialog show them; publishing only happens with one). */
export const useTillDisplays = create<TillDisplaysState>((set) => ({
  devices: [],
  loaded: false,
  setDevices: (devices) => set({ devices, loaded: true }),
}));

export async function refreshTillDisplays(): Promise<void> {
  try {
    const r = await apiFetch<{ devices: TillDisplay[] }>(`/customer-display/terminal?terminalId=${encodeURIComponent(getTerminalId())}`);
    useTillDisplays.getState().setDevices(Array.isArray(r?.devices) ? r.devices : []);
  } catch {
    /* keep the last known list (server briefly unreachable) */
  }
}

type ProductList = ReturnType<typeof useProductStore.getState>['products'];
let photoCache: { list: ProductList; map: Map<string, string | null> } | null = null;
const apiUrl = (u: string | null | undefined) => (u && u.startsWith('/api/') ? u : null);

/** product id -> cover photo at full size (same-origin /api/ only), rebuilt only when the product list changes. */
function imageOf(productId: string): string | null {
  const list = useProductStore.getState().products;
  if (!photoCache || photoCache.list !== list) {
    const map = new Map<string, string | null>();
    for (const p of list) {
      const images = p.images ?? [];
      const cover = images.find((im) => im.isCover) ?? images[0];
      map.set(p.id, apiUrl(cover?.url) ?? apiUrl(cover?.thumbUrl));
    }
    photoCache = { list, map };
  }
  return photoCache.map.get(productId) ?? null;
}

/** The photo the cashier has open on the till (same-origin /api/ only; another source shows the name alone). */
function shownPhotoOf(): { name: string; imageUrl: string | null } | null {
  const s = useShownPhoto.getState().shown;
  return s ? { name: s.name, imageUrl: apiUrl(s.url) } : null;
}

/** cart rows carry no photo (owner 2026-12-20: the photo only on the right, large) */
const noThumb = () => null;

let memberCache: { id: string; list: unknown; member: DisplayMember } | null = null;

/** The bill's member, masked (never the full name or phone). */
function memberOf(customerId: string | null, customerName: string | null): DisplayMember {
  if (!customerId) return null;
  const list = loadCustomers();
  if (memberCache && memberCache.id === customerId && memberCache.list === list) return memberCache.member;
  const c = list.find((x) => x.id === customerId);
  const name = c?.name ?? customerName ?? '';
  const member: DisplayMember = name ? { maskedName: maskMemberName(name, c?.type === 'COMPANY'), points: c ? c.points : null } : null;
  memberCache = { id: customerId, list, member };
  return member;
}

/** The LINE QR the cashier put up: the member's "ผูก LINE" QR first, else the add-friend QR (while it lasts). */
function lineQrOf(friendUrl: string | null | undefined, now: number): DisplayLineQr {
  const { link, friendSince } = useDisplayLineQr.getState();
  if (link?.signup) return { kind: 'signup', url: link.url, state: link.linked ? 'done' : link.pending ? 'pending' : 'waiting' };
  if (link) {
    const c = loadCustomers().find((x) => x.id === link.customerId);
    return { kind: 'link', url: link.url, maskedName: maskMemberName(c?.name ?? link.customerName, c?.type === 'COMPANY'), state: link.linked ? 'linked' : 'waiting' };
  }
  if (friendSince !== null && now - friendSince < FRIEND_QR_MS && isLineFriendUrl(friendUrl)) return { kind: 'friend', url: friendUrl };
  return null;
}

function randomSession(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What a bill holds (product, unit, quantity, price): a rebuilt cart array with the same lines is the same bill. */
const billKey = (items: CartItem[]) => JSON.stringify(items.map((it) => [it.productId, it.unitId, it.quantity, it.originalPrice]));

/** The snapshot without its sequence number: two equal keys need no new publish (only the heartbeat). */
const contentKey = (s: DisplaySnapshot) => JSON.stringify({ ...s, seq: 0 });

/**
 * Sends the cart / payment state of this till to the server for its customer display (docs/customer-display-ipad.md).
 * Fire-and-forget: never awaited on the scan path, errors only retried once. Does nothing while no display is paired.
 * Returns the stop function.
 */
export function startCustomerDisplay(): () => void {
  if (typeof window === 'undefined') return () => {};
  const session = randomSession();
  const terminalId = getTerminalId();
  let seq = 0;
  let stopped = false;
  let coalesce: ReturnType<typeof setTimeout> | null = null;
  let wake: ReturnType<typeof setTimeout> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let emptySince: number | null = useCartStore.getState().items.length ? null : Date.now();
  let lastKey = '';
  let lastSentAt = 0;
  /** the cart as it was when the sale was saved */
  let doneItems: CartItem[] | null = null;
  /** the paid bill still in the cart after the thank-you screen: shown as idle until the next sale starts */
  let paidItems: CartItem[] | null = null;

  const send = async (snapshot: DisplaySnapshot) => {
    const token = getAuthToken();
    if (!token) return;
    const body = JSON.stringify({ terminalId, snapshot });
    try {
      const res = await fetch('/api/customer-display/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body,
        // keepalive survives a page change but is limited to 64 KB per request
        keepalive: body.length < 60_000,
      });
      if (!res.ok && res.status >= 500) throw new Error(String(res.status));
    } catch {
      // one retry with the newest state (a lost payment QR must reach the display)
      if (!stopped && !retry) retry = setTimeout(() => { retry = null; lastKey = ''; publishNow(); }, RETRY_MS);
    }
  };

  const publishNow = () => {
    if (stopped) return;
    if (coalesce) { clearTimeout(coalesce); coalesce = null; }
    if (wake) { clearTimeout(wake); wake = null; }
    if (useTillDisplays.getState().devices.length === 0) return;
    try {
      const now = Date.now();
      const cart = useCartStore.getState();
      const pay = usePaymentDisplay.getState();
      // the sold bill may stay in the cart while the till shows "ชำระเงินสำเร็จ": only a CHANGE of the cart after the
      // sale (the next customer's first scan) ends the thank-you screen early
      if (pay.phase === 'done') doneItems ??= cart.items;
      else doneItems = null;
      const nextCustomer = doneItems !== null && cart.items !== doneItems && cart.items.length > 0;
      if (pay.phase === 'done' && pay.doneAt !== null && (now - pay.doneAt >= DISPLAY_THANKS_MS || nextCustomer)) {
        // thank-you screen over: idle (not the paid bill) until the next sale; the next customer started: their cart
        paidItems = nextCustomer ? null : doneItems;
        doneItems = null;
        usePaymentDisplay.getState().reset();
        emptySince = cart.items.length ? null : Math.max(emptySince ?? 0, pay.doneAt + DISPLAY_THANKS_MS);
        return; // the store change schedules the next publish
      }
      // the next sale's first scan (a new, non-empty cart) ends the after-sale idle; an emptied cart keeps it
      if (paidItems !== null && pay.phase === 'none' && cart.items.length > 0 && billKey(cart.items) !== billKey(paidItems)) paidItems = null;
      // once the paid bill is cleared, any scan is the next sale (even the very same items)
      if (paidItems !== null && cart.items.length === 0) paidItems = [];
      if (pay.phase !== 'none') paidItems = null;
      const afterSale = paidItems !== null;
      // the add-friend QR goes away when payment starts or after FRIEND_QR_MS
      const friendSince = useDisplayLineQr.getState().friendSince;
      if (friendSince !== null && (pay.phase === 'paying' || now - friendSince >= FRIEND_QR_MS)) {
        useDisplayLineQr.getState().hideFriend();
        return; // the store change schedules the next publish
      }
      if (cart.items.length > 0) emptySince = null;
      else emptySince ??= now;
      const settings = loadStoreSettings();
      const snapshot = buildSnapshot({
        session,
        seq: seq + 1,
        shiftOpen: Boolean(useShiftStore.getState().currentShift),
        items: cart.items,
        getLineTotal: cart.getItemLineTotal,
        thumbOf: noThumb,
        totals: {
          total: cart.getTotal(),
          discount: cart.getBillDiscountAmount() + cart.getPointsDiscountAmount() + cart.getClaimDiscountAmount(),
          itemCount: cart.getItemCount(),
        },
        member: memberOf(cart.customerId, cart.customerName ?? null),
        paymentPhase: pay.phase,
        afterSale,
        payment: pay.phase === 'none' ? null : pay.payment,
        storeName: settings.storeName || '',
        pointsEarned: pay.pointsEarned,
        lineFriendUrl: settings.lineFriendUrl ?? null,
        featuredProductId: cart.lastTouched?.productId ?? null,
        imageOf,
        shownPhoto: shownPhotoOf(),
        lineQr: lineQrOf(settings.lineFriendUrl, now),
        emptySinceMs: emptySince,
        nowMs: now,
      });
      const key = contentKey(snapshot);
      if (key !== lastKey || now - lastSentAt >= DISPLAY_HEARTBEAT_MS - 1000) {
        seq += 1;
        lastKey = key;
        lastSentAt = now;
        void send(snapshot);
      }

      // time-driven changes: thanks -> cart, empty cart -> idle, and the heartbeat
      let delay = lastSentAt + DISPLAY_HEARTBEAT_MS - now;
      if (pay.phase === 'done' && pay.doneAt !== null) delay = Math.min(delay, pay.doneAt + DISPLAY_THANKS_MS - now);
      else if (snapshot.mode === 'cart' && cart.items.length === 0 && emptySince !== null) delay = Math.min(delay, emptySince + DISPLAY_IDLE_AFTER_MS - now);
      if (friendSince !== null) delay = Math.min(delay, friendSince + FRIEND_QR_MS - now);
      wake = setTimeout(publishNow, Math.max(delay, 0) + 5);
    } catch (err) {
      console.error('customer display publish failed:', err);
    }
  };

  const schedule = () => {
    if (stopped || coalesce) return;
    coalesce = setTimeout(publishNow, COALESCE_MS);
  };

  const onRealtime = (ev: Event) => {
    const entity = (ev as CustomEvent<{ entity?: string }>).detail?.entity;
    if (entity !== 'customerDisplay') return;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { refreshTimer = null; void refreshTillDisplays(); }, REFRESH_DEBOUNCE_MS);
  };

  const unsubs = [
    useCartStore.subscribe(schedule),
    usePaymentDisplay.subscribe(schedule),
    useShownPhoto.subscribe(schedule),
    useDisplayLineQr.subscribe(schedule),
    useShiftStore.subscribe((s, p) => { if (Boolean(s.currentShift) !== Boolean(p.currentShift)) schedule(); }),
    useTillDisplays.subscribe((s, p) => {
      // a display was just paired (or reconnected): send the current state at once
      if (s.devices !== p.devices) { lastKey = ''; schedule(); }
    }),
  ];
  window.addEventListener('purim:realtime', onRealtime);
  void refreshTillDisplays();

  return () => {
    stopped = true;
    window.removeEventListener('purim:realtime', onRealtime);
    for (const t of [coalesce, wake, retry, refreshTimer]) if (t) clearTimeout(t);
    unsubs.forEach((u) => u());
  };
}

/** Mount once on the POS page. */
export function useCustomerDisplay() {
  useEffect(() => startCustomerDisplay(), []);
}
