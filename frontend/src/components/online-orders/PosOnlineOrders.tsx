'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { BellRing, Check, Globe, PlayCircle, Truck } from 'lucide-react';
import { openOnlineDeliveryNote } from '@/lib/pos/delivery-note-actions';
import { apiFetch } from '@/lib/api';
import { formatCurrency } from '@/lib/utils';
import { useCartStore } from '@/lib/store/cart-store';
import { useProductStore } from '@/lib/store/product-store';
import { useAuthStore } from '@/lib/store/auth-store';
import { hasPermission } from '@/lib/permissions';
import { onlineOrderCartItems } from '@/lib/online-order-cart';
import { claimLabel, fetchPosPayload, pickedLabel, type OnlineClaim, type OnlinePicked } from '@/lib/online-order-actions';
import { Button } from '@/components/ui/button';
import { onlineOrderStep } from '@/lib/online-order-steps';
import { useOnlineCounts } from '@/lib/online-orders';
import { PosAcceptOnlineOrder } from './PosAcceptOnlineOrder';
import type { OnlineOrderStatus } from '@shared/online-shop';

interface PayableRow {
  id: string;
  orderNo: string;
  status: OnlineOrderStatus;
  paid: boolean;
  contactName: string;
  fulfillment: 'PICKUP' | 'DELIVERY';
  totalAmount: number;
  itemCount: number;
  customer: { id: string; name: string } | null;
  claim: OnlineClaim | null;
  picked: OnlinePicked | null;
}

/** Picking state of an online order for the POS: who picked it, who is picking it, or not picked yet (a warning only). */
export function PickingNote({ picked, claim, meId }: { picked: OnlinePicked | null | undefined; claim: OnlineClaim | null | undefined; meId?: string }) {
  if (picked) {
    return <span data-testid="picking-note" className="inline-block rounded-full border border-emerald-400 bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-900">✓ {pickedLabel(picked)}</span>;
  }
  return (
    <span data-testid="picking-note" className="inline-block rounded-full border border-amber-400 bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-950">
      ยังไม่ได้จัดของ{claim ? ` · ${claim.userId === meId ? 'คุณกำลังจัด' : claimLabel(claim)}` : ''}
    </span>
  );
}

interface NewRow {
  id: string;
  orderNo: string;
  contactName: string;
  fulfillment: 'PICKUP' | 'DELIVERY';
  totalAmount: number;
  itemCount: number;
  customer: { id: string; name: string } | null;
}

/**
 * POS held-bills sheet (shared by every terminal, from the server):
 * - new online orders with รับงาน right here (owner 2027-01-02: "เมื่อลูกค้าสั่ง ให้เด้งเข้าบิลพักของ POS ทันที พร้อมปุ่มกด
 *   รับงาน เพื่อจัดการทุกอย่างจนจบที่หน้า POS"; docs/online-orders-accept-then-pay.md);
 * - accepted orders waiting for payment: เปิดบิล loads the cart, the payment closes the order.
 * Reloads whenever the online counts change (OnlineOrderWatcher: realtime + a slow poll), so an order placed while
 * the sheet is open shows up at once.
 */
