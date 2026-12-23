'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useHydrated } from '@/lib/shop/use-hydrated';
import { retryShop, useShopCart, useShopSession } from '@/lib/shop/shop-store';
import { useProductSheet } from '@/lib/shop/shop-sheet';
import { shopFetch, type ShopCategory } from '@/lib/shop/shop-api';
import { ProductSheet } from './ProductSheet';
import { shop } from './shop-theme';

/** Big, plain button styles shared by the shop pages (>= 48 px tall, rounded like the rest of the shop). */
export const btn = {
  primary: `inline-flex min-h-14 items-center justify-center gap-2 rounded-full px-5 text-xl font-bold ${shop.green} disabled:bg-slate-400 disabled:text-white ${shop.focus}`,
  secondary: `inline-flex min-h-12 items-center justify-center gap-2 rounded-full border-2 border-[#367d24] bg-white px-4 text-lg font-bold text-[#24601a] active:bg-[#e3f0dc] disabled:opacity-50 ${shop.focus}`,
  danger: `inline-flex min-h-12 items-center justify-center gap-2 rounded-full border-2 border-red-700 bg-white px-4 text-lg font-bold text-red-700 active:bg-red-50 ${shop.focus}`,
};

const icon = 'h-6 w-6';
const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
export const ShopIcons = {
  menu: () => (
    <svg viewBox="0 0 24 24" className={icon} {...stroke} aria-hidden>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  ),
  back: () => (
    <svg viewBox="0 0 24 24" className={icon} {...stroke} aria-hidden>
      <path d="M15 5l-7 7 7 7" />
    </svg>
  ),
  search: () => (
    <svg viewBox="0 0 24 24" className={icon} {...stroke} aria-hidden>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M20 20l-4.2-4.2" />
    </svg>
  ),
  user: () => (
    <svg viewBox="0 0 24 24" className={icon} {...stroke} aria-hidden>
      <circle cx="12" cy="8" r="3.6" />
      <path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" />
    </svg>
  ),
  home: () => (
    <svg viewBox="0 0 24 24" className={icon} {...stroke} aria-hidden>
      <path d="M4 11l8-6.5 8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-3.5v-5.5h-6v5.5H5.5A1.5 1.5 0 0 1 4 19z" />
    </svg>
  ),
  heart: () => (
    <svg viewBox="0 0 24 24" className={icon} {...stroke} aria-hidden>
      <path d="M12 20s-7-4.4-8.6-8.6C2.2 8.2 4.1 5 7.3 5c1.9 0 3.3 1.1 4.7 2.8C13.4 6.1 14.8 5 16.7 5c3.2 0 5.1 3.2 3.9 6.4C19 15.6 12 20 12 20z" />
    </svg>
  ),
  store: () => (
    <svg viewBox="0 0 24 24" className={icon} {...stroke} aria-hidden>
      <path d="M4 9l1.5-4.5h13L20 9M4 9h16M4 9c0 1.7 1.3 3 3 3s3-1.3 3-3c0 1.7 1.3 3 3 3s3-1.3 3-3c0 1.7 1.3 3 3 3M5.5 12v8h13v-8M10 20v-4.5h4V20" />
    </svg>
  ),
  link: () => (
    <svg viewBox="0 0 24 24" className={icon} {...stroke} aria-hidden>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </svg>
  ),
  bag: () => (
    <svg viewBox="0 0 24 24" className={icon} {...stroke} aria-hidden>
      <path d="M5 8h14l-1.2 11.1a2 2 0 0 1-2 1.9H8.2a2 2 0 0 1-2-1.9z" />
      <path d="M9 8V6.5a3 3 0 0 1 6 0V8" />
    </svg>
  ),
};

/** Shop pages reached from the bottom bar / menu (no back arrow; everything else gets ‹ back). */
const isMainPage = (path: string) => /^\/shop\/?$/.test(path) || /^\/shop\/products\/?$/.test(path);

