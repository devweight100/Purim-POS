'use client';

/**
 * POS "เลือกสี / ลาย" window (Shift+F2 or the line's button): which cart line it is open for. Shared by both POS
 * layouts and the keyboard handler (docs/product-variant-options.md).
 */
import { create } from 'zustand';
import { toast } from 'sonner';
import { findStoreProduct } from '@/lib/cart-pricing';
import type { CartItem } from '@/lib/types';

export interface VariantPickTarget {
  productId: string;
  unitId: string;
}

export const useVariantPicker = create<{ target: VariantPickTarget | null; setTarget: (t: VariantPickTarget | null) => void }>()((set) => ({
  target: null,
  setTarget: (target) => set({ target }),
}));

/** Options of a cart line's product ([] = the product has none). */
export function lineVariantOptions(item: Pick<CartItem, 'productId'>): string[] {
  return findStoreProduct(item.productId)?.variantOptions ?? [];
}

/** Opens the window for a line; a product without options says so. */
export function openVariantPicker(item: CartItem | null | undefined): void {
  if (!item) return;
  if (lineVariantOptions(item).length === 0) {
    toast.warning(`"${item.name}" ไม่มีตัวเลือกสี/ลาย (ตั้งได้ที่หน้าสินค้า)`);
    return;
  }
  useVariantPicker.getState().setTarget({ productId: item.productId, unitId: item.unitId });
}
