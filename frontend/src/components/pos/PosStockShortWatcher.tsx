'use client';

import { useEffect } from 'react';
import { toast } from 'sonner';
import { useCartStore } from '@/lib/store/cart-store';
import { useProductStore } from '@/lib/store/product-store';
import { useAuthStore } from '@/lib/store/auth-store';
import { cartStockShorts, shortsToAnnounce, stockShortText } from '@/lib/pos/stock-short';
import type { Product } from '@/lib/types';

/**
 * Warns on the sales screen when the cart needs more than the stock (docs/pos-stock-short.md): a scan, a quantity
 * or unit change, a recalled held bill. One toast per product (replaced, never stacked). The sale itself is decided by
 * the server at payment (manager PIN). Renders nothing.
 */
export function PosStockShortWatcher() {
  useEffect(() => {
    const last = new Map<string, number>();
    let byId: { list: Product[]; map: Map<string, Product> } | null = null;
    const productOf = (id: string) => {
      const list = useProductStore.getState().products;
      if (!byId || byId.list !== list) byId = { list, map: new Map(list.map((p) => [p.id, p])) };
      return byId.map.get(id);
    };
    const check = () => {
      const shorts = cartStockShorts(useCartStore.getState().items, productOf);
      const role = useAuthStore.getState().user?.role;
      const needsPin = role !== 'ADMIN' && role !== 'MANAGER';
      for (const s of shortsToAnnounce(shorts, last)) {
        toast.warning(stockShortText(s, needsPin), { id: `stock-short-${s.productId}`, duration: 6000 });
      }
    };
    check();
    return useCartStore.subscribe((s, p) => { if (s.items !== p.items) check(); });
  }, []);
  return null;
}
