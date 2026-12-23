'use client';

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { loadToken, saveToken, shopFetch, ShopError, type ShopConfig, type ShopMe, type ShopProduct, type ShopQuote, type ShopUnit } from './shop-api';
import { cleanLineNote, mergeLineNotes, ONLINE_LIMITS } from '@shared/online-shop';
import { normalizeVariantPicks, type VariantPick } from '@shared/variant-picks';

export interface CartLine {
  productId: string;
  unitId: string | null;
  name: string;
  unitName: string;
  price: number;
  imageUrl: string | null;
  quantity: number;
  /** the product's colour / pattern options when it was added (docs/product-variant-options.md) */
  variantOptions?: string[];
  /** picks in the line's unit; the rest is mixed */
  variantPicks?: VariantPick[];
  /** the customer's note on this item (docs/online-shop-line-note.md); absent = none */
  note?: string;
}

export const lineKey = (l: { productId: string; unitId: string | null }) => `${l.productId}|${l.unitId ?? ''}`;

interface CartState {
  lines: CartLine[];
  fulfillment: 'PICKUP' | 'DELIVERY';
  add: (p: ShopProduct, unit: ShopUnit, qty: number, picks?: VariantPick[], note?: string) => void;
  setQty: (key: string, qty: number) => void;
  /** colour / pattern picks of a line: picking more than the line raises its quantity */
  setPicks: (key: string, picks: VariantPick[]) => void;
  /** the customer's note on a line (kept as typed; cleaned when sent) */
  setNote: (key: string, note: string) => void;
  remove: (key: string) => void;
  clear: () => void;
  setFulfillment: (f: 'PICKUP' | 'DELIVERY') => void;
}

const clampQty = (n: number) => Math.max(1, Math.min(ONLINE_LIMITS.maxQtyPerLine, Math.floor(n) || 1));

/** The line with its picks cleaned (only its options, never more than its quantity); none = mixed. */
function withPicks(l: CartLine, picks: VariantPick[]): CartLine {
  const clean = normalizeVariantPicks(picks, l.variantOptions ?? [], l.quantity);
  const rest = { ...l };
  delete rest.variantPicks;
  return clean.length ? { ...rest, variantPicks: clean } : rest;
}

/** The line with its note (none = no key, so old carts and lines without a note look the same). */
function withNote(l: CartLine, note: string): CartLine {
  const rest = { ...l };
  delete rest.note;
  return note.trim() ? { ...rest, note } : rest;
}

/** Cart on this phone (localStorage). Prices shown are re-checked by the server before ordering. */
export const useShopCart = create<CartState>()(
  persist(
    (set) => ({
      lines: [],
      fulfillment: 'PICKUP',
      add: (p, unit, qty, picks = [], note = '') =>
        set((s) => {
          const key = lineKey({ productId: p.id, unitId: unit.id });
          const found = s.lines.find((l) => lineKey(l) === key);
          const options = p.variantOptions ?? [];
          if (found) {
            const quantity = clampQty(found.quantity + qty);
            // the same item added again keeps both notes (each once)
            return { lines: s.lines.map((l) => (l === found ? withNote(withPicks({ ...l, quantity, price: unit.price, variantOptions: options }, [...(l.variantPicks ?? []), ...picks]), mergeLineNotes([l.note ?? '', note])) : l)) };
          }
          if (s.lines.length >= ONLINE_LIMITS.maxLines) return s;
          return { lines: [...s.lines, withNote(withPicks({ productId: p.id, unitId: unit.id, name: p.name, unitName: unit.name, price: unit.price, imageUrl: p.imageUrl, quantity: clampQty(qty), variantOptions: options }, picks), cleanLineNote(note))] };
        }),
      setQty: (key, qty) => set((s) => ({ lines: s.lines.map((l) => (lineKey(l) === key ? withPicks({ ...l, quantity: clampQty(qty) }, l.variantPicks ?? []) : l)) })),
      setPicks: (key, picks) =>
        set((s) => ({
          lines: s.lines.map((l) => {
            if (lineKey(l) !== key) return l;
            const picked = picks.reduce((n, p) => n + (p.qty > 0 ? Math.floor(p.qty) : 0), 0);
            return withPicks({ ...l, quantity: clampQty(Math.max(l.quantity, picked)) }, picks);
          }),
        })),
      setNote: (key, note) => set((s) => ({ lines: s.lines.map((l) => (lineKey(l) === key ? withNote(l, note.slice(0, ONLINE_LIMITS.lineNoteMax)) : l)) })),
      remove: (key) => set((s) => ({ lines: s.lines.filter((l) => lineKey(l) !== key) })),
      clear: () => set({ lines: [] }),
      setFulfillment: (fulfillment) => set({ fulfillment }),
    }),
    { name: 'purim-shop-cart', storage: createJSONStorage(() => localStorage), version: 1 },
  ),
);

