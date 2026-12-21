'use client';

/**
 * LINE shop "เลือกสี / ลาย" (docs/product-variant-options.md): one row per colour / pattern of the product with
 * − / number / +. Nothing picked = mixed ("คละสีคละลาย"); what is not picked of the quantity is mixed too.
 */
import { variantPicksNote, type VariantPick } from '@shared/variant-picks';
import { QtyStepper } from './ProductCard';

export function ShopVariantPicker({
  options,
  picks,
  quantity,
  unitName,
  onChange,
}: {
  options: string[];
  picks: VariantPick[];
  quantity: number;
  unitName: string;
  onChange: (next: VariantPick[]) => void;
}) {
  const qtyOf = (name: string) => picks.find((p) => p.name === name)?.qty ?? 0;
  const set = (name: string, qty: number) =>
    onChange(options.map((o) => ({ name: o, qty: o === name ? qty : qtyOf(o) })).filter((p) => p.qty > 0));
  return (
    <div data-testid="shop-variant-picker" className="space-y-2">
      <p className="text-base font-semibold text-slate-700">
        เลือกสี / ลาย <span className="font-normal text-slate-500">(ไม่เลือก = คละสีคละลาย)</span>
      </p>
      <div className="space-y-2">
        {options.map((name) => (
          <div key={name} data-testid="shop-variant-row" className={`flex items-center justify-between gap-3 rounded-2xl px-3 py-1.5 ${qtyOf(name) > 0 ? 'bg-[#eef6e8]' : 'bg-slate-50'}`}>
            <span className="min-w-0 flex-1 break-words text-base font-semibold text-slate-800">{name}</span>
            <QtyStepper value={qtyOf(name)} onChange={(n) => set(name, n)} label={name} min={0} />
          </div>
        ))}
      </div>
      <p className="text-sm font-semibold text-slate-600" data-testid="shop-variant-summary">
        {variantPicksNote(picks, quantity)} ({quantity} {unitName})
      </p>
    </div>
  );
}
