'use client';

/**
 * POS "เลือกสี / ลาย" (docs/product-variant-options.md; owner 2026-12-21: "สินค้าบางอย่างที่บาร์โค้ดเดียวกันแต่มีหลายสี
 * หรือลาย ต้องให้มีตัวเลือก … พอเลือกแล้วให้แสดงลายหรือสีเป็นเหมือนโน้ตพร้อมจำนวนแต่ละสีหรือลาย ถ้าไม่เลือกคือคละสีคละลาย").
 *
 * One row per option of the line's product with − / number / +. What is not picked stays mixed ("คละ"). Picking more
 * than the line raises the line's quantity to the total picked (the cashier counts the goods by colour).
 * Keys: digits type into the row (also on the Thai layout), ↑/↓ move between rows, + / − change the row,
 * Enter saves, Esc closes.
 */
import { useRef, useState } from 'react';
import { Minus, Palette, Plus } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useCartStore } from '@/lib/store/cart-store';
import { useHasChanged } from '@/lib/pos/use-has-changed';
import { useEnterSubmit } from '@/lib/keyboard/enter-submit';
import { readPadKey } from '@/lib/keyboard/pad-keys';
import { OWN_DIGITS_ATTR } from '@/lib/keyboard/pad-field';
import { lineVariantOptions, useVariantPicker } from '@/lib/pos/variant-picker-store';
import { variantPicksNote, type VariantPick } from '@shared/variant-picks';
import { formatQty } from '@/lib/qty';

const MAX_ROW = 9999;

export function VariantPickDialog({ onClosed }: { onClosed?: () => void }) {
  const target = useVariantPicker((s) => s.target);
  const setTarget = useVariantPicker((s) => s.setTarget);
  const item = useCartStore((s) => (target ? s.items.find((i) => i.productId === target.productId && i.unitId === target.unitId) : undefined));
  const options = item ? lineVariantOptions(item) : [];
  const [draft, setDraft] = useState<Record<string, number>>({});
  const rowRefs = useRef<(HTMLInputElement | null)[]>([]);

  // on opening: the line's current picks
  if (useHasChanged(target ? `${target.productId}|${target.unitId}` : '') && target) {
    const next: Record<string, number> = {};
    for (const p of item?.variantPicks ?? []) next[p.name] = p.qty;
    setDraft(next);
  }

  const open = !!target && !!item && options.length > 0;
  const close = () => {
    setTarget(null);
    onClosed?.();
  };
  const picked = options.reduce((s, o) => s + (draft[o] || 0), 0);
  const lineQty = item?.quantity ?? 0;
  const newQty = Math.max(lineQty, picked);
  const picks: VariantPick[] = options.filter((o) => (draft[o] || 0) > 0).map((o) => ({ name: o, qty: draft[o] }));

  const save = () => {
    if (!item) return;
    const cart = useCartStore.getState();
    if (picked > lineQty) cart.updateQuantity(item.productId, picked, item.unitId);
    cart.setItemVariantPicks(item.productId, item.unitId, picks);
    close();
  };
  const onEnter = useEnterSubmit(save);
  const setRow = (name: string, qty: number) => setDraft((d) => ({ ...d, [name]: Math.max(0, Math.min(MAX_ROW, Math.floor(qty) || 0)) }));
  const focusRow = (i: number) => {
    const el = rowRefs.current[Math.max(0, Math.min(options.length - 1, i))];
    el?.focus();
    el?.select();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent
        onKeyDown={onEnter}
        initialFocus={() => rowRefs.current[0] ?? null}
        data-testid="variant-pick-dialog"
        className="sm:max-w-[480px] bg-white border-slate-200 text-slate-900"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Palette className="h-5 w-5 text-sky-600" /> เลือกสี / ลาย</DialogTitle>
          <DialogDescription className="text-slate-600">
            {item?.name} · ในบิล {formatQty(lineQty)} {item?.unitName} · ไม่เลือก = คละสีคละลาย
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[50vh] space-y-2 overflow-y-auto pr-1" {...{ [OWN_DIGITS_ATTR]: '' }}>
          {options.map((name, i) => {
            const qty = draft[name] || 0;
            return (
              <div key={name} data-testid="variant-pick-row" className={`flex items-center gap-3 rounded-xl border px-3 py-2 ${qty > 0 ? 'border-sky-300 bg-sky-50' : 'border-slate-200'}`}>
                <span className="min-w-0 flex-1 truncate text-base font-semibold">{name}</span>
                <Button type="button" variant="outline" size="icon" aria-label={`ลด ${name}`} className="h-11 w-11 shrink-0" onClick={() => setRow(name, qty - 1)} disabled={qty <= 0}>
                  <Minus className="h-4 w-4" />
                </Button>
                <input
                  ref={(el) => { rowRefs.current[i] = el; }}
                  aria-label={`จำนวน ${name}`}
                  data-testid="variant-pick-qty"
                  inputMode="numeric"
                  value={qty ? String(qty) : ''}
                  placeholder="0"
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setRow(name, Number(e.target.value.replace(/\D/g, '')))}
                  onKeyDown={(e) => {
                    const pad = readPadKey(e.nativeEvent);
                    if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(i + 1); return; }
                    if (e.key === 'ArrowUp') { e.preventDefault(); focusRow(i - 1); return; }
                    if (e.key === '+' || e.code === 'NumpadAdd') { e.preventDefault(); setRow(name, qty + 1); return; }
                    if (e.key === '-' || e.code === 'NumpadSubtract') { e.preventDefault(); setRow(name, qty - 1); return; }
                    // digits from the physical keys (the Thai layout types letters there)
                    if (pad?.kind === 'digit') {
                      e.preventDefault();
                      const el = e.currentTarget;
                      const all = el.selectionStart === 0 && el.selectionEnd === el.value.length;
                      setRow(name, Number(`${all ? '' : el.value}${pad.digit}`));
                    }
                  }}
                  className="h-11 w-20 shrink-0 rounded-lg border border-slate-300 text-center text-lg font-bold tabular-nums outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-200"
                />
                <Button type="button" variant="outline" size="icon" aria-label={`เพิ่ม ${name}`} className="h-11 w-11 shrink-0" onClick={() => setRow(name, qty + 1)}>
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
            );
          })}
        </div>

        <div className="rounded-xl bg-slate-50 px-3 py-2 text-sm" data-testid="variant-pick-summary">
          <div className="font-semibold text-slate-800">{variantPicksNote(picks, newQty)}</div>
          {picked > lineQty && (
            <div className="mt-1 font-semibold text-amber-700">เลือกเกินจำนวนในบิล: จำนวนจะเพิ่มเป็น {formatQty(picked)} {item?.unitName}</div>
          )}
          <div className="mt-1 text-xs text-slate-500">↑/↓ เลือกแถว · พิมพ์ตัวเลขหรือ +/− · Enter บันทึก · Esc ปิด</div>
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => setDraft({})} data-testid="variant-pick-clear">ล้าง (คละทั้งหมด)</Button>
          <Button type="button" variant="outline" onClick={close}>ยกเลิก</Button>
          <Button type="button" onClick={save} data-testid="variant-pick-save">บันทึก (Enter)</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