/** Puts the server's prices (from POST /quote) on the cart lines; the server prices at the visitor's current level. */
export function applyQuotePrices(q: ShopQuote) {
  const s = useShopCart.getState();
  const priceOf = new Map(q.lines.filter((l) => l.ok).map((l) => [lineKey(l), l.unitPrice]));
  if (s.lines.some((l) => priceOf.has(lineKey(l)) && priceOf.get(lineKey(l)) !== l.price)) {
    useShopCart.setState({ lines: s.lines.map((l) => (priceOf.has(lineKey(l)) ? { ...l, price: priceOf.get(lineKey(l))! } : l)) });
  }
}

/**
 * Re-prices the cart kept on this phone (localStorage) at the visitor's current level: after the shop opens and
 * whenever the level changes (link approved, level changed by staff, unlinked). The cart bar total uses these prices.
 */
export async function repriceCart() {
  const lines = useShopCart.getState().lines;
  if (!lines.length || !loadToken()) return;
  try {
    applyQuotePrices(await shopFetch<ShopQuote>('/quote', { method: 'POST', body: { fulfillment: 'PICKUP', items: lines.map((l) => ({ productId: l.productId, unitId: l.unitId, quantity: l.quantity })) } }));
  } catch {
    /* the cart page re-checks */
  }
}

type Liff = {
  init: (o: { liffId: string }) => Promise<void>;
  isLoggedIn: () => boolean;
  login: (o?: { redirectUri?: string }) => void;
  getIDToken: () => string | null;
  getDecodedIDToken: () => { exp?: number } | null;
  logout: () => void;
  isInClient: () => boolean;
  closeWindow: () => void;
};

function loadLiffSdk(): Promise<Liff> {
  const w = window as unknown as { liff?: Liff };
  if (w.liff) return Promise.resolve(w.liff);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
    s.async = true;
    s.onload = () => (w.liff ? resolve(w.liff) : reject(new Error('LIFF')));
    s.onerror = () => reject(new Error('LIFF'));
    document.head.appendChild(s);
  });
}

interface SessionState {
  status: 'loading' | 'ready' | 'closed' | 'error';
  /** signed in only for the counter "ผูก LINE" QR page while the shop takes no orders (docs/line-link-qr.md) */
  joinOnly: boolean;
  error: string | null;
  config: ShopConfig | null;
  me: ShopMe | null;
  init: () => Promise<void>;
  refreshMe: () => Promise<void>;
  setMe: (me: ShopMe) => void;
}

let started = false;
const RELOGIN_KEY = 'purim-shop-relogin';
const relogged = {
  get: () => { try { return !!sessionStorage.getItem(RELOGIN_KEY); } catch { return false; } },
  set: (on: boolean) => { try { if (on) sessionStorage.setItem(RELOGIN_KEY, '1'); else sessionStorage.removeItem(RELOGIN_KEY); } catch { /* private mode */ } },
};

/** "ลองใหม่" on the error screen: allow one more automatic LINE sign-in, then reload. */
export function retryShop() {
  relogged.set(false);
  window.location.reload();
}
let meInflight: Promise<void> | null = null;

/** Member price level of a `me` answer (1 = guest / retail). */
export const levelOfMe = (me: ShopMe | null | undefined) => me?.member?.level ?? 1;

