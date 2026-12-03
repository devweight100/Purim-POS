'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import { SlidersHorizontal, CheckCircle2 } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/common/SearchableSelect';
import { isSellable, useProductStore } from '@/lib/store/product-store';
import { formatQty, isValidQty, mulQty, qtyInputMode, qtyStep, useAllowDecimalQty } from '@/lib/qty';
import { errorMessage } from '@/components/common/LoadErrorState';
import {
  adjustClaimStock,
  claimStockUnitOptions,
  fetchClaimStockCurrent,
  nextField,
  CLAIM_STOCK_KIND_LABEL,
  type ClaimStockCurrent,
} from '@/lib/claim-stock-service';
import { claimStockAdjust, CLAIM_STOCK_ADJUST_KINDS, CLAIM_STOCK_REASONS, type ClaimStockAdjustKind } from '@shared/claim-stock';

const UNKNOWN = 'UNKNOWN';
const OTHER = '__other';

export interface ClaimStockAdjustTarget {
  productId: string;
  productName: string;
  sku: string;
  supplierId: string;
}

/**
 * ปรับสต๊อกของเสีย (docs/claim-stock-supplier-and-adjust.md): ADD / SUB / SET of a product + supplier's defective
 * stock, like the normal stock adjustment. Keyboard first: focus starts on the type, Enter moves to the next field and
 * confirms on the last one, Esc closes. The server re-checks everything (permission, "never below 0", normal stock).
 */