export function PosOnlineOrders({ onOpened }: { onOpened: () => void }) {
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const allowed = !!user && hasPermission(user, 'POS_SELL');
  const [rows, setRows] = useState<PayableRow[] | null>(null);
  const [fresh, setFresh] = useState<NewRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [accepting, setAccepting] = useState<string | null>(null);
  const current = useCartStore((s) => s.onlineOrderId);
  const counts = useOnlineCounts((s) => s.counts);
  const countsKey = counts ? `${counts.new}|${counts.payable}` : '';

  const load = useCallback(async () => {
    const [payable, news] = await Promise.all([
      apiFetch<{ data: PayableRow[] }>('/online-shop/orders?status=payable&limit=50').then((r) => r.data).catch(() => [] as PayableRow[]),
      apiFetch<{ data: NewRow[] }>('/online-shop/orders?status=NEW&limit=50').then((r) => r.data).catch(() => [] as NewRow[]),
    ]);
    setRows(payable);
    setFresh(news);
  }, []);
  useEffect(() => {
    if (!allowed) return;
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [allowed, load, countsKey]);

  const acceptDialog = (
    <PosAcceptOnlineOrder
      orderId={accepting}
      onClose={() => {
        setAccepting(null);
        void load();
      }}
      onOpenFull={(id) => {
        setAccepting(null);
        router.push(`/online-orders?id=${encodeURIComponent(id)}`);
      }}
    />
  );
  if (!allowed || !rows || (rows.length === 0 && fresh.length === 0)) return acceptDialog;

  const open = async (id: string) => {
    setBusy(id);
    try {
      const p = await fetchPosPayload(id);
      if (!p) return;
      const items = onlineOrderCartItems(p, useProductStore.getState().products as never);
      useCartStore.getState().loadOnlineOrder({ id: p.id, orderNo: p.orderNo, customerId: p.customer?.id || null, customerName: p.customer?.name || null, note: p.note, items });
      if (p.picked) toast.success(`เปิดออเดอร์ออนไลน์ ${p.orderNo} แล้ว รับชำระได้เลย`);
      else toast.warning(`เปิดออเดอร์ออนไลน์ ${p.orderNo} แล้ว — ยังไม่ได้จัดของ รับชำระได้ แต่ตรวจของก่อนส่งมอบ`);
      onOpened();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'เปิดออเดอร์ไม่สำเร็จ');
      void load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
    {acceptDialog}
    {fresh.length > 0 && (
      <section aria-label="ออเดอร์ออนไลน์ใหม่ รอรับงาน" data-testid="pos-online-new" className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 space-y-3">
        <h3 className="font-semibold text-amber-950 text-lg flex items-center gap-2">
          <BellRing className="w-5 h-5" /> ออเดอร์ออนไลน์ใหม่ รอรับงาน ({fresh.length})
        </h3>
        {fresh.map((r) => (
          <div key={r.id} data-testid="pos-online-new-order" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white border border-amber-300 p-3">
            <div className="min-w-0">
              <p className="font-semibold text-slate-900">{r.orderNo} · {r.customer?.name || r.contactName}</p>
              <p className="text-xs font-semibold text-slate-600">{r.itemCount} รายการ · {r.fulfillment === 'PICKUP' ? 'รับที่ร้าน' : 'ส่งของ'}</p>
            </div>
            <div className="flex items-center gap-3">
              <span className="font-semibold tabular-nums text-lg">{formatCurrency(r.totalAmount)}</span>
              <Button
                data-testid="pos-online-new-accept"
                className="bg-amber-600 hover:bg-amber-700 text-white gap-2"
                disabled={accepting !== null}
                onClick={() => setAccepting(r.id)}
              >
                <Check className="w-4 h-4" /> รับงาน
              </Button>
            </div>
          </div>
        ))}
      </section>
    )}
    {rows.length > 0 && (
    <section aria-label="ออเดอร์ออนไลน์รอชำระ" className="rounded-2xl border-2 border-emerald-300 bg-emerald-50 p-4 space-y-3">
      <h3 className="font-semibold text-emerald-900 text-lg flex items-center gap-2">
        <Globe className="w-5 h-5" /> ออเดอร์ออนไลน์ (LINE) รอชำระ ({rows.length})
      </h3>
      {rows.map((r) => {
        // picking is for the picker; every cashier may take the payment (picked or not: a note, never a block)
        return (
          <div key={r.id} data-testid="pos-online-order" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white border border-emerald-200 p-3">
            <div className="min-w-0">
              <p className="font-semibold text-slate-900">{r.orderNo} · {r.customer?.name || r.contactName}</p>
              <p className="text-xs font-semibold text-slate-600">
                {r.itemCount} รายการ · {r.fulfillment === 'PICKUP' ? 'รับที่ร้าน' : 'ส่งของ'}
                {r.status && <span data-testid="pos-online-step"> · ขั้นตอน: {onlineOrderStep({ status: r.status, fulfillment: r.fulfillment, paid: !!r.paid }).todo}</span>}
              </p>
              <p className="mt-1">
                <PickingNote picked={r.picked} claim={r.claim} meId={user?.id} />
              </p>
            </div>
            <div className="flex items-center gap-3">
              <span className="font-semibold tabular-nums text-lg">{formatCurrency(r.totalAmount)}</span>
              <Button
                variant="outline"
                data-testid="online-delivery-note"
                className="gap-2"
                title="พิมพ์บิลส่งของ (ราคาและค่าส่งที่ตกลง ยังไม่ได้ชำระ)"
                onClick={() => void openOnlineDeliveryNote(r.id)}
              >
                <Truck className="w-4 h-4" /> บิลส่งของ
              </Button>
              <Button
                className="bg-emerald-700 hover:bg-emerald-800 text-white gap-2"
                disabled={busy !== null || current === r.id}
                title={r.picked ? undefined : 'ยังไม่ได้จัดของ — รับชำระได้ ตรวจของก่อนส่งมอบ'}
                onClick={() => void open(r.id)}
              >
                <PlayCircle className="w-4 h-4" /> {current === r.id ? 'อยู่ในตะกร้า' : 'เปิดบิล'}
              </Button>
            </div>
          </div>
        );
      })}
    </section>
    )}
    </>
  );
}
