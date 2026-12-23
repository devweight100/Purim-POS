'use client';

import { useRef, useState } from 'react';
import { MessageCircle, QrCode, Tablet } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { apiFetch, ApiError } from '@/lib/api';
import { getTerminalId, getTerminalName } from '@/lib/terminal-id';
import { refreshTillDisplays, useTillDisplays } from '@/lib/customer-display/publisher';
import { focusScanBox } from '@/lib/pos/scan-burst';
import { isLineFriendUrl, normalizePairingCode } from '@shared/customer-display';
import { useDisplayLineQr } from '@/lib/customer-display/line-qr-store';
import { useCartStore } from '@/lib/store/cart-store';
import { loadStoreSettings } from '@/lib/store-settings-storage';
import { openLineLinkQr, openLineSignupQr } from '@/lib/pos/line-link-qr';

const BUTTON_CLASS =
  'relative h-11 px-3 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-sky-50 hover:text-sky-800 hover:border-sky-300 font-bold text-xs flex items-center gap-1.5 shrink-0 shadow-2xs transition-colors';

/**
 * "จอลูกค้า" on the POS toolbar: pair an iPad customer display with THIS till by typing the code it shows, see the
 * paired displays and unpair them (docs/customer-display-ipad.md). The dot: green = a display is connected,
 * amber = paired but not connected.
 */
