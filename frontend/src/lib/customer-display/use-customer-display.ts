'use client';

import { useEffect } from 'react';
import { create } from 'zustand';
import { apiFetch } from '@/lib/api';
import { getCustomerDisplay } from '@/lib/electron-api';
import { useCartStore } from '@/lib/store/cart-store';
import { useProductStore } from '@/lib/store/product-store';
import { loadCustomers } from '@/lib/customer-service';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { buildSnapshot } from './build-snapshot';
import { maskMemberName } from './mask-name';
import { displayMediaService, type DisplayMediaItem } from './media-service';
import { buildAds } from './playlist';
import { usePaymentDisplay } from './payment-display-store';
import type { ApiStoreSettings } from '@/lib/types';
import { parseDisplayEvent, type DisplayAds, type DisplayEvent, type DisplayMember } from './protocol';

const COALESCE_MS = 50;
const THANKS_MS = 5000;
const REFETCH_DEBOUNCE_MS = 500;
/** Spec defaults, used until the first successful fetch. */
const DEFAULT_IDLE_SEC = 30;

interface DisplayMemberState {
  member: DisplayMember;
  lastEvent: DisplayEvent | null;
  setMember: (member: DisplayMember) => void;
  setLastEvent: (e: DisplayEvent | null) => void;
}

/** Member shown to the customer (pending / notFound / rejected / confirmed), shared with the member-request flow. */
export const useDisplayMemberStore = create<DisplayMemberState>((set) => ({
  member: null,
  lastEvent: null,
  setMember: (member) => set({ member }),
  setLastEvent: (lastEvent) => set({ lastEvent }),
}));

type ProductList = ReturnType<typeof useProductStore.getState>['products'];
let thumbCache: { list: ProductList; map: Map<string, string | null> } | null = null;

/** id / sku -> cover thumbnail, rebuilt only when the product list identity changes (not per cart line). */
function thumbOf(productId: string): string | null {
  const list = useProductStore.getState().products;
  if (!thumbCache || thumbCache.list !== list) {
    const map = new Map<string, string | null>();
    for (const p of list) {
      const images = p.images ?? [];
      const thumb = (images.find((im) => im.isCover) ?? images[0])?.thumbUrl ?? null;
      map.set(p.id, thumb);
    }
    // a SKU only answers when no product has that id (same precedence as the old find)
    for (const p of list) if (!map.has(p.sku)) map.set(p.sku, map.get(p.id) ?? null);
    thumbCache = { list, map };
  }
  return thumbCache.map.get(productId) ?? null;
}

/** Member picked by the cashier in the normal picker, when the display flow has not set one. */
function pickedMember(customerId: string | null): DisplayMember {
  if (!customerId) return null;
  const c = loadCustomers().find((x) => x.id === customerId);
  return c ? { maskedName: maskMemberName(c.name, c.type === 'COMPANY'), points: c.points } : null;
}

/**
 * Publishes a full DisplaySnapshot to the Android customer screen whenever cart / member / payment state changes
 * (coalesced to one per 50 ms). Returns the stop function. Does nothing at all without the bridge.
 */
