'use client';

/**
 * Colour / pattern parts of a POS cart line (docs/product-variant-options.md): the note "สี/ลาย: แดง 2 · คละ 3"
 * and the "สี/ลาย (Shift+F2)" button. Shown only for products with options.
 */
import { Palette } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useProductStore } from '@/lib/store/product-store';
import { openVariantPicker } from '@/lib/pos/variant-picker-store';
import { variantPicksNote } from '@shared/variant-picks';
import type { CartItem } from '@/lib/types';

const EMPTY: string[] = [];

export function useLineVariantOptions(productId: string): string[] {
  return useProductStore((s) => s.products.find((p) => p.id === productId)?.variantOptions ?? EMPTY);
}

export function VariantLineNote({ item, className = '' }: { item: CartItem; className?: string }) {
  const options = useLineVariantOptions(item.productId);
  if (options.length === 0 && !item.variantPicks?.length) return null;
  const picked = !!item.variantPicks?.length;
  return (
    <div
      data-testid="pos-line-variant-note"
      className={`mt-1 w-fit max-w-full rounded border px-2 py-0.5 text-sub font-semibold break-words ${
        picked ? 'border-sky-200 bg-sky-50 text-sky-900' : 'border-slate-200 bg-slate-50 text-slate-600'
      } ${className}`}
    >
      🎨 {variantPicksNote(item.variantPicks, item.quantity)}
    </div>
  );
}

export function VariantPickButton({ item, onBefore, className = '' }: { item: CartItem; onBefore?: () => void; className?: string }) {
  const options = useLineVariantOptions(item.productId);
  if (options.length === 0) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      data-testid="pos-line-variant-button"
      className={`h-7 px-2 text-xs font-semibold text-sky-700 hover:bg-sky-50 ${className}`}
      onClick={(e) => {
        e.stopPropagation();
        onBefore?.();
        openVariantPicker(item);
      }}
      title="เลือกสี / ลาย พร้อมจำนวน (Shift+F2)"
      aria-label={`เลือกสี / ลาย ${item.name}`}
    >
      <Palette className="w-3.5 h-3.5 mr-1 text-sky-600" />
      <span>สี/ลาย</span>
    </Button>
  );
}
