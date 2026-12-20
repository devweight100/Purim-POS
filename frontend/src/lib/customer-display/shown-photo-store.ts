import { create } from 'zustand';

/**
 * The product photo the cashier has open on the till (ProductPhotoButton's viewer), mirrored on the customer display
 * in place of the product scanned last, so both see the same picture (owner 2026-12-20). null = viewer closed.
 * `url` is what the viewer shows; the publisher passes on only same-origin /api/ URLs.
 */
export interface ShownPhoto {
  name: string;
  url: string;
}

interface ShownPhotoState {
  shown: ShownPhoto | null;
  show: (p: ShownPhoto) => void;
  clear: () => void;
}

export const useShownPhoto = create<ShownPhotoState>((set) => ({
  shown: null,
  show: (p) => set((s) => (s.shown && s.shown.url === p.url && s.shown.name === p.name ? s : { shown: p })),
  clear: () => set({ shown: null }),
}));
