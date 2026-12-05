'use client';

import { toast } from 'sonner';
import { CustomerSelectModal } from '@/components/pos/CustomerSelectModal';
import type { Customer } from '@/lib/customer-service';
import { useCartStore } from '@/lib/store/cart-store';
import { canUseWalkInLevel, finishStart, usePosStart } from '@/lib/pos/pos-add';
import type { PriceLevel } from '@shared/price-level';

/**
 * Start-of-bill choice (setting "เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง", docs/pos-price-level.md,
 * docs/pos-scan-focus-and-start-member.md): opens by itself when a new empty bill begins (fallback: the first item of a
 * new bill opens it and waits). Owner 2026-12-05: it is the SAME window as Ctrl+M (CustomerSelectModal in start
 * mode, docs/pos-switch-drawer-member-change.md): the full member list and search, เพิ่มด่วน, and the walk-in price
 * buttons. Keyboard: type to search, ↑/↓ + Enter picks a member; Enter on an empty search (or Escape) = ลูกค้าทั่วไป ·
 * ราคาปลีก; Alt+1..5 = walk-in level. Scans (use-pos-controller.ts): a member card picks the member, a product =
 * ลูกค้าทั่วไป ราคาปลีก + that product, any other code shows in the search.
 */
export function PosStartDialog() {
  const open = usePosStart((s) => s.open);
  const pending = usePosStart((s) => s.pending);

  const pickMember = (c: Customer) => {
    useCartStore.getState().setCustomer(c.id, c.name, c.priceLevel);
    finishStart();
  };
  const pickWalkIn = (level: PriceLevel) => {
    if (!canUseWalkInLevel(level)) {
      toast.error('ขายราคานี้ให้ลูกค้าทั่วไปต้องมีสิทธิ์ให้ส่วนลด (ตั้งค่า > การขายและใบเสร็จ)');
      return;
    }
    useCartStore.getState().setWalkInLevel(level);
    finishStart();
  };

  return (
    <CustomerSelectModal
      open={open}
      // Escape / outside click / ✕ = the default: walk-in, retail (the waiting item still goes in)
      onOpenChange={(o) => {
        if (!o && usePosStart.getState().open) pickWalkIn(1);
      }}
      start={{ pending, onMember: pickMember, onWalkIn: pickWalkIn }}
    />
  );
}
