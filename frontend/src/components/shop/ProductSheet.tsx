'use client';

import { useEffect, useRef, useState } from 'react';
import { baht, type ShopProduct } from '@/lib/shop/shop-api';
import { useShopCart, useShopSession } from '@/lib/shop/shop-store';
import { useProductSheet } from '@/lib/shop/shop-sheet';
import { CartIcon, NoPhoto, QtyStepper, useShopCardLayout } from './ProductCard';
import { ImageZoom, type ZoomTarget } from './ImageZoom';
import { shop } from './shop-theme';
import { ShopVariantPicker } from './ShopVariantPicker';
import { ShopLineNoteField } from './ShopLineNoteField';
import type { VariantPick } from '@shared/variant-picks';
import { photoSrcSet } from '@/lib/shop/shop-photo';

/**
 * The order sheet (docs/online-shop-home.md): opened by any product card, it rises from the bottom with the photo
 * (tap = full-screen zoom), name, SKU (when the owner shows it), price per unit, the unit choice, quantity and
 * "เพิ่มลงตะกร้า". Closes with ✕, Esc, a tap outside, or the phone's back gesture (one history entry while open).
 */
export function ProductSheet() {
  const product = useProductSheet((s) => s.product);
  if (!product) return null;
  return <Sheet key={product.id} product={product} />;
}

