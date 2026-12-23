'use client';

import { useMemo, useState } from 'react';
import { ONLINE_LIMITS } from '@shared/online-shop';
import { CARD_FONT_PX, CARD_IMAGE_RATIO, normalizeShopCardLayout, type CardColumns, type ShopCardLayout } from '@shared/shop-card-layout';
import { cardPhotoSizes, photoSrcSet } from '@/lib/shop/shop-photo';
import { type ShopProduct } from '@/lib/shop/shop-api';
import { useShopSession } from '@/lib/shop/shop-store';
import { useShopFavorites } from '@/lib/shop/shop-favorites';
import { useProductSheet } from '@/lib/shop/shop-sheet';
import { shop } from './shop-theme';

/** Keeps only the digits of what was typed, at most as many as the largest quantity has (9999 = 4). */
export const qtyDigits = (raw: string) => raw.replace(/\D/g, '').slice(0, String(ONLINE_LIMITS.maxQtyPerLine).length);

/**
 * − [qty] + for the order sheet and the cart.
 *
 * While the customer types, the box keeps exactly what they typed (also empty or "0"); only a valid quantity
 * (1..max) is passed up at once. Leaving the box puts back a valid number (empty / 0 = 1).
 * Root cause of "typed 8 then 4 and got 48" (2026-12-16): the old box forced an empty value straight back to 1,
 * so React rewrote the field under the cursor and the browser moved the cursor (to the start on phones);
 * a `type="number"` field also cannot keep the cursor when its value is rewritten. It is now a plain text field
 * with the numeric keypad (`inputMode="numeric"`).
 */