/** Shop config + who the visitor is (LINE via LIFF, or the test profile on the shop's own network). */
export const useShopSession = create<SessionState>()((set, get) => ({
  status: 'loading',
  joinOnly: false,
  error: null,
  config: null,
  me: null,
  setMe: (me) => set({ me }),
  /**
   * Who the visitor is now (member, level, link request). Called on every page change, when the page comes back to
   * the front (LINE reopened), while a link request waits, and when the server priced at another level than shown.
   * Concurrent calls share one request. A level change re-prices the cart.
   */
  refreshMe: () => {
    if (get().status !== 'ready' || !loadToken()) return Promise.resolve();
    if (meInflight) return meInflight;
    meInflight = (async () => {
      try {
        const me = await shopFetch<ShopMe>('/me');
        const before = levelOfMe(get().me);
        set({ me });
        if (levelOfMe(me) !== before) await repriceCart();
      } catch {
        /* keep */
      } finally {
        meInflight = null;
      }
    })();
    return meInflight;
  },
  init: async () => {
    if (started) return;
    started = true;
    try {
      const config = await shopFetch<ShopConfig>('/config');
      set({ config });
      if (!config.open) {
        // the shop takes no orders, but a "ผูก LINE" / "สมัครสมาชิก" QR from the counter still works
        if (!(config.joinOpen && /^\/shop\/(join|signup)\/?$/.test(window.location.pathname))) {
          set({ status: 'closed' });
          return;
        }
        set({ joinOnly: true });
      }
      if (config.liffId) {
        const liff = await loadLiffSdk();
        await liff.init({ liffId: config.liffId });
        if (!liff.isLoggedIn()) {
          liff.login({ redirectUri: window.location.href });
          return;
        }
        // A link opened from a chat runs outside the LIFF app and LIFF can hand back a stored, expired ID token:
        // sign in to LINE again (once per tab, so a real failure still shows its message instead of looping).
        const relogin = () => {
          if (relogged.get()) return false;
          relogged.set(true);
          liff.logout();
          liff.login({ redirectUri: window.location.href });
          return true;
        };
        const exp = liff.getDecodedIDToken()?.exp;
        if (exp && exp * 1000 < Date.now() + 60_000 && relogin()) return;
        const idToken = liff.getIDToken();
        if (!idToken) {
          if (relogin()) return;
          throw new ShopError('เปิดจาก LINE ไม่สำเร็จ กรุณาปิดแล้วเปิดใหม่', 401);
        }
        let s: { token: string; expiresAt: string } & ShopMe;
        try {
          s = await shopFetch<{ token: string; expiresAt: string } & ShopMe>('/session', { method: 'POST', body: { idToken } });
        } catch (e) {
          if (e instanceof ShopError && e.status === 401 && relogin()) return;
          throw e;
        }
        relogged.set(false);
        saveToken(s.token, s.expiresAt);
        set({ me: { profile: s.profile, member: s.member, contact: s.contact, linkRequest: s.linkRequest }, status: 'ready' });
        void repriceCart(); // the cart may hold prices of another level (linked / changed since it was filled)
        return;
      }
      if (config.devLogin) {
        // test profile: reuse the stored one (it keeps its cart / orders), else a new one
        if (loadToken()) {
          try {
            set({ me: await shopFetch<ShopMe>('/me'), status: 'ready' });
            if (get().me?.profile.test) {
              void repriceCart();
              return;
            }
          } catch {
            saveToken(null);
          }
        }
        const s = await shopFetch<{ token: string; expiresAt: string } & ShopMe>('/session', { method: 'POST', body: { dev: { id: 'tester', name: 'ลูกค้าทดสอบ' } } });
        saveToken(s.token, s.expiresAt);
        set({ me: { profile: s.profile, member: s.member, contact: s.contact, linkRequest: s.linkRequest }, status: 'ready' });
        void repriceCart();
        return;
      }
      set({ status: 'closed' });
    } catch (e) {
      started = false;
      set({ status: 'error', error: e instanceof Error ? e.message : 'เปิดร้านไม่สำเร็จ' });
    }
  },
}));
