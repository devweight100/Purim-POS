'use client';

import { useState } from 'react';
import { ONLINE_LIMITS } from '@shared/online-shop';
import { baht, type ShopProduct } from '@/lib/shop/shop-api';
import { useShopCart, useShopSession } from '@/lib/shop/shop-store';
import { useShopFavorites } from '@/lib/shop/shop-favorites';

export function QtyStepper({ value, onChange, label, fill = false }: { value: number; onChange: (n: number) => void; label: string; fill?: boolean }) {
  const set = (n: number) => onChange(Math.max(1, Math.min(ONLINE_LIMITS.maxQtyPerLine, Math.floor(n) || 1)));
  return (
    <div className={`flex items-center gap-2 ${fill ? 'w-full' : ''}`} role="group" aria-label={`จำนวน ${label}`}>
      <button type="button" onClick={() => set(value - 1)} disabled={value <= 1} className={`flex h-12 ${fill ? 'w-11' : 'w-12'} shrink-0 items-center justify-center rounded-xl border-2 border-slate-800 bg-white text-3xl font-bold leading-none text-slate-900 disabled:opacity-40 focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400`} aria-label="ลดจำนวน">
        −
      </button>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={ONLINE_LIMITS.maxQtyPerLine}
        value={value}
        onChange={(e) => set(Number(e.target.value))}
        className={`h-12 rounded-xl border-2 border-slate-400 bg-white text-center text-xl font-bold [appearance:textfield] focus:border-emerald-700 focus:outline-none [&::-webkit-inner-spin-button]:appearance-none ${fill ? 'w-0 min-w-0 flex-1' : 'w-16'}`}
        aria-label={`จำนวน ${label}`}
      />
      <button type="button" onClick={() => set(value + 1)} className={`flex h-12 ${fill ? 'w-11' : 'w-12'} shrink-0 items-center justify-center rounded-xl border-2 border-slate-800 bg-white text-3xl font-bold leading-none text-slate-900 focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400`} aria-label="เพิ่มจำนวน">
        +
      </button>
    </div>
  );
}

/** Clean "no photo" picture: a drawn box, no emoji (fonts differ between phones). */
export function NoPhoto({ className = '', label = true }: { className?: string; label?: boolean }) {
  return (
    <div className={`flex flex-col items-center justify-center gap-1 bg-slate-100 text-slate-400 ${className}`} aria-hidden data-testid="shop-no-photo">
      <svg viewBox="0 0 48 48" className="h-1/3 max-h-20 w-1/3 max-w-20" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round">
        <path d="M24 5 42 14v20L24 43 6 34V14z" />
        <path d="M6 14l18 9 18-9M24 23v20" />
      </svg>
      {label && <span className="text-base font-semibold text-slate-500">ไม่มีรูป</span>}
    </div>
  );
}

export function ProductPhoto({ src, alt, size = 'h-24 w-24' }: { src: string | null; alt: string; size?: string }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- thumbnails served by our API, no optimizer through the tunnel
    <img src={src} alt={alt} loading="lazy" decoding="async" className={`${size} shrink-0 rounded-xl border border-slate-200 bg-white object-cover`} />
  ) : (
    <NoPhoto className={`${size} shrink-0 rounded-xl border border-slate-200`} label={false} />
  );
}