export function startCustomerDisplay(): () => void {
  const bridge = getCustomerDisplay();
  if (!bridge) return () => {};

  let coalesce: ReturnType<typeof setTimeout> | null = null;
  let wake: ReturnType<typeof setTimeout> | null = null;
  let emptySince: number | null = Date.now();
  let doneSince: number | null = null;
  let stopped = false;

  // playlist + display settings: fetched here (the cashier is logged in; the customer page never calls the API).
  // A failed fetch leaves the last good value in place.
  let media: DisplayMediaItem[] = [];
  let idleSec = DEFAULT_IDLE_SEC;
  let duringSale = true;
  let refetchTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (coalesce) clearTimeout(coalesce);
    if (wake) clearTimeout(wake);
    if (refetchTimer) clearTimeout(refetchTimer);
    coalesce = wake = refetchTimer = null;
  };

  const fetchAds = async () => {
    const [list, settings] = await Promise.allSettled([displayMediaService.list(), apiFetch<ApiStoreSettings>('/settings')]);
    if (stopped) return;
    if (list.status === 'fulfilled' && Array.isArray(list.value?.items)) media = list.value.items;
    if (settings.status === 'fulfilled' && settings.value) {
      const s = settings.value;
      if (typeof s.customerDisplayIdleSec === 'number' && s.customerDisplayIdleSec > 0) idleSec = s.customerDisplayIdleSec;
      if (typeof s.customerDisplayAdsDuringSale === 'boolean') duringSale = s.customerDisplayAdsDuringSale;
    }
    schedule();
  };

  const onRealtime = (ev: Event) => {
    const entity = (ev as CustomEvent<{ entity?: string }>).detail?.entity;
    if (entity !== 'customerDisplay' && entity !== 'settings') return;
    if (refetchTimer) clearTimeout(refetchTimer);
    refetchTimer = setTimeout(() => { refetchTimer = null; void fetchAds(); }, REFETCH_DEBOUNCE_MS);
  };

  const publishNow = () => {
    if (stopped) return;
    if (coalesce) { clearTimeout(coalesce); coalesce = null; }
    if (wake) { clearTimeout(wake); wake = null; }
    try {
      const now = Date.now();
      const cart = useCartStore.getState();
      const pay = usePaymentDisplay.getState();
      let phase = pay.phase;
      if (phase === 'done') {
        doneSince ??= now;
        if (now - doneSince >= THANKS_MS) { phase = 'none'; emptySince = Math.max(emptySince ?? 0, doneSince + THANKS_MS); }
      } else doneSince = null;
      if (cart.items.length > 0) emptySince = null;
      else emptySince ??= now;

      const ads: DisplayAds = buildAds(media, idleSec, duringSale);
      const snapshot = buildSnapshot({
        items: cart.items,
        getLineTotal: cart.getItemLineTotal,
        thumbOf,
        totals: {
          total: cart.getTotal(),
          discount: cart.getBillDiscountAmount() + cart.getPointsDiscountAmount() + cart.getClaimDiscountAmount(),
          itemCount: cart.getItemCount(),
        },
        member: useDisplayMemberStore.getState().member ?? pickedMember(cart.customerId),
        paymentPhase: phase,
        payment: phase === 'none' ? null : pay.payment,
        ads,
        storeName: loadStoreSettings().storeName,
        emptySinceMs: emptySince,
        nowMs: now,
      });
      bridge.publish(snapshot);

      // time-driven mode changes: thanks -> cart after 5 s, empty cart -> idle after idleSec
      let delay: number | null = null;
      if (phase === 'done' && doneSince !== null) delay = doneSince + THANKS_MS - now;
      else if (snapshot.mode === 'cart' && cart.items.length === 0 && emptySince !== null) delay = emptySince + ads.idleSec * 1000 - now;
      if (delay !== null) wake = setTimeout(publishNow, Math.max(delay, 0) + 1);
    } catch (err) {
      console.error('customer display publish failed:', err);
    }
  };

  const schedule = () => {
    if (stopped || coalesce) return;
    coalesce = setTimeout(publishNow, COALESCE_MS);
  };

  let prevCustomerId = useCartStore.getState().customerId;
  const unsubs = [
    useCartStore.subscribe((s) => {
      // the sale finished (or the customer was removed): forget the display-confirmed member
      if (prevCustomerId && !s.customerId) useDisplayMemberStore.getState().setMember(null);
      prevCustomerId = s.customerId;
      schedule();
    }),
    usePaymentDisplay.subscribe(schedule),
    useDisplayMemberStore.subscribe((s, p) => { if (s.member !== p.member) schedule(); }),
  ];
  let offEvents: () => void = () => {};
  try {
    offEvents = bridge.onEvent((raw) => {
      const e = parseDisplayEvent(raw);
      if (!e) return;
      useDisplayMemberStore.getState().setLastEvent(e);
      if (e.type === 'hello') publishNow();
    });
  } catch (err) {
    console.error('customer display onEvent failed:', err);
  }
  if (typeof window !== 'undefined') window.addEventListener('purim:realtime', onRealtime);
  void fetchAds();
  schedule();

  return () => {
    stopped = true;
    if (typeof window !== 'undefined') window.removeEventListener('purim:realtime', onRealtime);
    clearTimers();
    unsubs.forEach((u) => u());
    try { offEvents(); } catch { /* ignore */ }
  };
}

/** Mount once on the POS page. Returns the member state shared with the member-request flow. */
export function useCustomerDisplay() {
  useEffect(() => startCustomerDisplay(), []);
  const member = useDisplayMemberStore((s) => s.member);
  const setMember = useDisplayMemberStore((s) => s.setMember);
  const lastEvent = useDisplayMemberStore((s) => s.lastEvent);
  return { member, setMember, lastEvent };
}
