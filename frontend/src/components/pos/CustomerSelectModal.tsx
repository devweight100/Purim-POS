'use client';

import { loadStoreSettings } from '@/lib/store-settings-storage';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useState, useEffect, useEffectEvent, useMemo } from 'react';
import { Search, UserPlus, MapPin, CheckCircle2 } from 'lucide-react';
import { useCartStore } from '@/lib/store/cart-store';
import { Customer, fetchCustomers, upsertCustomer } from '@/lib/customer-service';
import { LoadErrorState, errorMessage } from '@/components/common/LoadErrorState';
import { formatCurrency } from '@/lib/utils';
import { toast } from 'sonner';
import { cleanMapUrl } from '@shared/map-url';
import { useHasChanged } from '@/lib/pos/use-has-changed';
import { canUseWalkInLevel, usePosLevels } from '@/lib/pos/pos-add';
import type { PriceLevel } from '@shared/price-level';
import { useEnterSubmit } from '@/lib/keyboard/enter-submit';
import { MEMBER_PICKER_SCAN_EVENT, MEMBER_SEARCH_ID, START_DIALOG_CODE_EVENT, START_DIALOG_SCAN_EVENT, memberAddress, memberForScan, memberSearchText } from '@/lib/pos/member-scan';
import { currentScanBox } from '@/lib/pos/scan-burst';
import { isExactProductCode } from '@/lib/pos/pos-scan';
import { sellableProducts, useProductStore } from '@/lib/store/product-store';
import type { PendingAdd } from '@/lib/pos/pos-add';

/**
 * Start-of-bill mode (setting "เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง"; owner 2026-12-05: the window before a sale is the
 * same window as Ctrl+M, docs/pos-switch-drawer-member-change.md). The choice ends the start (finishStart): the
 * waiting items go into the cart.
 */
export interface StartOfBillMode {
  /** items scanned / clicked before the choice, added after it */
  pending: PendingAdd[];
  onMember: (customer: Customer) => void;
  onWalkIn: (level: PriceLevel) => void;
}

interface CustomerSelectModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** opened by the POS after a sale (setting posPickMemberAfterSale, docs/pos-member-picker.md) */
  autoOpened?: boolean;
  /** start of a new bill (PosStartDialog): Enter on an empty search / Esc = ลูกค้าทั่วไป ราคาปลีก, Alt+1..5 = walk-in level */
  start?: StartOfBillMode;
}

/** search box of the picker (focus rescue, scans) */
const SEARCH_ID = MEMBER_SEARCH_ID;
/**
 * Rows drawn at most (typing narrows the list). Every key typed into the search re-renders the list, and at the start
 * of a bill a scanner types its whole code there: drawing every member of a big shop made each key slow enough to cut
 * a scan in two.
 */
const MAX_MEMBER_ROWS = 60;

