'use client';

import { create } from 'zustand';
import type { ShopProduct } from './shop-api';

/**
 * The order sheet of the shop (docs/online-shop-home.md): any card (home rows, grid) opens the same sheet from the
 * bottom with the product's units, quantity and "เพิ่มลงตะกร้า". One sheet for the whole shop, drawn by ShopShell.
 */
interface SheetState {
  product: ShopProduct | null;
  /** element to give the focus back to when the sheet closes */
  from: HTMLElement | null;
  /** last product put in the cart from the sheet (short confirmation) */
  added: { name: string; at: number } | null;
  open: (p: ShopProduct) => void;
  close: () => void;
  markAdded: (name: string) => void;
}

export const useProductSheet = create<SheetState>()((set, get) => ({
  product: null,
  from: null,
  added: null,
  open: (p) => set({ product: p, from: typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null }),
  close: () => {
    const back = get().from;
    set({ product: null, from: null });
    setTimeout(() => back?.focus?.({ preventScroll: true }), 0);
  },
  markAdded: (name) => set({ added: { name, at: Date.now() } }),
}));