export function ClaimStockAdjustDialog({
  open,
  onOpenChange,
  target,
  suppliers,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** opened from a product row (product + supplier fixed as defaults); null = pick a product */
  target: ClaimStockAdjustTarget | null;
  suppliers: Array<{ id: string; name: string; isActive?: boolean }>;
  onSaved: () => void;
}) {
  const allowDecimal = useAllowDecimalQty();
  const products = useProductStore((s) => s.products);
  const [kind, setKind] = useState<ClaimStockAdjustKind>('ADD');
  const [productId, setProductId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [unitFactor, setUnitFactor] = useState(1);
  const [qty, setQty] = useState('');
  const [reasonPick, setReasonPick] = useState('');
  const [reasonText, setReasonText] = useState('');
  const [deduct, setDeduct] = useState(false);
  const [current, setCurrent] = useState<ClaimStockCurrent | null>(null);
  const [saving, setSaving] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // reset on open
  const [openSeen, setOpenSeen] = useState(false);
  if (open !== openSeen) {
    setOpenSeen(open);
    if (open) {
      setKind('ADD');
      setProductId(target?.productId || '');
      setSupplierId(target?.supplierId && target.supplierId !== UNKNOWN ? target.supplierId : '');
      setUnitFactor(1);
      setQty('');
      setReasonPick('');
      setReasonText('');
      setDeduct(false);
      setCurrent(null);
    }
  }

  useEffect(() => {
    if (open && products.length === 0) void useProductStore.getState().fetchProducts();
  }, [open, products.length]);

  // the product's resolved supplier and its defective stock per supplier
  useEffect(() => {
    if (!open || !productId) return;
    let cancelled = false;
    fetchClaimStockCurrent(productId)
      .then((c) => {
        if (cancelled) return;
        setCurrent(c);
        // a product picked here: default to its resolved supplier (a row keeps its own)
        if (!target || target.productId !== productId) setSupplierId(c.supplierId !== UNKNOWN ? c.supplierId : '');
      })
      .catch((err) => !cancelled && toast.error(errorMessage(err, 'โหลดยอดสต๊อกของเสียไม่สำเร็จ')));
    return () => {
      cancelled = true;
    };
  }, [open, productId, target]);

  const product = products.find((p) => p.id === productId) || null;
  const units = useMemo(() => claimStockUnitOptions(product ? { unit: product.unit, packagingUnits: product.packagingUnits } : { unit: current?.baseUnitName }), [product, current?.baseUnitName]);
  const unit = units.find((u) => u.factor === unitFactor) || units[0];
  const baseUnitName = units[0].unitName;
  const productOptions = useMemo(
    () => products.filter((p) => isSellable(p) || p.id === productId).map((p) => ({ value: p.id, label: `[${p.sku || '-'}] ${p.name}` })),
    [products, productId],
  );
  const supplierOptions = useMemo(
    () => suppliers.filter((s) => s.isActive !== false || s.id === supplierId).map((s) => ({ value: s.id, label: s.name })),
    [suppliers, supplierId],
  );

  const currentQty = current ? current.bySupplier.find((r) => r.supplierId === (supplierId || UNKNOWN))?.quantity ?? 0 : null;
  const qtyNum = qty.trim() === '' ? NaN : Number(qty);
  const qtyValid = isValidQty(qtyNum, { allowDecimal, min: kind === 'SET' ? 'nonneg' : 'positive' });
  const baseQty = qtyValid ? mulQty(qtyNum, unit.factor) : NaN;
  const preview = currentQty !== null && qtyValid ? claimStockAdjust(kind, currentQty, baseQty, baseUnitName) : null;
  const reason = reasonPick === OTHER ? reasonText.trim() : reasonPick;
  const normalStock = product ? Number(product.stock ?? 0) : null;
  const deductShort = kind === 'ADD' && deduct && qtyValid && normalStock !== null && baseQty > normalStock;
  const canSave = !!productId && qtyValid && !!reason && !preview?.error && !deductShort && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      const row = await adjustClaimStock({
        productId,
        kind,
        quantity: qtyNum,
        unitFactor: unit.factor,
        reason,
        supplierId: supplierId || undefined,
        deductFromStock: kind === 'ADD' ? deduct : undefined,
      });
      toast.success(`บันทึก ${row.adjustNumber} แล้ว: ${row.productName} ${formatQty(row.previousQuantity)} ➔ ${formatQty(row.newQuantity)} ${row.baseUnitName}`);
      if (deduct) void useProductStore.getState().fetchProducts();
      onOpenChange(false);
      onSaved();
    } catch (err) {
      toast.error(errorMessage(err, 'ปรับสต๊อกของเสียไม่สำเร็จ'));
    } finally {
      setSaving(false);
    }
  };

  /** Enter: next field; on the last field it confirms. Buttons keep their own Enter; an open list keeps it too. */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' || e.defaultPrevented || e.nativeEvent.isComposing || e.altKey || e.shiftKey || e.repeat) return;
    const el = e.target as HTMLElement;
    if (el.tagName === 'BUTTON' || el.tagName === 'A') return;
    const root = bodyRef.current;
    if (!root) return;
    const fields = Array.from(root.querySelectorAll<HTMLElement>('[data-adj-field], [data-adj-combo] input')).filter(
      (f) => !(f as HTMLInputElement).disabled && f.offsetParent !== null && (f.getAttribute('type') !== 'radio' || (f as HTMLInputElement).checked),
    );
    const own = el;
    e.preventDefault();
    const next = e.ctrlKey || e.metaKey ? null : nextField(fields, fields.includes(own) ? own : null);
    if (next) {
      next.focus();
      if (next instanceof HTMLInputElement && next.type !== 'checkbox' && next.type !== 'radio') next.select();
    } else {
      void save();
    }
  };

  const reasons = CLAIM_STOCK_REASONS[kind];
  const qtyLabel = kind === 'ADD' ? 'จำนวนที่เพิ่มเข้าสต๊อกของเสีย *' : kind === 'SUB' ? 'จำนวนที่ลดออกจากสต๊อกของเสีย *' : 'จำนวนที่ตรวจนับได้จริง *';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[95vw] sm:w-[560px] max-w-[560px] max-h-[92vh] flex flex-col gap-0 p-0 overflow-hidden"
        initialFocus={() => bodyRef.current?.querySelector<HTMLElement>('[data-adj-field][type="radio"]:checked') ?? true}
        data-testid="claim-stock-adjust-dialog"
      >
        <DialogHeader className="border-b border-slate-200 px-6 py-4 pr-14 bg-indigo-50/70 shrink-0">
          <DialogTitle className="flex items-center gap-2 text-section font-semibold text-fg">
            <SlidersHorizontal className="w-5 h-5 text-indigo-600 shrink-0" />
            ปรับสต๊อกของเสีย
          </DialogTitle>
        </DialogHeader>

        <div ref={bodyRef} onKeyDown={onKeyDown} className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-bold text-slate-700 mb-1.5">ประเภทการปรับ *</legend>
            <div className="grid grid-cols-3 gap-2" role="radiogroup">
              {CLAIM_STOCK_ADJUST_KINDS.map((k) => (
                <label
                  key={k}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-2 py-2 text-xs sm:text-sm font-medium cursor-pointer text-center has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-indigo-400 ${
                    kind === k ? 'border-indigo-500 bg-indigo-50 text-indigo-900' : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="claim-stock-kind"
                    value={k}
                    checked={kind === k}
                    onChange={() => {
                      setKind(k);
                      setReasonPick('');
                    }}
                    className="accent-indigo-600 shrink-0"
                    data-adj-field
                  />
                  <span>{CLAIM_STOCK_KIND_LABEL[k]}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="space-y-1.5">
            <label htmlFor="adj-product" className="text-xs font-bold text-slate-700 block">สินค้า *</label>
            {target ? (
              <p id="adj-product" className="text-sm font-medium text-fg">
                <span className="doc-no text-muted-foreground mr-2">{target.sku || '-'}</span>
                {target.productName}
              </p>
            ) : (
              <div data-adj-combo>
              <SearchableSelect
                id="adj-product"
                value={productId}
                options={productOptions}
                onChange={(v) => {
                  setProductId(v);
                  setUnitFactor(1);
                  setCurrent(null);
                }}
                placeholder="พิมพ์ชื่อสินค้า / SKU เพื่อค้นหา"
                testId="adj-product"
              />
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="adj-supplier" className="text-xs font-bold text-slate-700 block">ผู้จำหน่าย</label>
            <div data-adj-combo>
            <SearchableSelect
              id="adj-supplier"
              value={supplierId}
              options={supplierOptions}
              onChange={setSupplierId}
              emptyLabel="ไม่ระบุผู้จำหน่าย"
              testId="adj-supplier"
            />
            </div>
            {current && (
              <p className="text-sub text-muted-foreground">
                ผู้จำหน่ายของสินค้านี้ตามระบบ: {current.supplierName}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_160px] gap-3">
            <div className="space-y-1.5">
              <label htmlFor="adj-qty" className="text-xs font-bold text-slate-700 block">{qtyLabel}</label>
              <Input
                id="adj-qty"
                type="number"
                min="0"
                step={qtyStep(allowDecimal)}
                inputMode={qtyInputMode(allowDecimal)}
                placeholder="ระบุจำนวน"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                data-adj-field
                data-testid="adj-qty"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="adj-unit" className="text-xs font-bold text-slate-700 block">หน่วย</label>
              <select
                id="adj-unit"
                value={unit.factor}
                onChange={(e) => setUnitFactor(Number(e.target.value))}
                className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-fg outline-none focus:border-primary"
                data-adj-field
              >
                {units.map((u) => (
                  <option key={u.factor} value={u.factor}>
                    {u.unitName}{u.factor > 1 ? ` (${u.factor} ${baseUnitName})` : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm flex flex-wrap items-center justify-between gap-2" data-testid="adj-preview">
            <span className="text-muted-foreground">สต๊อกของเสียของผู้จำหน่ายนี้</span>
            <span className="tabular-nums font-medium text-fg">
              {currentQty === null ? '-' : formatQty(currentQty, { grouping: true })}
              {preview && !preview.error && <> ➔ <span className="text-ok">{formatQty(preview.after, { grouping: true })}</span></>}
              {' '}{baseUnitName}
            </span>
            {preview?.error && <p className="w-full text-sub font-medium text-danger" role="alert">{preview.error}</p>}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="adj-reason" className="text-xs font-bold text-slate-700 block">เหตุผล *</label>
            <select
              id="adj-reason"
              value={reasonPick}
              onChange={(e) => setReasonPick(e.target.value)}
              className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-fg outline-none focus:border-primary"
              data-adj-field
            >
              <option value="">-- เลือกเหตุผล --</option>
              {reasons.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
              <option value={OTHER}>อื่นๆ (พิมพ์เหตุผลเอง)</option>
            </select>
            {reasonPick === OTHER && (
              <Input
                id="adj-reason-text"
                placeholder="พิมพ์เหตุผลการปรับ"
                maxLength={300}
                value={reasonText}
                onChange={(e) => setReasonText(e.target.value)}
                data-adj-field
                data-testid="adj-reason-text"
              />
            )}
          </div>

          {kind === 'ADD' && (
            <div className="space-y-1">
              <label className="flex items-start gap-2 text-sm text-fg cursor-pointer">
                <input
                  type="checkbox"
                  checked={deduct}
                  onChange={(e) => setDeduct(e.target.checked)}
                  className="mt-1 accent-indigo-600"
                  data-adj-field
                  data-testid="adj-deduct"
                />
                <span>
                  หักจากสต๊อกสินค้าปกติ
                  <span className="block text-sub text-muted-foreground">
                    ย้ายสินค้าออกจากสต๊อกขาย (ตัดแบบ FIFO เหมือนการปรับลดปกติ){normalStock !== null ? ` · สต๊อกปกติคงเหลือ ${formatQty(normalStock, { grouping: true })} ${baseUnitName}` : ''}
                  </span>
                </span>
              </label>
              {deductShort && <p className="text-sub font-medium text-danger" role="alert">สต๊อกสินค้าปกติไม่พอให้หัก</p>}
            </div>
          )}
        </div>

        <div className="border-t border-slate-200 px-6 py-4 bg-slate-50 shrink-0 flex flex-wrap items-center justify-between gap-2">
          <span className="text-sub text-muted-foreground">Enter = ช่องถัดไป / ยืนยัน · Esc = ปิด</span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>ยกเลิก</Button>
            <Button onClick={() => void save()} disabled={!canSave} data-testid="adj-save">
              <CheckCircle2 className="w-4 h-4 mr-1.5" />
              {saving ? 'กำลังบันทึก...' : 'ยืนยันปรับสต๊อกของเสีย'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