export function CustomerSelectModal({ open, onOpenChange, autoOpened = false, start }: CustomerSelectModalProps) {
  const [search, setSearch] = useState('');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [quickName, setQuickName] = useState('');
  const [quickPhone, setQuickPhone] = useState('');
  const [quickType, setQuickType] = useState<'INDIVIDUAL' | 'COMPANY'>('INDIVIDUAL');
  const [quickTaxId, setQuickTaxId] = useState('');
  const [quickPriceLevel, setQuickPriceLevel] = useState<number>(1);
  const [quickAddress, setQuickAddress] = useState('');
  const [quickMapUrl, setQuickMapUrl] = useState('');
  /** start of bill: a scanned code that is neither a product nor a member (shown in the search, with a note) */
  const [scanMiss, setScanMiss] = useState<string | null>(null);
  /** keyboard highlight in the member list */
  const [hi, setHi] = useState(0);
  const [hiMoved, setHiMoved] = useState(false);

  const cart = useCartStore();
  const levels = usePosLevels();
  const startMode = !!start;

  const [loadError, setLoadError] = useState<string | null>(null);
  const reloadData = async () => {
    try {
      setCustomers(await fetchCustomers());
      setLoadError(null);
    } catch (err) {
      setCustomers([]);
      setLoadError(errorMessage(err, 'ติดต่อเซิร์ฟเวอร์ไม่ได้'));
    }
  };

  const resetForm = () => {
    setSearch('');
    setHi(0);
    setHiMoved(false);
    setIsQuickAddOpen(false);
    setQuickName('');
    setQuickPhone('');
    setQuickType('INDIVIDUAL');
    setQuickTaxId('');
    setQuickPriceLevel(1);
    setQuickAddress('');
    setQuickMapUrl('');
    setScanMiss(null);
  };

  // opening or closing clears the search and the quick-add form
  const openChanged = useHasChanged(open);
  if (openChanged) resetForm();

  // load the customer list from the server when opening
  useEffect(() => {
    if (!open) return;
    const load = async () => {
      await reloadData();
    };
    void load();
  }, [open]);

  const handleModalClose = (isOpen: boolean) => {
    if (!isOpen) {
      resetForm();
    }
    onOpenChange(isOpen);
  };

  // name, phone, member code, tax id, company and address (the list is in memory: cheap)
  const searchable = useMemo(() => customers.map((c) => ({ c, text: memberSearchText(c) })), [customers]);
  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    if (!q) return customers;
    return searchable.filter((r) => r.text.includes(q)).map((r) => r.c);
  }, [customers, searchable, search]);

  // the search keeps the focus while the picker is open (a late focus return to the scan box, and after a sale the
  // payment dialog's focus return / the receipt print frame, may take it); only while nothing else in the picker has it
  useEffect(() => {
    if (!open) return;
    const rescue = () => {
      const input = document.getElementById(SEARCH_ID) as HTMLInputElement | null;
      if (!input) return;
      const a = document.activeElement as HTMLElement | null;
      const lost = !a || a === document.body || a.tagName === 'IFRAME' || a.hasAttribute('data-barcode-input') || !a.closest('[role="dialog"]');
      // start of bill: another dialog on top (a price popup) keeps its focus
      if (lost && startMode && document.querySelector('[role="dialog"]:not([data-testid="pos-start-dialog"]), [role="alertdialog"]')) return;
      if (lost) input.focus({ preventScroll: true });
    };
    // after a sale / at the start of a bill also a few timed checks (payment dialog focus return, receipt print frame)
    const timers = autoOpened || startMode ? [0, 60, 150, 400, 1000, 1800, 3000].map((ms) => setTimeout(rescue, ms)) : [];
    // always: a late "back to the scan box" (e.g. right after a scan) must not take the typing away from the search
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.hasAttribute?.('data-barcode-input')) setTimeout(rescue, 0);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => {
      timers.forEach(clearTimeout);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [open, autoOpened, startMode]);

  const handleSelect = (customer: Customer | null) => {
    if (start && customer) {
      start.onMember(customer);
      toast.success(`เลือกสมาชิก ${customer.name} (${levels.names[(customer.priceLevel || 1) as PriceLevel]})`);
      return;
    }
    if (!customer) {
      cart.setCustomer(null, '');
      toast.info('เปลี่ยนเป็นลูกค้าทั่วไป (Walk-in)');
    } else {
      cart.setCustomer(customer.id, customer.name, customer.priceLevel);
      toast.success(
        `เลือกลูกค้า: ${customer.name} (${levels.names[(customer.priceLevel || 1) as PriceLevel]} • แต้มสะสม ${customer.points || 0})`
      );
    }
    onOpenChange(false);
  };

  const handleWalkIn = (level: number) => {
    if (start) {
      start.onWalkIn(level as PriceLevel);
      return;
    }
    cart.setWalkInLevel(level);
    toast.info(`ลูกค้าทั่วไป · ${levels.names[level as PriceLevel]}`);
    onOpenChange(false);
  };

  // a scanned code that is not a product (POS scanner detector): member card / phone -> that member; anything else
  // is shown in the search so the cashier sees what was scanned
  const onScanned = useEffectEvent((code: string) => {
    if (isQuickAddOpen) return;
    // the scanner's first key may arrive a moment before the rest (then it is left in the search): try it with that
    const typed = (document.getElementById(SEARCH_ID) as HTMLInputElement | null)?.value || '';
    const member = memberForScan(customers, code) || (typed.length === 1 ? memberForScan(customers, typed + code) : null);
    if (member) {
      handleSelect(member);
      return;
    }
    const shown = typed.length === 1 ? typed + code : code;
    setSearch(shown);
    setHi(0);
    toast.warning(`ไม่พบสมาชิกหรือสินค้ารหัส "${shown}"`, { id: 'member-picker-scan' });
  });
  // start of bill: the POS already picked a member / added a product for the scan; what reaches here is neither
  const onStartScanMiss = useEffectEvent((code: string) => {
    setSearch(code);
    setHi(0);
    setScanMiss(code);
    toast.error(`ไม่พบสินค้าหรือสมาชิกรหัส ${code}`, { id: 'pos-start-scan-miss' });
    (document.getElementById(SEARCH_ID) as HTMLInputElement | null)?.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (!open) return;
    const on = (e: Event) => (startMode ? onStartScanMiss : onScanned)(String((e as CustomEvent).detail || ''));
    const event = startMode ? START_DIALOG_SCAN_EVENT : MEMBER_PICKER_SCAN_EVENT;
    window.addEventListener(event, on);
    return () => window.removeEventListener(event, on);
  }, [open, startMode]);

  // keyboard: ↑/↓ in the search box moves the highlight, Enter picks it (docs/pos-keyboard-scan.md)
  const rows = filtered.length > MAX_MEMBER_ROWS ? filtered.slice(0, MAX_MEMBER_ROWS) : filtered;
  const hiIndex = Math.min(hi, Math.max(0, rows.length - 1));
  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!rows.length) return;
      e.preventDefault();
      const next = (hiIndex + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      setHi(next);
      setHiMoved(true);
      document.querySelector(`[data-customer-row="${next}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (e.repeat) return;
      // start of bill: a whole product code typed (by hand, or a scan too slow for the scanner detector) + Enter = the
      // same as scanning it: ลูกค้าทั่วไป ราคาปลีก + that product (an exact member code still picks the member)
      const code = search.trim();
      if (start && code && !/\s/.test(code) && !memberForScan(customers, code)
        && isExactProductCode(sellableProducts(useProductStore.getState().products), code)) {
        setSearch('');
        window.dispatchEvent(new CustomEvent(START_DIALOG_CODE_EVENT, { detail: code }));
        return;
      }
      // Enter picks the highlighted member once something was typed or the highlight was moved
      if (rows.length && (search.trim() || hiMoved)) handleSelect(rows[hiIndex]);
      // start of bill: Enter on an empty search = ลูกค้าทั่วไป ราคาปลีก
      else if (start && !search.trim()) handleWalkIn(1);
      else if (start) toast.error(`ไม่พบสมาชิก "${search.trim()}"`);
    }
  };

  // start of bill: Alt+1..5 = ลูกค้าทั่วไป at that price level (anywhere in the window)
  const onStartKeyDown = (e: React.KeyboardEvent) => {
    if (!start || !e.altKey || !/^[1-5]$/.test(e.key)) return;
    const l = Number(e.key) as PriceLevel;
    if (!levels.used.includes(l)) return;
    e.preventDefault();
    handleWalkIn(l);
  };

  const handleQuickAdd = async () => {
    if (!quickName.trim()) {
      toast.error('กรุณากรอกชื่อลูกค้า / ชื่อบริษัท');
      return;
    }
    if (!quickPhone.trim()) {
      toast.error('กรุณากรอกเบอร์โทรศัพท์');
      return;
    }
    const map = cleanMapUrl(quickMapUrl);
    if (!map.ok) {
      toast.error(map.error);
      return;
    }

    try {
    const res = await upsertCustomer({
      type: quickType,
      name: quickName.trim(),
      phone: quickPhone.trim(),
      taxId: quickTaxId.trim(),
      priceLevel: quickPriceLevel as Customer['priceLevel'],
      ...(quickAddress.trim() ? { address: quickAddress.trim() } : {}),
      ...(map.value ? { mapUrl: map.value } : {}),
    });

    if (res.success) {
      toast.success(`เพิ่มลูกค้า "${res.customer.name}" สำเร็จ`);
      reloadData();
      handleSelect(res.customer);
      setQuickName('');
      setQuickPhone('');
      setQuickTaxId('');
      setQuickAddress('');
      setQuickMapUrl('');
      setIsQuickAddOpen(false);
    }
    } catch (error) { toast.error('บันทึกลูกค้าไม่ได้: ' + (error instanceof Error ? error.message : String(error))); }
  };

  // quick add form: Enter = บันทึก (the search box handles its own Enter)
  const onEnter = useEnterSubmit(handleQuickAdd, { disabled: !isQuickAddOpen });
  const first = start?.pending[0];

  return (
    <Dialog open={open} onOpenChange={handleModalClose}>
      <DialogContent
        onKeyDown={(e) => {
          onStartKeyDown(e);
          if (!e.defaultPrevented) onEnter(e);
        }}
        data-testid={startMode ? 'pos-start-dialog' : 'pos-member-picker'}
        // start of bill: after the choice, standby on the scan box (not back to whatever had the focus before)
        finalFocus={startMode ? () => (document.querySelector('[role="dialog"]:not([data-testid="pos-start-dialog"])') ? false : currentScanBox() ?? true) : undefined}
        className="flex flex-col gap-0 bg-white text-slate-900 border-slate-200 w-[calc(100vw-2rem)] sm:max-w-[920px] h-[min(820px,calc(100dvh-2rem))] p-0 overflow-hidden rounded-2xl shadow-2xl"
      >
        <DialogHeader className="border-b border-slate-200 pl-6 pr-16 py-4 bg-slate-50 shrink-0">
          <DialogTitle className="text-xl font-semibold text-slate-900 flex items-center gap-2.5">
            <UserPlus className="w-6 h-6 text-sky-500 shrink-0" />
            เลือกลูกค้าสมาชิก
          </DialogTitle>
          <DialogDescription className="text-sm text-slate-500 mt-0.5">
            {startMode ? (
              first ? (
                <>
                  เริ่มบิลใหม่ · รายการแรก <b className="font-medium text-slate-900">{first.product.name}</b>
                  {start.pending.length > 1 ? ` และอีก ${start.pending.length - 1} รายการ` : ''} จะใส่ตะกร้าหลังเลือก · Enter (ช่องค้นหาว่าง) หรือ Esc = ลูกค้าทั่วไป · {levels.names[1]}
                </>
              ) : (
                `เริ่มบิลใหม่ · เลือกสมาชิก หรือขายลูกค้าทั่วไปตามระดับราคา · สแกนสินค้าได้เลย = ลูกค้าทั่วไป ${levels.names[1]} · Enter (ช่องค้นหาว่าง) หรือ Esc = ลูกค้าทั่วไป · ${levels.names[1]}`
              )
            ) : autoOpened
              ? 'รับชำระเงินแล้ว · เลือกสมาชิกสำหรับบิลถัดไป (พิมพ์/สแกนรหัสสมาชิกหรือเบอร์โทร) · สแกนสินค้าได้เลย · Esc = ไม่ระบุสมาชิก'
              : 'เลือกลูกค้าสำหรับบิลนี้ เพื่อสะสมแต้ม ใช้วงเงินเครดิต และดึงระดับราคาขาย'}
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 min-h-0 flex flex-col gap-4 p-4 sm:p-5">
          {!isQuickAddOpen ? (
            <>
              {/* Search & Quick Add Toggle */}
              <div className="flex gap-2 shrink-0">
                <div className="relative flex-1 min-w-0">
                  <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                  <Input
                    id={SEARCH_ID}
                    placeholder="พิมพ์ค้นหาชื่อ, เบอร์โทร, รหัสสมาชิก, ที่อยู่, เลขผู้เสียภาษี..."
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setHi(0);
                    }}
                    onKeyDown={onSearchKeyDown}
                    aria-label="ค้นหาลูกค้า (↑/↓ เลือก · Enter = เลือกลูกค้า)"
                    className="pl-11 bg-slate-50 border-slate-300 h-12 text-base font-medium rounded-xl placeholder:font-normal"
                    autoFocus
                  />
                </div>
                <Button
                  onClick={() => setIsQuickAddOpen(true)}
                  size="lg"
                  className="shrink-0 h-12 rounded-xl"
                  title="สมัครสมาชิกด่วนหน้าร้าน"
                >
                  <UserPlus className="w-4 h-4" />
                  เพิ่มด่วน
                </Button>
              </div>

              {/* Customer List */}
              <div
                className="flex-1 min-h-0 border border-slate-200 rounded-xl overflow-y-auto overflow-x-hidden bg-white divide-y divide-slate-200/80"
                data-testid="pos-member-list"
              >
                {rows.map((c, idx) => {
                  const isCompany = c.type === 'COMPANY';
                  const isSelected = cart.customerId === c.id;
                  const isHi = idx === hiIndex && (!!search.trim() || hiMoved);
                  const address = memberAddress(c);

                  return (
                    <div
                      key={c.id}
                      data-customer-row={idx}
                      data-highlighted={isHi || undefined}
                      className={`px-4 py-3 cursor-pointer flex items-center gap-4 min-w-0 ${isHi ? 'ring-2 ring-inset ring-sky-500 ' : ''}${
                        isSelected ? 'bg-sky-50 border-l-4 border-l-sky-600' : 'hover:bg-slate-50'
                      }`}
                      onClick={() => handleSelect(c)}
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-baseline gap-2 min-w-0">
                          <span className="font-semibold text-slate-900 text-base truncate" title={c.name}>{c.name}</span>
                          <span className="text-sub text-muted-foreground shrink-0">{isCompany ? 'บริษัท' : 'บุคคล'}</span>
                        </div>
                        <div className="text-sm text-slate-600 flex items-center gap-x-3 gap-y-0.5 min-w-0 flex-wrap">
                          <span className="tabular-nums font-medium text-slate-800">{c.phone || '-'}</span>
                          {c.code && <span className="doc-no text-muted-foreground">{c.code}</span>}
                          {c.taxId && <span className="text-muted-foreground">Tax ID {c.taxId}</span>}
                          {c.creditLimit > 0 && (
                            <span className="text-muted-foreground">วงเงินเครดิต {formatCurrency(c.creditLimit)}</span>
                          )}
                        </div>
                        <div
                          className={`text-sm flex items-center gap-1.5 min-w-0 ${address ? 'text-slate-600' : 'text-subtle'}`}
                          title={address || undefined}
                          data-testid="pos-member-address"
                        >
                          <MapPin className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{address || 'ไม่มีที่อยู่'}</span>
                        </div>
                      </div>

                      {/* points and price level */}
                      <div className="flex flex-col items-end gap-0.5 shrink-0 text-right">
                        <span className="text-sm font-semibold text-slate-900 tabular-nums">{(c.points || 0).toLocaleString()} แต้ม</span>
                        <span className="text-sub text-muted-foreground">{levels.names[(c.priceLevel || 1) as PriceLevel]}</span>
                      </div>
                    </div>
                  );
                })}

                {filtered.length > rows.length && (
                  <div className="px-4 py-2.5 text-center text-xs text-slate-500" data-testid="pos-member-more">
                    แสดง {rows.length.toLocaleString()} จาก {filtered.length.toLocaleString()} รายการ · พิมพ์ชื่อ เบอร์โทร หรือรหัสสมาชิกเพื่อค้นหาเพิ่ม
                  </div>
                )}

                {loadError && (
                  <LoadErrorState message={loadError} onRetry={() => void reloadData()} className="m-3" />
                )}

                {!loadError && filtered.length === 0 && (
                  <div className="p-8 text-center text-slate-500 text-sm" data-testid={startMode ? 'pos-start-no-member' : undefined}>
                    {scanMiss && scanMiss === search ? <>สแกนรหัส {scanMiss}: ไม่พบสินค้าหรือสมาชิกนี้ · </> : null}
                    ไม่พบข้อมูลลูกค้าที่ค้นหา สามารถกดปุ่ม <b>&quot;เพิ่มด่วน&quot;</b> ด้านบนเพื่อสมัครสมาชิกได้ทันที
                  </div>
                )}
              </div>

              {/* Walk-in customer at a price level (no member): also clears the member */}
              <div className="space-y-2 shrink-0">
                <div className="text-sm font-medium text-slate-700">ลูกค้าทั่วไป (ไม่ระบุชื่อ) · ล้างการเลือกสมาชิก</div>
                <div className="flex flex-wrap gap-btn">
                  {levels.used.map((l) => (
                    <Button
                      key={l}
                      variant={(startMode ? l === 1 : !cart.customerId && cart.priceLevel === l) ? 'default' : 'outline'}
                      data-testid={startMode ? `pos-start-level-${l}` : `pos-walkin-btn-${l}`}
                      disabled={!canUseWalkInLevel(l)}
                      title={canUseWalkInLevel(l) ? (startMode ? `Alt+${l}` : undefined) : 'ต้องมีสิทธิ์ให้ส่วนลด'}
                      onClick={() => handleWalkIn(l)}
                    >
                      ลูกค้าทั่วไป · {levels.names[l]}
                      {startMode && <span className="text-xs font-normal opacity-75">Alt+{l}</span>}
                    </Button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            /* Quick Add Customer Form */
            <div className="space-y-3.5 text-sm overflow-y-auto min-h-0">
              <div className="font-black text-slate-900 text-base flex items-center justify-between">
                <span>สมัครสมาชิกลูกค้าใหม่ (ด่วน)</span>
                <button
                  type="button"
                  onClick={() => setIsQuickAddOpen(false)}
                  className="text-sm font-bold text-slate-400 hover:text-slate-600"
                >
                  ย้อนกลับ
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setQuickType('INDIVIDUAL')}
                  className={`p-2.5 rounded-xl border text-sm font-bold text-center transition-all ${
                    quickType === 'INDIVIDUAL'
                      ? 'border-sky-500 bg-sky-50 text-sky-800 ring-2 ring-sky-400/30'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  👤 บุคคลธรรมดา
                </button>
                <button
                  type="button"
                  onClick={() => setQuickType('COMPANY')}
                  className={`p-2.5 rounded-xl border text-sm font-bold text-center transition-all ${
                    quickType === 'COMPANY'
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-800 ring-2 ring-indigo-400/30'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  🏢 นิติบุคคล/บริษัท
                </button>
              </div>

              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 text-sm">ชื่อลูกค้า / ชื่อบริษัท *</label>
                <Input
                  value={quickName}
                  onChange={(e) => setQuickName(e.target.value)}
                  placeholder="เช่น คุณสมศรี / บริษัท ปุริม จำกัด"
                  className="h-11 text-sm font-medium rounded-xl"
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 text-sm">เบอร์โทรศัพท์ *</label>
                  <Input
                    value={quickPhone}
                    onChange={(e) => setQuickPhone(e.target.value)}
                    placeholder="เช่น 081-999-8888"
                    className="h-11 font-mono text-sm rounded-xl"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 text-sm">เลขผู้เสียภาษี (Tax ID)</label>
                  <Input
                    maxLength={13}
                    value={quickTaxId}
                    onChange={(e) => setQuickTaxId(e.target.value)}
                    placeholder="13 หลัก (ถ้ามี)"
                    className="h-11 font-mono text-sm rounded-xl"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="quick-member-address" className="font-bold text-slate-700 text-sm">ที่อยู่ (ถ้ามี)</label>
                <Input
                  id="quick-member-address"
                  data-testid="quick-member-address"
                  maxLength={500}
                  value={quickAddress}
                  onChange={(e) => setQuickAddress(e.target.value)}
                  placeholder="บ้านเลขที่ ถนน ตำบล อำเภอ จังหวัด"
                  className="h-11 text-sm rounded-xl"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="quick-member-map" className="font-bold text-slate-700 text-sm">ลิงก์แผนที่ (Google Maps)</label>
                <Input
                  id="quick-member-map"
                  data-testid="quick-member-map"
                  inputMode="url"
                  maxLength={600}
                  value={quickMapUrl}
                  onChange={(e) => setQuickMapUrl(e.target.value)}
                  placeholder="วางลิงก์จากปุ่มแชร์ใน Google Maps เช่น https://maps.app.goo.gl/..."
                  className="h-11 text-sm rounded-xl"
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 text-sm">ระดับราคาขายเริ่มต้น</label>
                <select
                  value={quickPriceLevel}
                  onChange={(e) => setQuickPriceLevel(Number(e.target.value))}
                  className="w-full h-11 rounded-xl border border-slate-300 bg-white px-3 font-bold text-slate-800 text-sm outline-none"
                >
                  {([1, 2, 3, 4, 5] as PriceLevel[]).filter((l) => l <= (loadStoreSettings().priceLevelCount ?? 5)).map((l) => (
                    <option key={l} value={l}>ราคา {l} · {levels.names[l]}</option>
                  ))}
                </select>
              </div>

              <div className="flex gap-2 pt-2">
                <Button
                  variant="outline"
                  onClick={() => setIsQuickAddOpen(false)}
                  className="flex-1 h-9 text-xs"
                >
                  ยกเลิก
                </Button>
                <Button
                  onClick={handleQuickAdd}
                  className="flex-1 bg-sky-500 hover:bg-sky-600 text-white font-bold h-9 text-xs"
                >
                  <CheckCircle2 className="w-4 h-4 mr-1" /> บันทึกและเลือกลูกค้า
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