export function ShopShell({ children }: { children: React.ReactNode }) {
  const { status, joinOnly, error, config, me, init, refreshMe } = useShopSession();
  const path = usePathname();
  const router = useRouter();
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    void init();
  }, [init]);

  // Who the visitor is (member / price level) is checked again on every page change and whenever LINE brings the
  // page back to the front: staff may approve the link or change the member's level while the page is open.
  useEffect(() => {
    void refreshMe();
  }, [path, refreshMe]);
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') void refreshMe();
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    window.addEventListener('pageshow', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
      window.removeEventListener('pageshow', again);
    };
  }, [refreshMe]);
  // waiting for the shop to approve a link request: ask every 10 s while the page is in front
  const waiting = status === 'ready' && !me?.member && me?.linkRequest?.status === 'PENDING';
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshMe();
    }, 10_000);
    return () => clearInterval(t);
  }, [waiting, refreshMe]);

  // signed in for the "ผูก LINE" QR only (shop closed): that page and nothing else
  const joinPage = /^\/shop\/(join|signup)\/?$/.test(path);
  const shut = status === 'closed' || (status === 'ready' && joinOnly && !joinPage);
  const open = status === 'ready' && !shut;
  const main = isMainPage(path);
  // the product pages use the whole width of a tablet / PC; the other shop pages stay narrow
  const width = main ? 'max-w-6xl' : 'max-w-xl';
  const showNav = open && !joinOnly && !joinPage && !/^\/shop\/checkout/.test(path);
  // On the product list the search button only moves to the search box: the chosen category / ♥ / ↻ stay, so the
  // words are searched inside them (opening /shop/products?search=1 again used to drop the filter).
  const toSearchBox = (e: React.MouseEvent) => {
    const box = document.getElementById('shop-search');
    if (!box) return;
    e.preventDefault();
    box.scrollIntoView({ block: 'center' });
    box.focus({ preventScroll: true });
  };
  const headerBtn = `flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white text-slate-800 shadow-[0_1px_6px_rgba(40,70,30,0.12)] active:bg-slate-100 ${shop.focus}`;

  return (
    <div className={`shop-root min-h-dvh w-full ${shop.bg} text-[18px] leading-relaxed text-slate-900`}>
      <header className={`sticky top-0 z-30 ${shop.bg}`} data-testid="shop-header">
        <div className={`mx-auto grid ${width} grid-cols-[auto_1fr_auto] items-center gap-2 px-4 py-2`}>
          {main ? (
            <button type="button" className={headerBtn} onClick={() => setMenu(true)} aria-label="เมนู" aria-expanded={menu} data-testid="shop-menu-button">
              <ShopIcons.menu />
            </button>
          ) : (
            <button type="button" onClick={() => (window.history.length > 1 ? router.back() : router.push('/shop'))} className={headerBtn} aria-label="ย้อนกลับ">
              <ShopIcons.back />
            </button>
          )}
          <Link href="/shop" className={`flex min-h-12 min-w-0 items-center justify-center rounded-xl ${shop.focus}`} aria-label={`${config?.storeName || 'ร้านค้า'} หน้าแรก`} data-testid="shop-brand">
            {config?.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- served by our API, no optimizer through the tunnel
              <img src={config.logoUrl} alt="" className="h-11 max-w-[11rem] object-contain" />
            ) : null}
            <span className={`${config?.logoUrl ? 'sr-only' : 'truncate text-xl font-extrabold tracking-tight text-[#24601a]'}`}>{config?.storeName || 'ร้านค้า'}</span>
          </Link>
          <div className="flex items-center gap-2">
            {open && !joinOnly && (
              <>
                <Link href="/shop/products?search=1" onClick={toSearchBox} className={headerBtn} aria-label="ไปที่ช่องค้นหา" data-testid="shop-search-link">
                  <ShopIcons.search />
                </Link>
                <Link href="/shop/orders" className={headerBtn} aria-label="ออเดอร์ของฉัน" data-testid="shop-orders-link">
                  <ShopIcons.user />
                </Link>
              </>
            )}
          </div>
        </div>
      </header>
      {me?.profile.test && (
        <div className="bg-amber-200 px-3 py-1 text-center text-base font-semibold text-amber-950" role="note">
          โหมดทดสอบ (ยังไม่ได้ตั้งค่า LINE) — ลูกค้าจริงจะไม่เห็นแถบนี้
        </div>
      )}
      {open && !joinOnly && me?.member && (
        <p data-testid="shop-member-level" className={`mx-auto ${width} px-4 pt-1 text-center text-lg font-semibold text-[#24601a]`} role="status">
          ราคาสำหรับสมาชิก: <b>{me.member.levelName}</b>
        </p>
      )}
      <main className={`mx-auto w-full ${width} px-4 pt-2 ${showNav ? 'pb-32' : 'pb-6'}`}>
        {status === 'loading' && <p className="py-16 text-center text-xl font-semibold text-slate-700">กำลังเปิดร้าน…</p>}
        {shut && (
          <div className="py-16 text-center">
            <p className="text-2xl font-bold">ร้านยังไม่เปิดรับออเดอร์ออนไลน์</p>
            {config?.storePhone && (
              <a href={`tel:${config.storePhone}`} className={`${btn.primary} mt-6`}>
                โทรหาร้าน {config.storePhone}
              </a>
            )}
          </div>
        )}
        {status === 'error' && (
          <div className="py-16 text-center">
            <p className="text-2xl font-bold text-red-800">{error}</p>
            <button type="button" className={`${btn.primary} mt-6`} onClick={retryShop}>
              ลองใหม่
            </button>
          </div>
        )}
        {open && children}
      </main>
      {showNav && (
        <Suspense fallback={null}>
          <BottomNav />
        </Suspense>
      )}
      <AddedNote />
      {open && !joinOnly && <ProductSheet />}
      {menu && <ShopMenu onClose={() => setMenu(false)} />}
    </div>
  );
}

