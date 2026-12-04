'use client';

import { useEffect } from 'react';
import { UserCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useCartStore } from '@/lib/store/cart-store';
import { usePosLevels } from '@/lib/pos/pos-add';
import { normalizeLevel } from '@shared/price-level';
import {
  acceptMemberRequest,
  dropMemberRequest,
  rejectMemberRequest,
  startMemberRequests,
  useMemberRequest,
} from '@/lib/customer-display/member-request';

/** A click / tap on the panel must never take the focus away from the scan box. */
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

/**
 * Cashier side of the customer display's member keypad: "the customer asks for member X". Not a dialog
 * (role="status", never focused, scans and keys go on as usual); Enter / Esc are handled by usePosKeyboard only when
 * nothing else would use them, the buttons work by mouse / touch. Renders nothing without a request, so nothing at
 * all on the Windows client (no customer display bridge, no request).
 */
export function MemberRequestPanel({ paymentOpen }: { paymentOpen: boolean }) {
  useEffect(() => startMemberRequests(), []);
  // the payment dialog opened: the member / price level of the bill is final, a waiting request is dropped
  useEffect(() => {
    if (paymentOpen) dropMemberRequest();
  }, [paymentOpen]);
  const customer = useMemberRequest((s) => s.customer);
  const currentName = useCartStore((s) => (s.customerId && s.customerId !== customer?.id ? s.customerName : null));
  const levels = usePosLevels();
  if (!customer) return null;

  const level = levels.names[normalizeLevel(customer.priceLevel)];
  const who = currentName ? `เปลี่ยนจาก ${currentName} เป็น ${customer.name}` : customer.name;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pos-member-request"
      className="fixed bottom-24 left-4 z-40 flex w-[calc(100vw-32px)] flex-wrap lg:bottom-4 lg:w-[min(720px,54vw)] items-center gap-3 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3 text-slate-900 shadow-lg"
    >
      <UserCheck className="h-6 w-6 shrink-0 text-amber-600" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-sm font-bold leading-snug sm:text-base">
        ลูกค้าขอใช้สมาชิก: {who} ({level})
        <span className="ml-1 font-medium text-slate-600">· Enter = ยืนยัน · Esc = ไม่ใช้</span>
      </p>
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" tabIndex={-1} onMouseDown={keepFocus} onClick={acceptMemberRequest} className="bg-emerald-600 text-white hover:bg-emerald-700">
          ยืนยัน
        </Button>
        <Button type="button" tabIndex={-1} variant="outline" onMouseDown={keepFocus} onClick={rejectMemberRequest}>
          ไม่ใช้
        </Button>
      </div>
    </div>
  );
}
