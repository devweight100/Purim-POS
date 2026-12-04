'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, UserRound, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { fetchCustomers, loadCustomers, type Customer } from '@/lib/customer-service';
import { useCartStore } from '@/lib/store/cart-store';
import { canUseWalkInLevel, finishStart, usePosLevels, usePosStart } from '@/lib/pos/pos-add';
import { START_DIALOG_SCAN_EVENT } from '@/lib/pos/member-scan';
import { currentScanBox } from '@/lib/pos/scan-burst';
import { useHasChanged } from '@/lib/pos/use-has-changed';
import type { PriceLevel } from '@shared/price-level';

/**
 * Start-of-bill choice (setting "เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง", docs/pos-price-level.md,
 * docs/pos-scan-focus-and-start-member.md): opens by itself when a new empty bill begins (fallback: the first item of a
 * new bill opens it and waits). Keyboard: type to search members, ↑/↓ + Enter picks one; Enter on an empty search (or
 * Escape) = ลูกค้าทั่วไป · ราคาปลีก; Tab reaches the walk-in level buttons (Alt+1..5). Scans (use-pos-controller.ts):
 * a member card picks the member, a product = ลูกค้าทั่วไป ราคาปลีก + that product, any other code shows here.
 */
export function PosStartDialog() {
  const open = usePosStart((s) => s.open);
  const pending = usePosStart((s) => s.pending);
  const { names, used } = usePosLevels();
  const [search, setSearch] = useState('');
  const [customers, setCustomers] = useState<Customer[]>(() => loadCustomers());
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  /** a scanned code that is neither a product nor a member (shown under the search) */
  const [scanMiss, setScanMiss] = useState<string | null>(null);

  // every opening starts with an empty search
  const openChanged = useHasChanged(open);
  if (openChanged) {
    setSearch('');
    setActive(0);
    setScanMiss(null);
  }

  // a scanned code that is no product and no member: into the search, with a notice (not lost, not hidden)
  useEffect(() => {
    if (!open) return;
    const onScan = (e: Event) => {
      const code = String((e as CustomEvent).detail || '');
      setSearch(code);
      setActive(0);
      setScanMiss(code);
      toast.error(`ไม่พบสินค้าหรือสมาชิกรหัส ${code}`, { id: 'pos-start-scan-miss' });
      inputRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener(START_DIALOG_SCAN_EVENT, onScan);
    return () => window.removeEventListener(START_DIALOG_SCAN_EVENT, onScan);
  }, [open]);

  // the search keeps the focus while the dialog is open: a late focus return (the payment dialog after a sale, the
  // receipt print frame, a "back to the scan box") must not take the typing away
  useEffect(() => {
    if (!open) return;
    const rescue = () => {
      const input = inputRef.current;
      const a = document.activeElement as HTMLElement | null;
      if (!input || !input.isConnected) return;
      const lost = !a || a === document.body || a.tagName === 'IFRAME' || a.hasAttribute('data-barcode-input') || !a.closest('[data-testid="pos-start-dialog"]');
      // another dialog on top (a price popup, the unknown-code alert is not one) keeps its focus
      if (lost && !document.querySelector('[role="dialog"]:not([data-testid="pos-start-dialog"]), [role="alertdialog"]')) input.focus({ preventScroll: true });
    };
    const timers = [60, 200, 500, 1000, 1800].map((ms) => setTimeout(rescue, ms));
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.hasAttribute?.('data-barcode-input') || t?.tagName === 'IFRAME') setTimeout(rescue, 0);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => {
      timers.forEach(clearTimeout);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetchCustomers().then((list) => alive && setCustomers(list), () => undefined);
    return () => {
      alive = false;
    };
  }, [open]);

  const results = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return customers
      .filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q) || (c.code || '').toLowerCase().includes(q))
      .slice(0, 6);
  }, [customers, search]);

  const close = () => {
    setSearch('');
    setActive(0);
  };

  const pickMember = (c: Customer) => {
    useCartStore.getState().setCustomer(c.id, c.name, c.priceLevel);
    close();
    finishStart();
  };
  const pickWalkIn = (level: PriceLevel) => {
    if (!canUseWalkInLevel(level)) {
      toast.error('ขายราคานี้ให้ลูกค้าทั่วไปต้องมีสิทธิ์ให้ส่วนลด (ตั้งค่า > การขายและใบเสร็จ)');
      return;
    }
    useCartStore.getState().setWalkInLevel(level);
    close();
    finishStart();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.altKey && /^[1-5]$/.test(e.key)) {
      const l = Number(e.key) as PriceLevel;
      if (used.includes(l)) {
        e.preventDefault();
        pickWalkIn(l);
      }
      return;
    }
    if (e.target !== inputRef.current) return;
    if (e.key === 'ArrowDown' && results.length) {
      e.preventDefault();
      setActive((a) => Math.min(results.length - 1, a + 1));
    } else if (e.key === 'ArrowUp' && results.length) {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.repeat) return;
      if (results.length) pickMember(results[Math.min(active, results.length - 1)]);
      else if (!search.trim()) pickWalkIn(1);
      else toast.error(`ไม่พบสมาชิก "${search.trim()}"`);
    }
  };

  const first = pending[0];
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        // Escape / outside click = the default: walk-in, retail (the waiting item still goes in)
        if (!o && usePosStart.getState().open) pickWalkIn(1);
      }}
    >
      <DialogContent
        className="w-[95vw] sm:max-w-xl"
        data-testid="pos-start-dialog"
        initialFocus={inputRef}
        // after the choice: standby on the scan box (not back to whatever had the focus before)
        finalFocus={() => (document.querySelector('[role="dialog"]:not([data-testid="pos-start-dialog"])') ? false : currentScanBox() ?? true)}
        onKeyDown={onKeyDown}
      >
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">เริ่มบิลใหม่: ลูกค้าและราคา</DialogTitle>
          <DialogDescription>
            {first ? (
              <>
                รายการแรก <b className="font-medium text-slate-900">{first.product.name}</b>
                {pending.length > 1 ? ` และอีก ${pending.length - 1} รายการ` : ''} จะใส่ตะกร้าหลังเลือก
              </>
            ) : (
              'เลือกสมาชิก หรือขายลูกค้าทั่วไปตามระดับราคา · สแกนสินค้าได้เลย = ลูกค้าทั่วไป ราคาปลีก'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <label htmlFor="pos-start-search" className="text-sm font-medium text-slate-700">สมาชิก</label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <Input
              id="pos-start-search"
              ref={inputRef}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setActive(0);
              }}
              placeholder="ค้นหาชื่อ เบอร์โทร หรือรหัสสมาชิก (สแกนบัตรสมาชิกได้)"
              className="h-11 pl-9 text-base"
              autoComplete="off"
            />
          </div>
          {results.length > 0 && (
            <ul className="max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200" role="listbox" aria-label="สมาชิกที่ค้นพบ">
              {results.map((c, i) => (
                <li key={c.id} role="option" aria-selected={i === active}>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => pickMember(c)}
                    onMouseEnter={() => setActive(i)}
                    className={cn('flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left', i === active ? 'bg-sky-50' : 'hover:bg-slate-50')}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-slate-900">{c.name}</span>
                      <span className="block text-sub text-muted-foreground">{c.phone || '-'}{c.code ? ` · ${c.code}` : ''}</span>
                    </span>
                    <span className="shrink-0 text-sub text-muted-foreground">{names[c.priceLevel as PriceLevel] ?? `ราคา ${c.priceLevel}`}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {search.trim() && results.length === 0 && (
            <p className="text-sub text-muted-foreground" data-testid="pos-start-no-member">
              {scanMiss && scanMiss === search ? `สแกนรหัส ${scanMiss}: ไม่พบสินค้าหรือสมาชิกนี้` : 'ไม่พบสมาชิก'}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <div className="text-sm font-medium text-slate-700">ลูกค้าทั่วไป (ไม่ระบุชื่อ)</div>
          <div className={cn('grid gap-btn', used.length > 3 ? 'grid-cols-2 sm:grid-cols-3' : used.length === 3 ? 'grid-cols-3' : 'grid-cols-2')}>
            {used.map((l) => {
              const allowed = canUseWalkInLevel(l);
              return (
                <button
                  key={l}
                  type="button"
                  data-testid={`pos-start-level-${l}`}
                  disabled={!allowed}
                  onClick={() => pickWalkIn(l)}
                  title={allowed ? `Alt+${l}` : 'ต้องมีสิทธิ์ให้ส่วนลด'}
                  className={cn(
                    'flex min-h-16 flex-col items-center justify-center gap-0.5 rounded-xl border px-3 py-2 text-center outline-none transition-colors',
                    'focus-visible:ring-3 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-50',
                    l === 1 ? 'border-indigo-300 bg-indigo-50 text-indigo-900 hover:bg-indigo-100' : 'border-slate-300 bg-white text-slate-900 hover:bg-slate-50',
                  )}
                >
                  <span className="flex items-center gap-1.5 text-sub text-muted-foreground">
                    {l === 1 ? <UserRound className="size-3.5" /> : <Users className="size-3.5" />}
                    ลูกค้าทั่วไป · Alt+{l}
                  </span>
                  <span className="text-base font-semibold">{names[l]}</span>
                </button>
              );
            })}
          </div>
          <p className="text-sub text-muted-foreground">Enter (ช่องค้นหาว่าง) หรือ Esc = ลูกค้าทั่วไป · {names[1]}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
