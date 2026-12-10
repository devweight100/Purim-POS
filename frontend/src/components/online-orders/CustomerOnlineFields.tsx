'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api';
import { parseDeliveryFee } from '@shared/online-shop';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { askConfirm } from '@/lib/ask-dialog';
import { QrCode } from 'lucide-react';
import { openLineLinkQr, useLineLinkQr } from '@/lib/pos/line-link-qr';

/**
 * Customer form: ค่าส่ง of the online shop (per member, empty = the shop tells each time) and the LINE accounts
 * linked to this member (approved link requests; unlink = back to retail prices).
 */
export function CustomerOnlineFields({ customerId, customerName, value, onChange }: { customerId?: string; customerName?: string; value: number | null | undefined; onChange: (v: number | null) => void }) {
  const [text, setText] = useState(value == null ? '' : String(value));
  const [linked, setLinked] = useState<{ lineUserId: string; displayName: string | null; linkedAt: string | null }[]>([]);
  const parsed = parseDeliveryFee(text);

  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!customerId) return;
    apiFetch<typeof linked>(`/online-shop/customers/${customerId}/line`).then(setLinked, () => setLinked([]));
  }, [customerId, round]);
  // the "ผูก LINE" QR window (docs/line-link-qr.md): read the list again when it closes
  const qrOpen = useLineLinkQr((s) => !!s.req);
  const [wasOpen, setWasOpen] = useState(false);
  if (qrOpen !== wasOpen) {
    setWasOpen(qrOpen);
    if (!qrOpen) setRound((r) => r + 1);
  }

  const unlink = async (lineUserId: string) => {
    if (!(await askConfirm({ title: 'ยกเลิกการผูกบัญชี LINE นี้?', description: 'ลูกค้าจะเห็นราคาปลีกในร้านออนไลน์', confirmLabel: 'ยกเลิกการผูก', cancelLabel: 'ไม่ยกเลิก', danger: true }))) return;
    try {
      await apiFetch(`/online-shop/line/${encodeURIComponent(lineUserId)}`, { method: 'DELETE' });
      setLinked((l) => l.filter((x) => x.lineUserId !== lineUserId));
      toast.success('ยกเลิกการผูกแล้ว');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'ทำรายการไม่สำเร็จ');
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3">
      <label className="block font-bold text-slate-700" htmlFor="customer-delivery-fee">
        ค่าส่ง (ร้านออนไลน์ LINE)
      </label>
      <div className="flex flex-wrap items-center gap-btn">
        <Input
          id="customer-delivery-fee"
          type="number"
          min={0}
          step={1}
          className="w-32"
          placeholder="ร้านแจ้ง"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            const p = parseDeliveryFee(e.target.value);
            if (p.ok) onChange(p.value);
          }}
        />
        <span className="text-xs text-slate-500">บาท ต่อครั้งเมื่อให้ร้านไปส่ง (เช่น 50-120) · เว้นว่าง = ร้านแจ้งค่าส่งเองทุกครั้ง</span>
      </div>
      {!parsed.ok && <p className="text-xs text-rose-700">{parsed.error}</p>}
      {customerId && (
        <div className="text-xs text-slate-600">
          <div className="flex flex-wrap items-center justify-between gap-btn">
            <span>บัญชี LINE ที่ผูกไว้: {linked.length === 0 ? 'ยังไม่มี' : null}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="border-emerald-300 text-emerald-800"
              onClick={() => openLineLinkQr({ customerId, customerName: customerName || 'ลูกค้า' })}
              data-testid="customer-line-qr"
            >
              <QrCode className="h-4 w-4" aria-hidden />
              ผูก LINE ด้วย QR
            </Button>
          </div>
          {linked.length === 0 && <p className="mt-1 text-slate-500">ให้ลูกค้าสแกน QR ด้วย LINE ที่หน้าร้าน (ไม่ต้องรอเปิดร้านออนไลน์) หรือลูกค้าขอผูกเองจากร้านออนไลน์</p>}
          <ul className="mt-1 flex flex-wrap gap-btn">
            {linked.map((l) => (
              <li key={l.lineUserId} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2 py-1">
                <span>{l.displayName || l.lineUserId}</span>
                <Button type="button" size="sm" variant="ghost" className="text-rose-700" onClick={() => void unlink(l.lineUserId)}>
                  ยกเลิกการผูก
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
