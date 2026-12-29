'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Banknote, Copy, Landmark, MessageCircle } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { BankLogo } from '@/components/common/BankLogo';
import { activeBankAccounts, fetchBankAccountsFromBackend, loadBankAccounts, type BankAccount } from '@/lib/bank-account-storage';
import { closeBillShare, runBillShare, useBillShare } from '@/lib/pos/bill-image-actions';
import { billQrKind, type BillQrKind } from '@shared/bill-share';
import type { BillImagePayment } from './BillImageCard';
import { BillPagesDialog } from './BillPagesDialog';
import { slipMoney } from './slip-parts';

type Method = 'COD' | 'TRANSFER';
const CHOICE_KEY = 'pos_bill_share_choice';

function lastChoice(): { method?: Method; bankAccountId?: string } {
  try {
    const v = JSON.parse(localStorage.getItem(CHOICE_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

const pickAccount = (list: BankAccount[], lastId?: string) =>
  (list.find((b) => b.id === lastId) || list.find((b) => b.isDefault) || list[0] || null)?.id ?? null;

const QR_TAG: Record<BillQrKind, { text: string; cls: string }> = {
  promptpay: { text: 'QR พร้อมเพย์ ล็อกยอด', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  image: { text: 'แนบรูป QR ของบัญชี', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  none: { text: 'แจ้งเลขบัญชี', cls: 'bg-slate-50 text-slate-600 border-slate-200' },
};

/**
 * The payment dialog of "รูปบิล" / "ส่ง LINE" / "ไลน์ร้าน" (docs/pos-bill-image.md): cash on delivery or transfer to one of the
 * shop's accounts. Keys: 1 = เก็บเงินปลายทาง, 2 = โอนเงิน, ↑/↓ = account, Enter = copy / send, Esc = close.
 * The last choice is remembered on this computer.
 */
export function BillShareDialog() {
  return (
    <>
      <BillPaymentDialog />
      <BillPagesDialog />
    </>
  );
}

function BillPaymentDialog() {
  const ctx = useBillShare((s) => s.ctx);
  const [accounts, setAccounts] = useState<BankAccount[]>(() => activeBankAccounts(loadBankAccounts()));
  const [method, setMethod] = useState<Method>('TRANSFER');
  const [bankId, setBankId] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // a new bill: the last choice (or transfer to the default account); reset while rendering (no effect round trip)
  const [seen, setSeen] = useState<typeof ctx>(null);
  if (ctx !== seen) {
    setSeen(ctx);
    if (ctx) {
      const now = activeBankAccounts(loadBankAccounts());
      const last = lastChoice();
      setAccounts(now);
      setBankId(pickAccount(now, last.bankAccountId));
      setMethod(last.method === 'COD' ? 'COD' : now.length || last.method === 'TRANSFER' ? 'TRANSFER' : 'COD');
    }
  }
  // fresh accounts from the server
  useEffect(() => {
    if (!ctx) return;
    let live = true;
    fetchBankAccountsFromBackend()
      .then((all) => {
        if (!live) return;
        const list = activeBankAccounts(all);
        setAccounts(list);
        setBankId((cur) => (cur && list.some((b) => b.id === cur) ? cur : pickAccount(list, lastChoice().bankAccountId)));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [ctx]);

  const bank = useMemo(() => accounts.find((b) => b.id === bankId) || null, [accounts, bankId]);
  const due = ctx?.due ?? 0;
  const closed = !!ctx?.orderId;
  const canGo = !!ctx && (method === 'COD' || !!bank);

  const submit = () => {
    if (!ctx || !canGo) return;
    const base = { amount: due, closed, paidSoFar: ctx.paidSoFar };
    const payment: BillImagePayment =
      method === 'COD' ? { method: 'COD', ...base } : { method: 'TRANSFER', ...base, bank: bank!, qr: billQrKind(bank, due) };
    try {
      localStorage.setItem(CHOICE_KEY, JSON.stringify({ method, bankAccountId: bank?.id }));
    } catch {
      /* private mode: not remembered */
    }
    const run = runBillShare(ctx, payment); // copy: the clipboard write starts inside this key / click
    closeBillShare();
    return run;
  };

  const focusAccount = (id: string | null) => {
    if (!id) return;
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-bank-id="${id}"]`)?.focus());
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
    const target = e.target as HTMLElement;
    if (e.key === '1' || e.key === '2') {
      e.preventDefault();
      setMethod(e.key === '1' ? 'COD' : 'TRANSFER');
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && method === 'TRANSFER' && accounts.length) {
      e.preventDefault();
      const i = Math.max(0, accounts.findIndex((b) => b.id === bankId));
      const next = accounts[(i + (e.key === 'ArrowDown' ? 1 : accounts.length - 1)) % accounts.length];
      setBankId(next.id);
      focusAccount(next.id);
      return;
    }
    if (e.key === 'Enter' && !e.repeat && !e.shiftKey) {
      // the cancel button keeps its own Enter; anything else (a choice, the confirm button) = copy / send
      if (target.closest('[data-bill-share-cancel]')) return;
      e.preventDefault();
      void submit();
    }
  };

  const isShop = ctx?.action === 'shop';
  const isLine = ctx?.action === 'line' || isShop;
  return (
    <Dialog open={!!ctx} onOpenChange={(o) => !o && closeBillShare()}>
      <DialogContent
        data-testid="bill-share-dialog"
        onKeyDown={onKeyDown}
        initialFocus={() => (confirmRef.current && !confirmRef.current.disabled ? confirmRef.current : true)}
        className="flex flex-col gap-3 w-[calc(100vw-2rem)] sm:max-w-[560px] max-h-[calc(100dvh-2rem)] overflow-hidden bg-white"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            {isLine ? <MessageCircle className="h-5 w-5 text-[#06C755]" /> : <Copy className="h-5 w-5 text-indigo-600" />}
            {isShop ? 'ส่งรูปบิลไปไลน์ร้าน' : isLine ? 'ส่งรูปบิลทาง LINE' : 'คัดลอกรูปบิล'}
          </DialogTitle>
          <DialogDescription>
            เลือกวิธีชำระเงินที่จะแจ้งลูกค้า{ctx?.customerId && ctx.customerName ? ` · ${ctx.customerName}` : ''}
            {closed && ctx?.data.reference ? ` · บิล ${ctx.data.reference}` : ''}
            {isShop ? ` · ส่งเข้ากลุ่ม ${ctx.groupName || 'LINE ของร้าน'} แล้วส่งต่อให้ลูกค้า` : ''}
          </DialogDescription>
        </DialogHeader>

        <div className="flex shrink-0 items-center justify-between rounded-xl bg-indigo-50 px-4 py-2">
          <div>
            <div className="font-bold text-slate-800">{closed ? 'ยอดค้างชำระ' : 'ยอดที่ต้องชำระ'}</div>
            {closed && !!ctx?.paidSoFar && <div className="text-sub text-slate-600">ชำระแล้ว ฿{slipMoney(ctx.paidSoFar)}</div>}
          </div>
          <div className="text-[26px] font-bold text-indigo-700 tabular-nums" data-testid="bill-share-due">฿{slipMoney(due)}</div>
        </div>

        <div role="radiogroup" aria-label="วิธีชำระเงิน" className="grid shrink-0 grid-cols-2 gap-3">
          {([
            { m: 'COD' as const, key: '1', label: 'เงินสด เก็บปลายทาง', hint: 'ชำระตอนรับสินค้า', icon: Banknote },
            { m: 'TRANSFER' as const, key: '2', label: 'โอนเงิน', hint: 'แจ้งบัญชี + QR', icon: Landmark },
          ]).map(({ m, key, label, hint, icon: Icon }) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={method === m}
              data-testid={`bill-share-method-${m}`}
              onClick={() => setMethod(m)}
              className={`flex items-center gap-3 rounded-xl border-2 px-3 py-2.5 text-left transition-colors cursor-pointer ${
                method === m ? 'border-indigo-600 bg-indigo-50 text-indigo-900' : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
              }`}
            >
              <Icon className="h-6 w-6 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block font-bold">{label}</span>
                <span className="block text-sub text-slate-500">{hint}</span>
              </span>
              <kbd className="shrink-0 rounded border border-slate-300 bg-white px-1.5 text-xs text-slate-500">{key}</kbd>
            </button>
          ))}
        </div>

        {method === 'TRANSFER' && (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="shrink-0 text-sub font-bold text-slate-700">บัญชีที่ให้ลูกค้าโอนเข้า <span className="font-normal text-slate-500">(↑/↓)</span></div>
            {accounts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50 px-3 py-3 text-sub text-amber-800" data-testid="bill-share-no-bank">
                ยังไม่มีบัญชีธนาคาร เพิ่มได้ที่หน้า บัญชีธนาคาร (หลังร้าน) หรือเลือก &quot;เงินสด เก็บปลายทาง&quot;
              </div>
            ) : (
              <div ref={listRef} role="radiogroup" aria-label="บัญชีธนาคาร" className="min-h-0 max-h-[260px] space-y-2 overflow-y-auto p-0.5">
                {accounts.map((b) => {
                  const tag = QR_TAG[billQrKind(b, due)];
                  const on = b.id === bankId;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      data-bank-id={b.id}
                      data-testid="bill-share-bank"
                      onClick={() => setBankId(b.id)}
                      className={`flex w-full items-center gap-3 rounded-xl border-2 px-3 py-2 text-left cursor-pointer ${
                        on ? 'border-sky-600 bg-sky-50' : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <BankLogo account={b} size={36} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-bold text-slate-900">{b.bankName}</span>
                        <span className="block tabular-nums text-slate-700">{b.accountNumber}</span>
                        <span className="block truncate text-sub text-slate-500">{b.accountName}</span>
                      </span>
                      <span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold ${tag.cls}`}>{tag.text}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
          <Button type="button" variant="outline" data-bill-share-cancel="" onClick={closeBillShare}>
            ยกเลิก (Esc)
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            data-testid="bill-share-confirm"
            disabled={!canGo}
            onClick={() => void submit()}
            className={isLine ? 'bg-[#06C755] hover:bg-[#05b14c] text-white' : 'bg-indigo-600 hover:bg-indigo-700 text-white'}
          >
            {isLine ? <MessageCircle className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {isShop ? 'ส่งไลน์ร้าน' : isLine ? 'ส่ง LINE' : 'คัดลอกรูปบิล'} (Enter)
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