/** `compact`: icon only below 2xl screens; `iconOnly`: never a label (the list POS puts it under the logo). */
export function PosCustomerDisplayButton({ className = '', compact = false, iconOnly = false }: { className?: string; compact?: boolean; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const devices = useTillDisplays((s) => s.devices);
  const connected = devices.some((d) => d.connected);
  const friendShown = useDisplayLineQr((s) => s.friendSince !== null);
  const customerId = useCartStore((s) => s.customerId);
  const customerName = useCartStore((s) => s.customerName);
  const [friendUrl, setFriendUrl] = useState<string | null>(null);

  const openDialog = () => {
    setCode('');
    setError(null);
    setOpen(true);
    const u = loadStoreSettings().lineFriendUrl;
    setFriendUrl(isLineFriendUrl(u) ? u : null);
    void refreshTillDisplays();
  };

  const close = () => {
    setOpen(false);
    setTimeout(() => focusScanBox(), 0);
  };

  const pair = async () => {
    const c = normalizePairingCode(code);
    if (!c) {
      setError('ใส่รหัส 6 หลักที่แสดงบนไอแพด');
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ id: string; label: string }>('/customer-display/pair', {
        method: 'POST',
        body: JSON.stringify({ code: c, terminalId: getTerminalId(), terminalName: getTerminalName() }),
      });
      toast.success(`จับคู่ "${r.label}" กับเครื่องนี้แล้ว`);
      setCode('');
      await refreshTillDisplays();
      close();
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : 'จับคู่ไม่สำเร็จ');
      inputRef.current?.select();
    } finally {
      setBusy(false);
    }
  };

  const unpair = async (id: string, label: string) => {
    try {
      await apiFetch(`/customer-display/terminal/devices/${encodeURIComponent(id)}?terminalId=${encodeURIComponent(getTerminalId())}`, { method: 'DELETE' });
      toast.success(`เลิกจับคู่ "${label}" แล้ว`);
      await refreshTillDisplays();
      inputRef.current?.focus();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'เลิกจับคู่ไม่สำเร็จ');
    }
  };

  return (
    <>
      <button
        type="button"
        data-testid="pos-customer-display-button"
        onClick={openDialog}
        className={`${BUTTON_CLASS} ${className}`}
        title={devices.length ? `จอลูกค้า: ${connected ? 'เชื่อมต่ออยู่' : 'ไม่ได้เชื่อมต่อ'}` : 'จอลูกค้า (จับคู่ไอแพด)'}
        aria-label="จอลูกค้า"
      >
        <Tablet className="w-4 h-4" />
        {!iconOnly && <span className={compact ? 'hidden 2xl:inline' : 'hidden sm:inline'}>จอลูกค้า</span>}
        {devices.length > 0 && (
          <span
            data-testid="pos-customer-display-dot"
            data-connected={connected ? 'true' : 'false'}
            className={`absolute -top-1 -right-1 size-3 rounded-full border-2 border-white ${connected ? 'bg-emerald-500' : 'bg-amber-400'}`}
          />
        )}
      </button>

      <Dialog open={open} onOpenChange={(o) => (o ? openDialog() : close())}>
        <DialogContent className="bg-white sm:max-w-lg" initialFocus={inputRef}>
          <DialogTitle className="text-base font-bold text-slate-900">จอลูกค้า (ไอแพด) ของเครื่องนี้</DialogTitle>
          <DialogDescription className="text-sm text-slate-600">
            เปิดหน้าจอลูกค้าบนไอแพด แล้วพิมพ์รหัส 6 หลักที่แสดงบนไอแพด กด Enter เพื่อจับคู่กับเครื่องขายเครื่องนี้
          </DialogDescription>
          <form
            className="flex flex-col gap-2 pt-1"
            onSubmit={(e) => {
              e.preventDefault();
              void pair();
            }}
          >
            <label htmlFor="customer-display-code" className="text-sm font-semibold text-slate-700">รหัสจากไอแพด</label>
            <div className="flex gap-2">
              <input
                id="customer-display-code"
                ref={inputRef}
                data-testid="customer-display-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/[^\d\s-]/g, '').slice(0, 8))}
                inputMode="numeric"
                autoComplete="off"
                placeholder="เช่น 123456"
                className="h-11 min-w-0 flex-1 rounded-xl border border-slate-300 px-3 text-lg tabular-nums tracking-widest focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
              />
              <button
                type="submit"
                disabled={busy}
                data-testid="customer-display-pair"
                className="h-11 shrink-0 rounded-xl bg-indigo-600 px-4 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60"
              >
                {busy ? 'กำลังจับคู่…' : 'จับคู่'}
              </button>
            </div>
            {error && <p role="alert" className="text-sm font-semibold text-red-600">{error}</p>}
          </form>

          <div className="pt-3">
            <div className="text-sm font-semibold text-slate-700">จอที่จับคู่กับเครื่องนี้</div>
            {devices.length === 0 ? (
              <p className="pt-1 text-sm text-slate-500">ยังไม่มี</p>
            ) : (
              <ul className="divide-y divide-slate-100" data-testid="customer-display-list">
                {devices.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-slate-900">{d.label}</div>
                      <div className={`text-xs ${d.connected ? 'text-emerald-700' : 'text-slate-500'}`}>{d.connected ? 'เชื่อมต่ออยู่' : 'ไม่ได้เชื่อมต่อ'}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void unpair(d.id, d.label)}
                      className="h-9 shrink-0 rounded-lg border border-slate-300 px-3 text-xs font-bold text-slate-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700"
                    >
                      เลิกจับคู่
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {devices.length > 0 && (
            <div className="pt-3" data-testid="customer-display-line">
              <div className="text-sm font-semibold text-slate-700">QR LINE บนจอลูกค้า</div>
              <div className="flex flex-wrap gap-2 pt-1.5">
                <button
                  type="button"
                  data-testid="customer-display-friend-qr"
                  aria-pressed={friendShown}
                  disabled={!friendUrl}
                  onClick={() => {
                    const s = useDisplayLineQr.getState();
                    if (friendShown) s.hideFriend();
                    else s.showFriend();
                    close();
                  }}
                  className={`flex h-10 items-center gap-1.5 rounded-xl border px-3 text-sm font-bold disabled:opacity-50 ${friendShown ? 'border-green-600 bg-green-600 text-white hover:bg-green-700' : 'border-green-300 bg-white text-green-800 hover:bg-green-50'}`}
                >
                  <QrCode className="h-4 w-4" aria-hidden />
                  {friendShown ? 'ซ่อน QR เพิ่มเพื่อน LINE' : 'แสดง QR เพิ่มเพื่อน LINE'}
                </button>
                <button
                  type="button"
                  data-testid="customer-display-link-qr"
                  onClick={() => {
                    setOpen(false);
                    if (customerId) openLineLinkQr({ customerId, customerName: customerName || 'ลูกค้า' });
                    // no member on the bill: the walk-in signs up on the phone; the new member goes on this bill
                    else openLineSignupQr((c) => useCartStore.getState().setCustomer(c.id, c.name, c.priceLevel));
                  }}
                  className="flex h-10 min-w-0 items-center gap-1.5 rounded-xl border border-sky-300 bg-white px-3 text-sm font-bold text-sky-800 hover:bg-sky-50 disabled:opacity-50"
                >
                  <MessageCircle className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="truncate">{customerId ? `ผูก LINE ให้ ${customerName || 'สมาชิก'}` : 'สมัครสมาชิกด้วย LINE'}</span>
                </button>
              </div>
              <p className="pt-1 text-xs text-slate-500">
                {!friendUrl
                  ? 'ยังไม่ได้ใส่ลิงก์เพิ่มเพื่อน LINE OA (ตั้งค่า > ข้อมูลร้าน)'
                  : 'QR เพิ่มเพื่อนขึ้นเต็มจอ 2 นาที หรือจนกดซ่อน / เริ่มชำระเงิน'}
                {!customerId && ' · ยังไม่เลือกสมาชิก: ลูกค้าสแกนแล้วกรอกชื่อ + เบอร์ สมัครเองได้ (เลือกสมาชิกในบิลก่อน ถ้าจะผูก LINE ให้สมาชิกเดิม)'}
              </p>
            </div>
          )}

          <div className="flex justify-end pt-2">
            <button type="button" onClick={close} className="h-10 rounded-xl px-4 text-sm text-slate-600 hover:bg-slate-100">
              ปิด (Esc)
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
