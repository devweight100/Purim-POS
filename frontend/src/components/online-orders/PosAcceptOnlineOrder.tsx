'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Store, Truck } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { formatCurrency } from '@/lib/utils';
import { useOnlineCounts } from '@/lib/online-orders';
import { parseDeliveryFee } from '@shared/online-shop';
import { variantPicksNote, type VariantPick } from '@shared/variant-picks';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface Line {
  name: string;
  unitName: string;
  quantity: number;
  total: number;
  variantPicks?: VariantPick[];
  note?: string;
}

/** The part of GET /online-shop/orders/:id this window shows. */
export interface AcceptDetail {
  id: string;
  orderNo: string;
  status: string;
  fulfillment: 'PICKUP' | 'DELIVERY';
  contactName: string;
  contactPhone: string;
  address: string | null;
  note: string | null;
  subtotal: number;
  deliveryFee: number | null;
  totalAmount: number;
  customer: { deliveryFee: number | null } | null;
  items: Line[];
}

/** Fee field start value: the order's fee, else the member's usual fee, else empty (staff types it). */
export function startFee(d: Pick<AcceptDetail, 'fulfillment' | 'deliveryFee' | 'customer'>): string {
  if (d.fulfillment !== 'DELIVERY') return '';
  const f = d.deliveryFee ?? d.customer?.deliveryFee ?? null;
  return f === null ? '' : String(f);
}

/**
 * รับงาน from the sales screen (owner 2027-01-01 "ทำให้กดรับงานออนไลน์ได้ที่หน้า POS เลย";
 * docs/pos-accept-online-order.md). Shows the order (items with the customer's notes, total, pickup / delivery) and
 * accepts it with the same server call as the ออเดอร์ออนไลน์ window (`POST /online-shop/orders/:id/accept`): a
 * delivery order needs its fee. Enter = รับงาน. "ดูเต็มหน้า" opens the full order window instead.
 */
export function PosAcceptOnlineOrder({
  orderId,
  onClose,
  onOpenFull,
}: {
  orderId: string | null;
  onClose: () => void;
  onOpenFull: (id: string) => void;
}) {
  const [d, setD] = useState<AcceptDetail | null>(null);
  const [fee, setFee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const feeRef = useRef<HTMLInputElement>(null);
  const acceptRef = useRef<HTMLButtonElement>(null);
  const refreshCounts = useOnlineCounts((s) => s.refresh);

  useEffect(() => {
    if (!orderId) return;
    let alive = true;
    apiFetch<AcceptDetail>(`/online-shop/orders/${encodeURIComponent(orderId)}`).then(
      (x) => {
        if (!alive) return;
        setD(x);
        setFee(startFee(x));
        setError('');
      },
      (e) => alive && setError(e instanceof Error ? e.message : 'โหลดออเดอร์ไม่สำเร็จ'),
    );
    return () => {
      alive = false;
      setD(null);
      setFee('');
      setError('');
    };
  }, [orderId]);

  // focus: the fee when a delivery order still needs one, else รับงาน (Enter accepts)
  useEffect(() => {
    if (!d) return;
    const t = setTimeout(() => (d.fulfillment === 'DELIVERY' && fee.trim() === '' ? feeRef.current : acceptRef.current)?.focus(), 30);
    return () => clearTimeout(t);
    // only when the order arrives
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d]);

  const isDelivery = d?.fulfillment === 'DELIVERY';
  const feeParsed = parseDeliveryFee(fee.trim());
  const feeValue = feeParsed.ok ? feeParsed.value : null;
  const total = d ? d.subtotal + (isDelivery ? feeValue ?? 0 : d.deliveryFee ?? 0) : 0;

  const accept = async () => {
    if (!d || busy) return;
    if (d.status !== 'NEW') return void setError('ออเดอร์นี้ไม่ได้รอรับงานแล้ว');
    if (isDelivery && (fee.trim() === '' || !feeParsed.ok)) {
      setError(feeParsed.ok ? 'กรุณาใส่ค่าส่งก่อนรับงาน' : feeParsed.error);
      feeRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/online-shop/orders/${encodeURIComponent(d.id)}/accept`, {
        method: 'POST',
        body: JSON.stringify(isDelivery ? { deliveryFee: feeValue } : {}),
      });
      toast.success(`รับงาน ${d.orderNo} แล้ว — ต่อไป: จัดของ · รับเงินได้ที่ บิลพัก › ออนไลน์`);
      void refreshCounts();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'รับงานไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!orderId} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-xl max-h-[92vh] flex flex-col" data-testid="pos-accept-online">
        <DialogHeader>
          <DialogTitle>รับงานออเดอร์ออนไลน์{d ? ` ${d.orderNo}` : ''}</DialogTitle>
          <DialogDescription>
            {d ? (
              <span className="flex flex-wrap items-center gap-x-2">
                {isDelivery ? <Truck className="h-4 w-4" aria-hidden /> : <Store className="h-4 w-4" aria-hidden />}
                <b>{isDelivery ? 'ให้ร้านไปส่ง' : 'มารับเอง'}</b>
                <span>· {d.contactName}{d.contactPhone ? ` · ${d.contactPhone}` : ''}</span>
              </span>
            ) : (
              'กำลังโหลด…'
            )}
          </DialogDescription>
        </DialogHeader>

        {d && (
          <form
            className="flex min-h-0 flex-1 flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void accept();
            }}
          >
            <ul className="min-h-0 flex-1 overflow-y-auto divide-y rounded-lg border text-sm" data-testid="pos-accept-online-items">
              {d.items.map((l, i) => {
                const picks = l.variantPicks?.length ? variantPicksNote(l.variantPicks, l.quantity) : '';
                return (
                  <li key={i} className="flex items-start justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <p className="font-semibold break-words">
                        {i + 1}. {l.name}
                      </p>
                      {picks && <p className="text-xs text-slate-600">{picks}</p>}
                      {l.note && <p className="mt-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-900">โน้ต: {l.note}</p>}
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <p>
                        {l.quantity} {l.unitName}
                      </p>
                      <p className="font-semibold">{formatCurrency(l.total)}</p>
                    </div>
                  </li>
                );
              })}
            </ul>

            {isDelivery && d.address && <p className="text-sm"><b>ที่อยู่ส่ง:</b> {d.address}</p>}
            {d.note && <p className="text-sm"><b>โน้ตลูกค้า:</b> {d.note}</p>}

            <div className="flex flex-wrap items-end justify-between gap-3">
              {isDelivery ? (
                <label className="space-y-1 text-sm">
                  <span className="font-semibold">ค่าส่ง (บาท)</span>
                  <Input
                    ref={feeRef}
                    value={fee}
                    inputMode="decimal"
                    className="w-36"
                    data-testid="pos-accept-online-fee"
                    onChange={(e) => {
                      setFee(e.target.value);
                      setError('');
                    }}
                  />
                </label>
              ) : (
                <span />
              )}
              <p className="text-right text-lg font-extrabold tabular-nums" data-testid="pos-accept-online-total">
                รวม {formatCurrency(total)}
              </p>
            </div>

            {error && (
              <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">
                {error}
              </p>
            )}

            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenFull(d.id)}>
                ดูเต็มหน้า
              </Button>
              <Button ref={acceptRef} type="submit" disabled={busy} data-testid="pos-accept-online-submit">
                {busy ? 'กำลังรับงาน…' : 'รับงาน (Enter)'}
              </Button>
            </DialogFooter>
          </form>
        )}
        {!d && error && (
          <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
