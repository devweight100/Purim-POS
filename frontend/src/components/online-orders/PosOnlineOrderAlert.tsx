'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BellRing, X } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { formatCurrency } from '@/lib/utils';
import { useAuthStore } from '@/lib/store/auth-store';
import { hasPermission } from '@/lib/permissions';
import { playChime, useOnlineCounts } from '@/lib/online-orders';
import { PosAcceptOnlineOrder } from './PosAcceptOnlineOrder';

/** How often the POS chimes again while a new online order still waits to be accepted (and the alert is not closed). */
export const POS_ONLINE_REMIND_MS = 2 * 60_000;

interface NewRow {
  id: string;
  orderNo: string;
  contactName?: string;
  totalAmount?: number;
  fulfillment?: 'PICKUP' | 'DELIVERY';
}

/**
 * POS: a bar that stays on the sales screen while LINE / back-office orders wait in "ใหม่" (owner 2026-12-21:
 * "เพิ่มแจ้งเตือนเมื่อมีออเดอร์ออนไลน์ให้หน้าขายเห็นด้วย"; docs/pos-online-order-alert.md).
 * - Shows the count and the oldest waiting order. "รับงาน" (Alt+A) accepts it right here (PosAcceptOnlineOrder, owner
 *   2027-01-01, docs/pos-accept-online-order.md); "เปิดออเดอร์" (Alt+O) opens it in ออเดอร์ออนไลน์.
 * - Goes away by itself once every new order has been accepted or rejected (on any machine).
 * - × hides it until another order comes in; the tab title shows "(N) ออเดอร์ออนไลน์ใหม่" meanwhile.
 * - Chimes again every 2 minutes while orders wait and the bar is open.
 * Counts come from `useOnlineCounts`, kept fresh by `OnlineOrderWatcher` (realtime + a slow poll).
 */
export function PosOnlineOrderAlert() {
  const user = useAuthStore((s) => s.user);
  const allowed = !!user && hasPermission(user, 'POS_SELL');
  const count = useOnlineCounts((s) => s.counts?.new || 0);
  const router = useRouter();
  const [first, setFirst] = useState<NewRow | null>(null);
  // the count at which the cashier closed the bar: it comes back when more orders arrive
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const [accepting, setAccepting] = useState<string | null>(null);
  const visible = allowed && count > 0 && (closedAt === null || count > closedAt);

  // the oldest waiting order (list "NEW" is oldest first), fetched again whenever the count changes
  useEffect(() => {
    if (!allowed || count <= 0) return;
    let alive = true;
    apiFetch<{ data: NewRow[] }>('/online-shop/orders?status=NEW&limit=1').then(
      (r) => alive && setFirst(r.data[0] ?? null),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [allowed, count]);

  // closed and then all accepted: the next order shows the bar again
  useEffect(() => {
    if (count === 0 && closedAt !== null) {
      const t = setTimeout(() => setClosedAt(null), 0);
      return () => clearTimeout(t);
    }
  }, [count, closedAt]);

  // tab / window title, so a POS behind other windows still shows it
  useEffect(() => {
    if (!allowed || count <= 0) return;
    const base = document.title.replace(/^\(\d+\) ออเดอร์ออนไลน์ใหม่ · /, '');
    document.title = `(${count}) ออเดอร์ออนไลน์ใหม่ · ${base}`;
    return () => {
      document.title = document.title.replace(/^\(\d+\) ออเดอร์ออนไลน์ใหม่ · /, '');
    };
  }, [allowed, count]);

  // reminder chime while the bar is open
  useEffect(() => {
    if (!visible) return;
    const t = setInterval(playChime, POS_ONLINE_REMIND_MS);
    return () => clearInterval(t);
  }, [visible]);

  const firstId = first?.id;
  const openOrder = useCallback(
    () => router.push(firstId ? `/online-orders?id=${encodeURIComponent(firstId)}` : '/online-orders'),
    [router, firstId],
  );

  const acceptFirst = useCallback(() => {
    if (firstId) setAccepting(firstId);
  }, [firstId]);

  // Alt+O opens the order, Alt+A accepts it, from anywhere on the sales screen (not while a dialog is open)
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
      const k = e.key.toLowerCase();
      const open = e.code === 'KeyO' || k === 'o';
      const take = e.code === 'KeyA' || k === 'a';
      if (!open && !take) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      if (open) openOrder();
      else acceptFirst();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, openOrder, acceptFirst]);

  const dialog = (
    <PosAcceptOnlineOrder
      orderId={accepting}
      onClose={() => setAccepting(null)}
      onOpenFull={(id) => {
        setAccepting(null);
        router.push(`/online-orders?id=${encodeURIComponent(id)}`);
      }}
    />
  );
  if (!visible) return dialog;
  const how = first?.fulfillment === 'DELIVERY' ? 'ให้ร้านไปส่ง' : first?.fulfillment === 'PICKUP' ? 'มารับเอง' : '';
  return (
    <>
    {dialog}
    <div
      role="alert"
      data-testid="pos-online-alert"
      className="shrink-0 bg-rose-600 px-4 py-2 text-white flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/20">
          <BellRing className="h-5 w-5 motion-safe:animate-bounce" aria-hidden />
        </span>
        <div className="min-w-0 leading-tight">
          <p className="text-base font-extrabold" data-testid="pos-online-alert-count">
            มีออเดอร์ออนไลน์ใหม่ {count} รายการ รอร้านรับ
          </p>
          {first && (
            <p className="truncate text-sm font-semibold text-white/90" data-testid="pos-online-alert-first">
              {first.orderNo}
              {first.contactName ? ` · ${first.contactName}` : ''}
              {how ? ` · ${how}` : ''}
              {typeof first.totalAmount === 'number' ? ` · ${formatCurrency(first.totalAmount)}` : ''}
            </p>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          data-testid="pos-online-alert-accept"
          onClick={acceptFirst}
          disabled={!firstId}
          className="h-10 rounded-lg bg-white px-4 text-sm font-extrabold text-rose-700 shadow-sm hover:bg-rose-50 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          รับงาน <span className="font-semibold text-rose-500">(Alt+A)</span>
        </button>
        <button
          type="button"
          data-testid="pos-online-alert-open"
          onClick={openOrder}
          className="h-10 rounded-lg bg-white/15 px-4 text-sm font-bold text-white hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          เปิดออเดอร์ <span className="font-semibold text-white/80">(Alt+O)</span>
        </button>
        <button
          type="button"
          data-testid="pos-online-alert-close"
          aria-label="ปิดแจ้งเตือนออเดอร์ออนไลน์ (จะเตือนอีกเมื่อมีออเดอร์ใหม่)"
          title="ปิดแจ้งเตือน (จะเตือนอีกเมื่อมีออเดอร์ใหม่)"
          onClick={() => setClosedAt(count)}
          className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/15 hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          <X className="h-5 w-5" aria-hidden />
        </button>
      </div>
    </div>
    </>
  );
}