function Sheet({ product }: { product: ShopProduct }) {
  const close = useProductSheet((s) => s.close);
  const markAdded = useProductSheet((s) => s.markAdded);
  const add = useShopCart((s) => s.add);
  const member = useShopSession((s) => s.me?.member);
  const layout = useShopCardLayout();
  const firstInStock = Math.max(0, product.units.findIndex((u) => u.inStock));
  const [unitIdx, setUnitIdx] = useState(firstInStock);
  const [qty, setQty] = useState(1);
  // colour / pattern picks (docs/product-variant-options.md): picking more than the quantity raises it
  const [picks, setPicks] = useState<VariantPick[]>([]);
  // the customer's note on this item (docs/online-shop-line-note.md)
  const [note, setNote] = useState('');
  const options = product.variantOptions ?? [];
  const picked = picks.reduce((n, p) => n + p.qty, 0);
  const [zoom, setZoom] = useState<ZoomTarget | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);
  const unit = product.units[unitIdx] || product.units[0];

  // one history entry while open: the back gesture closes the sheet ("✕" / Esc / outside go back through it).
  // The zoom viewer on top adds its own entry; its "back" lands on ours again (state still marked) and is ignored here.
  useEffect(() => {
    window.history.pushState({ ...(window.history.state || {}), shopSheet: true }, '');
    const onPop = () => {
      if (window.history.state?.shopSheet) return;
      closing.current = true;
      close();
    };
    window.addEventListener('popstate', onPop);
    panel.current?.focus({ preventScroll: true });
    return () => window.removeEventListener('popstate', onPop);
  }, [close]);

  const shut = () => {
    if (closing.current) return;
    closing.current = true;
    if (window.history.state?.shopSheet) window.history.back();
    else close();
  };

  // Esc closes the sheet wherever the focus is (the viewer on top handles its own Esc first)
  useEffect(() => {
    if (zoom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      shut();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!unit) return null;
  const inStock = unit.inStock;

  return (
    <>
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={shut} data-testid="shop-sheet-backdrop">
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shop-sheet-title"
        data-testid="shop-sheet"
        className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-3xl bg-white pb-[max(env(safe-area-inset-bottom),16px)] shadow-2xl outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3 border-b border-slate-100 p-4">
          {product.imageUrl ? (
            <button
              ref={thumb}
              type="button"
              onClick={() => setZoom({ id: product.id, name: product.name, imageUrl: product.imageUrl! })}
              className={`h-24 w-24 shrink-0 overflow-hidden rounded-2xl border border-slate-200 bg-[#f4f7f1] ${shop.focus}`}
              aria-label={`ขยายรูป ${product.name}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- thumbnails served by our API, no optimizer through the tunnel */}
              <img src={product.imageUrl} srcSet={photoSrcSet(product.imageUrl)} sizes="96px" alt="" className="h-full w-full object-contain" />
            </button>
          ) : (
            <NoPhoto className="h-24 w-24 shrink-0 rounded-2xl border border-slate-200" label={false} />
          )}
          <div className="min-w-0 flex-1">
            <h2 id="shop-sheet-title" className="break-words text-lg font-bold leading-snug text-slate-900">
              {product.name}
            </h2>
            {layout.showSku && product.sku && <p className="mt-0.5 break-all text-sm font-semibold text-slate-500">รหัส: {product.sku}</p>}
            <p className={`mt-1 text-2xl font-extrabold ${shop.greenText}`} data-testid="shop-sheet-price">
              {baht(unit.price)} <span className="text-base font-semibold text-slate-500">(ต่อ{unit.name})</span>
            </p>
            {member && member.level > 1 && unit.levelPrice === false && (
              <p data-testid="shop-sheet-retail-note" className="text-sm font-semibold text-amber-900">
                ราคาปลีก · สินค้านี้ยังไม่มี{member.levelName}
              </p>
            )}
          </div>
          <button type="button" onClick={shut} className={`-mr-1 -mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-2xl text-slate-600 active:bg-slate-100 ${shop.focus}`} aria-label="ปิด">
            ✕
          </button>
        </div>

        <div className="space-y-5 p-4">
          {product.units.length > 1 && (
            <div>
              <p className="mb-2 text-base font-semibold text-slate-700">
                หน่วย: <b className="text-slate-900">{unit.name}</b>
              </p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="เลือกหน่วย">
                {product.units.map((u, i) => (
                  <button
                    key={u.id ?? 'base'}
                    type="button"
                    role="radio"
                    aria-checked={i === unitIdx}
                    aria-label={`${u.name} ${baht(u.price)}${u.inStock ? '' : ' (หมด)'}`}
                    onClick={() => setUnitIdx(i)}
                    className={`${shop.chip} ${shop.focus} ${i === unitIdx ? shop.chipOn : 'border border-slate-300 bg-white text-slate-800'} ${u.inStock ? '' : 'line-through opacity-60'}`}
                  >
                    {u.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {inStock ? (
            <div className="flex items-center justify-between gap-3">
              <p className="text-base font-semibold text-slate-700">จำนวน ({unit.name})</p>
              <QtyStepper value={qty} onChange={(n) => setQty(Math.max(n, picked))} label={product.name} />
            </div>
          ) : (
            <p className="rounded-2xl bg-slate-100 px-3 py-3 text-center text-base font-semibold text-slate-700">{unit.name}นี้หมด สั่งไม่ได้ตอนนี้</p>
          )}

          {inStock && options.length > 0 && (
            <ShopVariantPicker
              options={options}
              picks={picks}
              quantity={qty}
              unitName={unit.name}
              onChange={(next) => {
                setPicks(next);
                const n = next.reduce((t, p) => t + p.qty, 0);
                if (n > qty) setQty(n);
              }}
            />
          )}

          {inStock && <ShopLineNoteField value={note} onChange={setNote} testId="shop-sheet-note" />}

          <button
            type="button"
            disabled={!inStock}
            onClick={() => {
              add(product, unit, qty, picks, note);
              markAdded(product.name);
              shut();
            }}
            className={`inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-full text-lg font-bold ${shop.green} disabled:bg-slate-300 disabled:text-slate-600 ${shop.focus}`}
          >
            <CartIcon size="h-6 w-6" /> เพิ่มลงตะกร้า{inStock && qty > 1 ? ` (${qty} ${unit.name})` : ''}
          </button>
        </div>
      </div>
    </div>
    {zoom && (
      <ImageZoom
        target={zoom}
        onClose={() => {
          setZoom(null);
          setTimeout(() => thumb.current?.focus({ preventScroll: true }), 0);
        }}
      />
    )}
    </>
  );
}