export function QtyStepper({ value, onChange, label, fill = false, min = 1 }: { value: number; onChange: (n: number) => void; label: string; fill?: boolean; /** 0 for a colour / pattern row */ min?: number }) {
  const clamp = (n: number) => Math.max(min, Math.min(ONLINE_LIMITS.maxQtyPerLine, Math.floor(n) || min));
  const set = (n: number) => onChange(clamp(n));
  // what is in the box while it is being typed in; null = show `value`
  const [draft, setDraft] = useState<string | null>(null);
  const side = `flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-2xl font-bold leading-none text-slate-800 shadow-sm disabled:opacity-40 active:bg-slate-100 ${shop.focus}`;
  return (
    <div className={`flex items-center gap-1 rounded-full bg-slate-100 p-1 ${fill ? 'w-full' : ''}`} role="group" aria-label={`จำนวน ${label}`}>
      <button type="button" onClick={() => { setDraft(null); set(value - 1); }} disabled={value <= min} className={side} aria-label="ลดจำนวน">
        −
      </button>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="off"
        value={draft ?? String(value)}
        onChange={(e) => {
          const digits = qtyDigits(e.target.value);
          setDraft(digits);
          const n = Number(digits);
          if (n >= Math.max(1, min)) set(n);
          else if (min === 0 && digits !== '' && n === 0) set(0);
        }}
        onBlur={() => {
          if (draft !== null && !(Number(draft) >= min)) set(min);
          else if (draft === '' && min === 0) set(0);
          setDraft(null);
        }}
        className={`h-11 bg-transparent text-center text-xl font-bold focus:outline-none focus-visible:rounded-full focus-visible:bg-white ${fill ? 'w-0 min-w-0 flex-1' : 'w-14'}`}
        aria-label={`จำนวน ${label}`}
      />
      <button type="button" onClick={() => { setDraft(null); set(value + 1); }} className={side} aria-label="เพิ่มจำนวน">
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

export function Heart({ on, size = 'h-6 w-6' }: { on: boolean; size?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={size} aria-hidden>
      <path
        d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.4 4.5 6.9 4.5c2.1 0 3.6 1.2 5.1 3 1.5-1.8 3-3 5.1-3 3.5 0 5.5 3.5 4.2 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"
        fill={on ? '#e11d48' : 'none'}
        stroke={on ? '#be123c' : '#e11d48'}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The card layout the shop page uses: the owner's choice from the shop config, else the default card. */
export function useShopCardLayout(): ShopCardLayout {
  const raw = useShopSession((s) => s.config?.cardLayout);
  return useMemo(() => normalizeShopCardLayout(raw), [raw]);
}

/**
 * Grid columns per screen width from the owner's "cards per row on a phone" (shared/src/shop-card-layout.ts
 * shopGridColumns). Written out in full so Tailwind sees every class.
 */
export const SHOP_GRID_CLASS: Record<CardColumns, string> = {
  1: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
  2: 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
  3: 'grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6',
};

const LINE_CLAMP = { 1: 'line-clamp-1', 2: 'line-clamp-2', 3: 'line-clamp-3' } as const;

/** Card price: whole baht without ".00" (฿1,290), satang kept when there are any (฿12.50). The cart shows full amounts. */
export const cardBaht = (n: number) =>
  '฿' + n.toLocaleString('th-TH', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });

/** Cart outline in a circle: "เลือกหน่วย / จำนวน แล้วใส่ตะกร้า" (opens the order sheet). */
export function CartIcon({ size = 'h-6 w-6' }: { size?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 8h14l-1.2 11.1a2 2 0 0 1-2 1.9H8.2a2 2 0 0 1-2-1.9z" />
      <path d="M9 8V6.5a3 3 0 0 1 6 0V8" />
    </svg>
  );
}

/**
 * Product card of the shop (docs/online-shop-home.md, look of the owner's reference shop): the photo first with ♥ at
 * its top corner and a round cart button at its bottom corner; under it the SKU and the price on one line, then the
 * name. Tapping the card (photo, name or cart button) opens the order sheet (unit, quantity, "เพิ่มลงตะกร้า").
 * What is shown and how big follows the owner's card layout (docs/online-shop-card-layout.md). `row` = a card in a
 * sideways-scrolling home row (fixed width). `preview` = the back-office preview: the buttons do nothing.
 */
export function ProductCard({ product, layout: given, preview = false, row = false }: { product: ShopProduct; layout?: ShopCardLayout; preview?: boolean; row?: boolean }) {
  const fromConfig = useShopCardLayout();
  const layout = given ?? fromConfig;
  const member = useShopSession((s) => s.me?.member);
  const fav = useShopFavorites((s) => s.pressed[product.id] ?? !!product.favorite);
  const favBusy = useShopFavorites((s) => !!s.busy[product.id]);
  const toggleFav = useShopFavorites((s) => s.toggle);
  const openSheet = useProductSheet((s) => s.open);
  // the card shows the first unit in stock (the sheet lets the customer pick another)
  const unit = product.units.find((u) => u.inStock) || product.units[0];
  if (!unit) return null;
  const inStock = product.units.some((u) => u.inStock);
  const open = () => {
    if (!preview) openSheet(product);
  };
  const moreUnits = product.units.length > 1;

  const heart = layout.showFavorite && (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        if (!preview) void toggleFav(product.id, fav, !!member);
      }}
      disabled={favBusy}
      aria-pressed={fav}
      aria-label={fav ? `เอา ${product.name} ออกจากสินค้าโปรด` : `เพิ่ม ${product.name} ในสินค้าโปรด`}
      data-testid="shop-fav"
      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/90 shadow-sm active:scale-95 ${shop.focus} ${layout.showImage ? 'absolute right-2 top-2' : ''}`}
    >
      <Heart on={fav} />
    </button>
  );
  const cartBtn = inStock ? (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        open();
      }}
      aria-label={`ใส่ตะกร้า ${product.name}`}
      data-testid="shop-card-cart"
      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${shop.green} shadow-md ${shop.focus} ${layout.showImage ? 'absolute bottom-2 right-2' : ''}`}
    >
      <CartIcon size="h-5 w-5" />
    </button>
  ) : null;
  const badge =
    layout.showStockBadge && (!inStock || moreUnits) ? (
      <span
        data-testid="shop-stock-badge"
        className={`pointer-events-none rounded-full px-2.5 py-0.5 text-sm font-bold ${layout.showImage ? 'absolute bottom-2 left-2' : ''} ${inStock ? 'bg-white/90 text-slate-700 shadow-sm' : 'bg-red-600 text-white'}`}
      >
        {inStock ? `${product.units.length} หน่วย` : 'หมด'}
      </span>
    ) : null;

  return (
    <article
      className={`${shop.card} flex min-w-0 flex-col overflow-hidden ${row ? 'w-[44vw] max-w-[13rem] shrink-0 snap-start' : ''}`}
      data-testid="shop-product"
      data-name={product.name}
    >
      {layout.showImage ? (
        <div className="relative w-full bg-[#f4f7f1]" style={{ aspectRatio: CARD_IMAGE_RATIO[layout.imageSize] }} data-testid="shop-photo-frame">
          <button type="button" onClick={open} className={`block h-full w-full ${shop.focus} focus-visible:-outline-offset-4`} aria-label={`ดู ${product.name}`} data-testid="shop-card-open">
            {product.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- thumbnails served by our API, no optimizer through the tunnel
              <img src={product.imageUrl} srcSet={photoSrcSet(product.imageUrl)} sizes={cardPhotoSizes(layout.columns, !!row)} alt={product.name} loading="lazy" decoding="async" className={`h-full w-full ${layout.imageFit === 'cover' ? 'object-cover' : 'object-contain'} ${inStock ? '' : 'opacity-60'}`} />
            ) : (
              <NoPhoto className="h-full w-full bg-[#f4f7f1]" />
            )}
          </button>
          {heart}
          {badge}
          {cartBtn}
        </div>
      ) : null}
      <div className="flex flex-1 flex-col gap-1 p-3" onClick={open}>
        {!layout.showImage && (heart || badge) && (
          <div className="flex items-center justify-between gap-2">
            {badge || <span />}
            {heart}
          </div>
        )}
        {(layout.showSku && product.sku) || layout.showPrice ? (
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            {layout.showSku && product.sku ? (
              <p className="min-w-0 break-all font-semibold uppercase leading-tight tracking-wide text-slate-500" style={{ fontSize: CARD_FONT_PX.sku[layout.skuSize] }} data-testid="shop-sku">
                {product.sku}
              </p>
            ) : (
              <span />
            )}
            {layout.showPrice && (
              <p className={`ml-auto font-extrabold leading-tight ${shop.greenText}`} style={{ fontSize: CARD_FONT_PX.price[layout.priceSize] }} data-testid="shop-price">
                {cardBaht(unit.price)}
                {layout.showUnitName && <> <span className="whitespace-nowrap text-sm font-semibold text-slate-500">/ {unit.name}</span></>}
              </p>
            )}
          </div>
        ) : null}
        <h3 className={`${LINE_CLAMP[layout.nameLines]} break-words font-bold leading-snug text-slate-900`} style={{ fontSize: CARD_FONT_PX.name[layout.nameSize] }} title={product.name}>
          {layout.showImage ? (
            product.name
          ) : (
            // no photo button on this card: the name opens the order sheet
            <button type="button" onClick={(e) => { e.stopPropagation(); open(); }} className={`min-h-11 text-left ${shop.focus}`} data-testid="shop-card-open">
              {product.name}
            </button>
          )}
        </h3>
        {layout.showPrice && member && member.level > 1 && unit.levelPrice === false && (
          <p data-testid="shop-retail-note" className="text-sm font-semibold leading-snug text-amber-900">
            ราคาปลีก · ยังไม่มี{member.levelName}
          </p>
        )}
        {layout.showBoughtCount && product.boughtCount ? (
          <p className="text-sm font-semibold leading-tight text-slate-500" data-testid="shop-bought">
            <span aria-hidden>↻</span> สั่งแล้ว {product.boughtCount} ครั้ง
          </p>
        ) : null}
        {!inStock && !layout.showImage && <p className="text-sm font-semibold text-red-700">สินค้าหมด</p>}
        {!layout.showImage && cartBtn && <div className="mt-auto flex justify-end pt-1">{cartBtn}</div>}
      </div>
    </article>
  );
}
