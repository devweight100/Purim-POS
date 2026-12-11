'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Truck } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCartStore } from '@/lib/store/cart-store';
import { useCustomerById } from '@/lib/customer-service';
import { deliveryProduct, saveMemberDeliveryFee, useDeliveryFeeDialog } from '@/lib/pos/delivery-fee';
import { useHasChanged } from '@/lib/pos/use-has-changed';
import { useEnterSubmit } from '@/lib/keyboard/enter-submit';
import { padField } from '@/lib/keyboard/pad-field';
import { parseDeliveryFee } from '@shared/online-shop';
import { formatCurrency } from '@/lib/utils';

/**
 * POS "ค่าส่ง" (F7; owner 2026-12-11: "ทำปุ่มเพื่อใส่ค่าส่งในหน้าขาย ถ้าเลือกสมาชิกแล้วให้เอาค่าส่งของสมาชิกคนนั้นๆ ใส่เป็น
 * ค่าเริ่มต้น แต่เปลี่ยนได้ ถ้าสมาชิกคนนั้นยังไม่ได้ตั้งค่าก็เด้งหน้าต่างให้ตั้งก่อน ถ้าไม่มีสมาชิกก็กรอกเอง").
 * - member with a fee: that fee is filled in, the cashier may change it for this bill;
 * - member without a fee: the window asks to set the member's fee first (saved on the member) and adds it;
 * - no member: the cashier types the fee.
 * The fee is one "ค่าส่ง" service line (no stock) at the end of the bill; an existing one is changed in place.
 */
export function DeliveryFeeDialog({ onClosed }: { onClosed?: () => void }) {
  const open = useDeliveryFeeDialog((s) => s.open);
  const setOpen = useDeliveryFeeDialog((s) => s.setOpen);
  const customerId = useCartStore((s) => s.customerId);
  const customerName = useCartStore((s) => s.customerName);
  const items = useCartStore((s) => s.items);
  const member = useCustomerById(customerId);
  const memberFee = member?.deliveryFee ?? null;
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [lineProductId, setLineProductId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const needsMemberFee = !!customerId && memberFee === null;

  const existing = lineProductId ? items.find((i) => i.productId === lineProductId) : undefined;
  // on opening: the fee already on the bill, else the member's fee, else empty
  if (useHasChanged(`${open}|${customerId}`) && open) setValue(memberFee !== null ? String(memberFee) : '');
  useEffect(() => {
    if (!open) return;
    let live = true;
    deliveryProduct().then((p) => {
      if (!live) return;
      setLineProductId(p.id);
      const cur = useCartStore.getState().items.find((i) => i.productId === p.id);
      if (cur) setValue(String(cur.customPrice ?? cur.originalPrice));
    }, () => undefined);
    return () => {
      live = false;
    };
  }, [open]);

  const parsed = parseDeliveryFee(value.trim() === '' ? null : value);
  const error = value.trim() === '' ? null : parsed.ok ? null : parsed.error;
  const fee = parsed.ok && parsed.value !== null ? parsed.value : null;

  const close = () => {
    setOpen(false);
    onClosed?.();
  };

  const confirm = async () => {
    if (busy) return;
    if (fee === null) {
      toast.error(error || 'กรุณาใส่ค่าส่ง');
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const p = await deliveryProduct();
      if (needsMemberFee && customerId) {
        await saveMemberDeliveryFee(customerId, fee);
        toast.success(`ตั้งค่าส่งของ ${customerName || 'สมาชิก'} เป็น ${formatCurrency(fee)} แล้ว`);
      }
      useCartStore.getState().setDeliveryFeeLine(p, fee);
      toast.success(fee > 0 ? `ใส่ค่าส่ง ${formatCurrency(fee)} ในบิลแล้ว` : 'เอาค่าส่งออกจากบิลแล้ว');
      close();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'ใส่ค่าส่งไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const p = await deliveryProduct();
    useCartStore.getState().setDeliveryFeeLine(p, 0);
    toast.success('เอาค่าส่งออกจากบิลแล้ว');
    close();
  };

  const onEnter = useEnterSubmit(() => void confirm(), { disabled: busy });

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <DialogContent onKeyDown={onEnter} initialFocus={inputRef} data-testid="delivery-fee-dialog" className="sm:max-w-[440px] bg-white border-slate-200 text-slate-900">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl font-bold text-primary">
            <Truck className="h-5 w-5" /> {needsMemberFee ? 'ตั้งค่าส่งของสมาชิก' : 'ค่าส่ง'}
          </DialogTitle>
          <DialogDescription data-testid="delivery-fee-hint" className="text-sm text-slate-600">
            {!customerId
              ? 'ลูกค้าทั่วไป: กรอกค่าส่งของบิลนี้'
              : needsMemberFee
                ? `${customerName || 'สมาชิกนี้'} ยังไม่ได้ตั้งค่าส่ง — ใส่ค่าส่งของสมาชิกก่อน (ระบบจำไว้ใช้ครั้งต่อไป และใช้กับร้านออนไลน์ด้วย)`
                : `ค่าส่งของ ${customerName || 'สมาชิก'}: ${formatCurrency(memberFee ?? 0)} — แก้เฉพาะบิลนี้ได้`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 py-2">
          <label htmlFor="pos-delivery-fee" className="text-sm font-medium text-slate-600">ค่าส่ง (บาท)</label>
          <Input
            ref={inputRef}
            id="pos-delivery-fee"
            type="number"
            min={0}
            step={1}
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="เช่น 50"
            className="h-12 bg-slate-50 border-slate-300 text-lg text-slate-900"
            aria-invalid={!!error}
            {...padField}
          />
          {error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
          {existing && <p className="text-xs text-slate-500">บิลนี้มีค่าส่งอยู่แล้ว {formatCurrency(existing.customPrice ?? existing.originalPrice)} — บันทึกเพื่อเปลี่ยน</p>}
        </div>
        <div className="flex flex-wrap gap-3 pt-1">
          <Button variant="outline" className="h-12 flex-1 border-slate-300 text-slate-700" onClick={close}>ยกเลิก (Esc)</Button>
          {existing && (
            <Button variant="outline" className="h-12 flex-1 border-rose-300 text-rose-700" onClick={() => void remove()}>เอาค่าส่งออก</Button>
          )}
          <Button data-testid="delivery-fee-save" className="h-12 flex-1 bg-primary text-white hover:bg-primary/90" disabled={busy || !!error} onClick={() => void confirm()}>
            {needsMemberFee ? 'ตั้งค่าและใส่ในบิล' : 'ใส่ค่าส่ง'} (Enter)
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