/**
 * Floating bar at the bottom (like the owner's reference shop): หน้าแรก / ♥ โปรด / สินค้า / ตะกร้า. The current page is
 * a green pill with its name; the others are icons with their name for screen readers. The cart shows its line count.
 */
function BottomNav() {
  const path = usePathname();
  const params = useSearchParams();
  const hydrated = useHydrated();
  const count = useShopCart((s) => s.lines.length);
  const onProducts = /^\/shop\/products\/?$/.test(path);
  const items = [
    { key: 'home', href: '/shop', label: 'หน้าแรก', Icon: ShopIcons.home, on: /^\/shop\/?$/.test(path) },
    { key: 'fav', href: '/shop/products?view=favorites', label: 'โปรด', Icon: ShopIcons.heart, on: onProducts && params.get('view') === 'favorites' },
    { key: 'products', href: '/shop/products', label: 'สินค้า', Icon: ShopIcons.store, on: onProducts && params.get('view') !== 'favorites' },
    { key: 'cart', href: '/shop/cart', label: 'ตะกร้า', Icon: ShopIcons.bag, on: /^\/shop\/cart/.test(path) },
  ];
  return (
    <nav aria-label="เมนูร้าน" className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-4 pb-[max(env(safe-area-inset-bottom),12px)]" data-testid="shop-bottom-nav">
      <div className="pointer-events-auto mx-auto flex max-w-md items-center justify-between gap-1 rounded-full bg-white p-1.5 shadow-[0_6px_24px_rgba(40,70,30,0.18)]">
        {items.map(({ key, href, label, Icon, on }) => {
          const badge = key === 'cart' && hydrated && count > 0 ? count : 0;
          return (
            <Link
              key={key}
              href={href}
              aria-current={on ? 'page' : undefined}
              aria-label={badge ? `${label} (${badge} รายการ)` : label}
              data-testid={`shop-nav-${key}`}
              className={`relative flex min-h-12 items-center justify-center gap-2 rounded-full font-bold ${shop.focus} ${on ? `${shop.greenSoft} px-4 text-base` : 'min-w-12 px-3 text-slate-700 active:bg-slate-100'}`}
            >
              <Icon />
              {on && <span>{label}</span>}
              {badge ? (
                <span className="absolute -right-0.5 -top-0.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-red-600 px-1.5 text-sm font-bold text-white" data-testid="shop-cart-count">
                  {badge > 99 ? '99+' : badge}
                </span>
              ) : null}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

/** "ใส่ … ลงตะกร้าแล้ว" for 3 s after the order sheet adds a product. */
function AddedNote() {
  const shown = useProductSheet((s) => s.added);
  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => {
      if (useProductSheet.getState().added === shown) useProductSheet.setState({ added: null });
    }, 3000);
    return () => clearTimeout(t);
  }, [shown]);
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-24 z-40 flex justify-center px-4">
      {shown && (
        <p className="pointer-events-auto flex max-w-md items-center gap-3 rounded-full bg-slate-900/90 px-4 py-2 text-base font-semibold text-white shadow-lg" data-testid="shop-added-note">
          <span className="min-w-0 truncate">✓ ใส่ {shown.name} ลงตะกร้าแล้ว</span>
          <Link href="/shop/cart" className={`inline-flex min-h-11 shrink-0 items-center rounded-full bg-white px-3 text-[#24601a] ${shop.focus}`}>
            ดูตะกร้า
          </Link>
        </p>
      )}
    </div>
  );
}

/** ☰ menu: pages, categories, the shop's phone. Closes with ✕, Esc, a tap outside or choosing a page. */
function ShopMenu({ onClose }: { onClose: () => void }) {
  const config = useShopSession((s) => s.config);
  const me = useShopSession((s) => s.me);
  const [cats, setCats] = useState<ShopCategory[] | null>(null);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
    shopFetch<ShopCategory[]>('/categories').then(setCats, () => setCats([]));
  }, []);
  const item = `flex min-h-12 items-center gap-3 rounded-2xl px-3 text-lg font-semibold text-slate-900 active:bg-slate-100 ${shop.focus}`;
  return (
    <div className="fixed inset-0 z-50 bg-black/40" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="เมนู"
        data-testid="shop-menu"
        className={`flex h-full w-[85vw] max-w-sm flex-col overflow-y-auto ${shop.bg} p-4 shadow-2xl`}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-xl font-extrabold text-[#24601a]">{config?.storeName || 'ร้านค้า'}</p>
          <button ref={first} type="button" onClick={onClose} className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white text-2xl ${shop.focus}`} aria-label="ปิดเมนู">
            ✕
          </button>
        </div>
        <nav className="space-y-1" aria-label="หน้าในร้าน" onClick={onClose}>
          <Link href="/shop" className={item}><ShopIcons.home /> หน้าแรก</Link>
          <Link href="/shop/products" className={item}><ShopIcons.store /> สินค้าทั้งหมด</Link>
          <Link href="/shop/products?view=favorites" className={item}><ShopIcons.heart /> สินค้าโปรด</Link>
          <Link href="/shop/products?view=frequent" className={item}><span className="flex h-6 w-6 items-center justify-center text-xl" aria-hidden>↻</span> สั่งบ่อย</Link>
          <Link href="/shop/cart" className={item}><ShopIcons.bag /> ตะกร้า</Link>
          <Link href="/shop/orders" className={item}><ShopIcons.user /> ออเดอร์ของฉัน</Link>
          {!me?.member && <Link href="/shop/link" className={item}><ShopIcons.link /> ผูกบัญชีลูกค้าประจำ</Link>}
        </nav>
        {cats && cats.length > 0 && (
          <>
            <p className="mb-1 mt-5 px-3 text-base font-bold text-slate-500">หมวดหมู่สินค้า</p>
            <nav className="space-y-1" aria-label="หมวดหมู่สินค้า" onClick={onClose}>
              {cats.map((c) => (
                <Link key={c.id} href={`/shop/products?category=${encodeURIComponent(c.id)}`} className={`${item} justify-between`}>
                  <span className="min-w-0 truncate">{c.name}</span>
                  <span className="shrink-0 text-base font-normal text-slate-500">{c.count}</span>
                </Link>
              ))}
            </nav>
          </>
        )}
        {config?.storePhone && (
          <a href={`tel:${config.storePhone}`} className={`${btn.secondary} mt-6`}>
            โทรหาร้าน {config.storePhone}
          </a>
        )}
      </div>
    </div>
  );
}