function Heart({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-7 w-7" aria-hidden>
      <path
        d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.4 4.5 6.9 4.5c2.1 0 3.6 1.2 5.1 3 1.5-1.8 3-3 5.1-3 3.5 0 5.5 3.5 4.2 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"
        fill={on ? '#e11d48' : 'white'}
        stroke={on ? '#be123c' : '#334155'}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Grid card (docs/online-shop-catalog-redesign.md): a big square photo (tap = full-screen zoom), ♥ at the photo's
 * corner, มีของ / หมด on the photo; under it the name, price per unit, unit choice, quantity and "+ ใส่ตะกร้า".
 */
export function ProductCard({ product, onZoom }: { product: ShopProduct; onZoom?: (p: ShopProduct) => void }) {
  const firstInStock = Math.max(0, product.units.findIndex((u) => u.inStock));
  const [unitIdx, setUnitIdx] = useState(firstInStock);
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState(false);
  const add = useShopCart((s) => s.add);
  const member = useShopSession((s) => s.me?.member);
  const fav = useShopFavorites((s) => s.pressed[product.id] ?? !!product.favorite);
  const favBusy = useShopFavorites((s) => !!s.busy[product.id]);
  const toggleFav = useShopFavorites((s) => s.toggle);
  const unit = product.units[unitIdx] || product.units[0];
  if (!unit) return null;
  const inStock = unit.inStock;

  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-2xl border-2 border-slate-200 bg-white shadow-sm" data-testid="shop-product" data-name={product.name}>
      <div className="relative aspect-square w-full bg-white">
        {product.imageUrl ? (
          <button
            type="button"
            onClick={() => onZoom?.(product)}
            className="block h-full w-full cursor-zoom-in focus-visible:outline focus-visible:outline-4 focus-visible:-outline-offset-4 focus-visible:outline-amber-400"
            aria-label={`ขยายรูป ${product.name}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- thumbnails served by our API, no optimizer through the tunnel */}
            <img src={product.imageUrl} alt={product.name} loading="lazy" decoding="async" className="h-full w-full object-contain" />
          </button>
        ) : (
          <NoPhoto className="h-full w-full" />
        )}
        <button
          type="button"
          onClick={() => void toggleFav(product.id, fav, !!member)}
          disabled={favBusy}
          aria-pressed={fav}
          aria-label={fav ? `เอา ${product.name} ออกจากสินค้าโปรด` : `เพิ่ม ${product.name} ในสินค้าโปรด`}
          data-testid="shop-fav"
          className="absolute right-1.5 top-1.5 flex h-12 w-12 items-center justify-center rounded-full bg-white/90 shadow-md active:scale-95 focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400"
        >
          <Heart on={fav} />
        </button>
        <span className={`pointer-events-none absolute bottom-1.5 left-1.5 rounded-lg px-2 text-base font-bold shadow-sm ${inStock ? 'bg-emerald-100 text-emerald-900' : 'bg-red-600 text-white'}`}>
          {inStock ? 'มีของ' : 'หมด'}
        </span>
      </div>
      <div className="flex flex-1 flex-col gap-2 p-2.5">
        <h3 className="line-clamp-2 break-words text-lg font-bold leading-snug" title={product.name}>
          {product.name}
        </h3>
        {product.boughtCount ? (
          <p className="text-base font-semibold leading-tight text-slate-600" data-testid="shop-bought">
            <span aria-hidden>↻</span> สั่งแล้ว {product.boughtCount} ครั้ง
          </p>
        ) : null}
        <p className="text-xl font-extrabold leading-tight text-emerald-800">
          {baht(unit.price)} <span className="whitespace-nowrap text-base font-semibold text-slate-700">/ {unit.name}</span>
        </p>
        {member && member.level > 1 && unit.levelPrice === false && (
          <p data-testid="shop-retail-note" className="text-base font-semibold leading-snug text-amber-900">
            ราคาปลีก · สินค้านี้ยังไม่มี{member.levelName}
          </p>
        )}
        {product.units.length > 1 && (
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="เลือกหน่วย">
            {product.units.map((u, i) => (
              <button
                key={u.id ?? 'base'}
                type="button"
                role="radio"
                aria-checked={i === unitIdx}
                aria-label={`${u.name} ${baht(u.price)}`}
                onClick={() => {
                  setUnitIdx(i);
                  setAdded(false);
                }}
                className={`min-h-12 min-w-12 rounded-xl border-2 px-3 text-base font-bold focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400 ${i === unitIdx ? 'border-emerald-800 bg-emerald-800 text-white' : 'border-slate-400 bg-white text-slate-900'} ${u.inStock ? '' : 'opacity-60'}`}
              >
                {u.name}
              </button>
            ))}
          </div>
        )}
        <div className="mt-auto flex flex-col gap-2 pt-1">
          {inStock ? (
            <>
              <QtyStepper value={qty} onChange={(n) => { setQty(n); setAdded(false); }} label={product.name} fill />
              <button
                type="button"
                className="inline-flex min-h-12 w-full items-center justify-center gap-1 rounded-xl bg-emerald-800 px-2 text-lg font-bold text-white active:bg-emerald-900 focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400"
                onClick={() => {
                  add(product, unit, qty);
                  setAdded(true);
                  setQty(1);
                }}
              >
                {added ? '✓ ใส่แล้ว' : '+ ใส่ตะกร้า'}
              </button>
            </>
          ) : (
            <p className="rounded-xl bg-slate-100 px-2 py-3 text-center text-base font-semibold text-slate-700">สินค้าหมด สั่งไม่ได้ตอนนี้</p>
          )}
        </div>
      </div>
      <p aria-live="polite" className="sr-only">{added ? `ใส่ ${product.name} ลงตะกร้าแล้ว` : ''}</p>
    </article>
  );
}
