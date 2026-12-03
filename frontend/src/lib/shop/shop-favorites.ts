'use client';

import { create } from 'zustand';
import { shopFetch, ShopError } from './shop-api';

/**
 * "♥ โปรด" on the shop page (docs/online-shop-catalog-redesign.md). The list lives on the server per linked member
 * (never in localStorage); this store only remembers the hearts pressed on this page so every card of the same
 * product shows the same state until the grid is reloaded, and opens the "ผูกบัญชีก่อน" prompt for visitors who are
 * not linked yet.
 */
interface FavoritesState {
  /** product id -> ♥ pressed on this page (wins over the value the grid page came with) */
  pressed: Record<string, boolean>;
  busy: Record<string, boolean>;
  /** visitor not linked to a member pressed ♥ */
  linkPrompt: boolean;
  /** short message after a failed ♥ */
  error: string | null;
  toggle: (id: string, current: boolean, isMember: boolean) => Promise<void>;
  closePrompt: () => void;
  clearError: () => void;
  reset: () => void;
}

export const useShopFavorites = create<FavoritesState>()((set, get) => ({
  pressed: {},
  busy: {},
  linkPrompt: false,
  error: null,
  toggle: async (id, current, isMember) => {
    if (!isMember) {
      set({ linkPrompt: true });
      return;
    }
    if (get().busy[id]) return;
    const next = !current;
    set((s) => ({ pressed: { ...s.pressed, [id]: next }, busy: { ...s.busy, [id]: true }, error: null }));
    try {
      await shopFetch(`/favorites/${encodeURIComponent(id)}${next ? '' : '/remove'}`, { method: 'POST' });
    } catch (e) {
      set((s) => ({ pressed: { ...s.pressed, [id]: current } }));
      if (e instanceof ShopError && e.code === 'LINK_REQUIRED') set({ linkPrompt: true });
      else set({ error: e instanceof Error ? e.message : 'บันทึกสินค้าโปรดไม่สำเร็จ' });
    } finally {
      set((s) => {
        const busy = { ...s.busy };
        delete busy[id];
        return { busy };
      });
    }
  },
  closePrompt: () => set({ linkPrompt: false }),
  clearError: () => set({ error: null }),
  reset: () => set({ pressed: {}, busy: {}, error: null }),
}));
