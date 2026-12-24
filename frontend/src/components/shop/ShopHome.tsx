'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { bannerHref, homeCategoryRows, normalizeHomeSections } from '@shared/shop-home';
import { shopCatalogRequest } from '@shared/shop-catalog';
import { shopFetch, type ShopBanner, type ShopCategory, type ShopProduct, type ShopProductPage } from '@/lib/shop/shop-api';
import { useShopSession } from '@/lib/shop/shop-store';
import { useShopFavorites } from '@/lib/shop/shop-favorites';
import { useProductSheet } from '@/lib/shop/shop-sheet';
import { NoPhoto, ProductCard, SHOP_GRID_CLASS, useShopCardLayout } from './ProductCard';
import { LinkPrompt } from './ShopCatalog';
import { btn, ShopIcons } from './ShopShell';
import { shop } from './shop-theme';

/** products per row, newest products per page (keeps the first open light); which rows: the owner's home sections */
const ROW_SIZE = 8;
const NEW_PAGE = 12;

/**
 * Shop home page (docs/online-shop-home.md), laid out like the owner's reference shop: banner slider, search box with
 * popular words, categories, a row per category, the customer's "สั่งบ่อย" and the newest products. Every product
 * opens the order sheet; "ดูทั้งหมด" goes to the product list (/shop/products) with the matching filter.
 */
function Home() {
  const config = useShopSession((s) => s.config);
  const me = useShopSession((s) => s.me);
  const level = me?.member?.level ?? 1;
  const linkPrompt = useShopFavorites((s) => s.linkPrompt);
  const favError = useShopFavorites((s) => s.error);
  const [cats, setCats] = useState<ShopCategory[] | null>(null);

  useEffect(() => {
    shopFetch<ShopCategory[]>('/categories').then(setCats, () => setCats([]));
  }, []);
  useProductLink();
  useOldListLink();

  const sections = normalizeHomeSections(config?.homeSections ?? null);
  const rows = homeCategoryRows(sections, cats ?? []);
  return (
    <div className="space-y-6" data-testid="shop-home">
      {config?.notice && <p className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-3 text-lg font-semibold text-amber-950">{config.notice}</p>}
      {config?.banners && config.banners.length > 0 && <BannerSlider banners={config.banners} />}
      <SearchBox keywords={config?.keywords ?? []} />
      {!me?.member && (
        <p className="rounded-2xl bg-white px-4 py-2 text-base">
          {me?.profile.name && (
            <>
              สวัสดี <b>{me.profile.name}</b> ·{' '}
            </>
          )}
          <Link href="/shop/link" className={`inline-flex min-h-11 items-center font-bold text-[#24601a] underline underline-offset-4 ${shop.focus}`}>
            เป็นลูกค้าประจำ? ผูกบัญชีเพื่อดูราคาของคุณ
          </Link>
        </p>
      )}
      {favError && (
        <p role="alert" className="flex items-center justify-between gap-3 rounded-2xl border-2 border-red-300 bg-red-50 px-3 py-1 text-lg font-semibold text-red-800">
          {favError}
          <button type="button" onClick={() => useShopFavorites.getState().clearError()} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-xl" aria-label="ปิดข้อความ">
            ✕
          </button>
        </p>
      )}
      {cats && cats.length > 0 && <CategoryStrip cats={cats} />}
      {sections.newest === 'top' && (
        <ProductRow key={`nt-${level}`} title="สินค้าใหม่ล่าสุด" href="/shop/products" request={shopCatalogRequest({ q: '', category: '', view: 'all' }, 1, ROW_SIZE, 'new')} testId="shop-newest-row" />
      )}
      <FrequentRow key={`f-${level}`} />
      {rows.map((c) => (
        <ProductRow key={`${c.id}-${level}`} title={c.name} href={`/shop/products?category=${encodeURIComponent(c.id)}`} request={shopCatalogRequest({ q: '', category: c.id, view: 'all' }, 1, ROW_SIZE, 'new')} testId="shop-category-row" />
      ))}
      {sections.newest === 'bottom' && <NewestGrid key={`n-${level}`} />}
      {linkPrompt && <LinkPrompt pending={me?.linkRequest?.status === 'PENDING'} />}
    </div>
  );
}

/** Old /shop?q=… / ?category=… / ?view=… links (bookmarks, LINE menus from before the home page) open the product list. */
function useOldListLink() {
  const params = useSearchParams();
  const router = useRouter();
  const old = ['q', 'category', 'view'].some((k) => params.get(k));
  useEffect(() => {
    if (old) router.replace(`/shop/products?${params.toString()}`);
  }, [old, params, router]);
}

/** /shop?product=<id> (a banner that leads to one product): opens that product's order sheet once. */
function useProductLink() {
  const params = useSearchParams();
  const router = useRouter();
  const open = useProductSheet((s) => s.open);
  const id = params.get('product');
  const [found, setFound] = useState<ShopProduct | null>(null);
  useEffect(() => {
    if (!id) return;
    router.replace('/shop', { scroll: false });
    shopFetch<{ item: ShopProduct }>(`/products/${encodeURIComponent(id)}`).then(
      (r) => setFound(r.item),
      () => undefined,
    );
  }, [id, router]);
  // opened once the address is back on /shop, so the sheet's own history entry sits on top of it (back closes it)
  const shown = useRef<ShopProduct | null>(null);
  useEffect(() => {
    if (!found || id || shown.current === found) return;
    shown.current = found;
    open(found);
  }, [found, id, open]);
}

/** Banner slider: swipe (scroll-snap), dots, moves on by itself every 5 s unless the customer is touching it. */
function BannerSlider({ banners }: { banners: ShopBanner[] }) {
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const touching = useRef(false);
  const go = useCallback((i: number) => {
    const el = track.current;
    if (!el) return;
    el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  }, []);
  useEffect(() => {
    if (banners.length < 2) return;
    const t = setInterval(() => {
      if (!touching.current && document.visibilityState === 'visible') go((index + 1) % banners.length);
    }, 5000);
    return () => clearInterval(t);
  }, [index, banners.length, go]);
  return (
    <section aria-label="โปรโมชัน" aria-roledescription="carousel" className="mx-auto w-full max-w-3xl" data-testid="shop-banners">
      <div
        ref={track}
        data-scroll-x className="flex snap-x snap-mandatory overflow-x-auto rounded-3xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onScroll={(e) => {
          const el = e.currentTarget;
          const i = Math.round(el.scrollLeft / Math.max(1, el.clientWidth));
          if (i !== index) setIndex(i);
        }}
        onPointerDown={() => (touching.current = true)}
        onPointerUp={() => (touching.current = false)}
        onPointerCancel={() => (touching.current = false)}
      >
        {banners.map((b, i) => {
          const href = bannerHref(b.link);
          const img = (
            // eslint-disable-next-line @next/next/no-img-element -- served by our API, no optimizer through the tunnel
            <img src={b.imageUrl} alt={b.title || `โปรโมชัน ${i + 1}`} className="aspect-[2/1] w-full object-cover" loading={i === 0 ? 'eager' : 'lazy'} />
          );
          return (
            <div key={b.id} className="w-full shrink-0 snap-center" aria-roledescription="slide" aria-label={`${i + 1} จาก ${banners.length}`}>
              {href ? (
                <Link href={href} className={`block ${shop.focus} focus-visible:-outline-offset-4`} data-testid="shop-banner-link">
                  {img}
                </Link>
              ) : (
                img
              )}
            </div>
          );
        })}
      </div>
      {banners.length > 1 && (
        <div className="mt-2 flex justify-center gap-2">
          {banners.map((b, i) => (
            <button key={b.id} type="button" onClick={() => go(i)} className={`flex h-11 w-11 items-center justify-center ${shop.focus}`} aria-label={`ดูโปรโมชันที่ ${i + 1}`} aria-current={i === index ? 'true' : undefined}>
              <span className={`block h-2 rounded-full transition-all ${i === index ? 'w-6 bg-[#367d24]' : 'w-2 bg-slate-300'}`} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/** Search box (goes to the product list) + the owner's popular words. */
function SearchBox({ keywords }: { keywords: string[] }) {
  const router = useRouter();
  const [text, setText] = useState('');
  return (
    <div className="space-y-2">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          // the box's own value (also what was typed before the page finished loading)
          const q = (new FormData(e.currentTarget).get('q')?.toString() ?? text).trim();
          router.push(q ? `/shop/products?q=${encodeURIComponent(q)}` : '/shop/products');
        }}
        className="relative"
      >
        <label htmlFor="shop-home-search" className="sr-only">ค้นหาสินค้า</label>
        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[#367d24]">
          <ShopIcons.search />
        </span>
        <input
          id="shop-home-search"
          name="q"
          type="search"
          enterKeyHint="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="ค้นหาชื่อสินค้า รหัส หรือหมวดหมู่…"
          className="h-14 w-full rounded-full border-0 bg-white pl-12 pr-4 text-lg shadow-[0_1px_6px_rgba(40,70,30,0.10)] placeholder:text-slate-500 focus:outline-none focus:ring-4 focus:ring-[#367d24]/30"
        />
      </form>
      {keywords.length > 0 && (
        <div data-scroll-x className="-mx-4 flex sm:mx-0 items-center gap-2 overflow-x-auto px-4 sm:px-0 pb-1 [scrollbar-width:none]" data-testid="shop-keywords">
          <span className="shrink-0 text-base font-semibold text-slate-500">ยอดนิยม:</span>
          {keywords.map((w) => (
            <Link key={w} href={`/shop/products?q=${encodeURIComponent(w)}`} className={`${shop.chip} ${shop.chipOff} ${shop.focus}`}>
              {w}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function SectionHead({ title, href, badge }: { title: string; href?: string; badge?: string }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-3">
      <h2 className="flex min-w-0 items-center gap-2 text-xl font-extrabold text-slate-900">
        <span className="truncate">{title}</span>
        {badge && <span className="shrink-0 rounded-full bg-amber-400 px-2 text-sm font-bold text-amber-950">{badge}</span>}
      </h2>
      {href && (
        <Link href={href} className={`inline-flex min-h-11 shrink-0 items-center px-1 text-base font-bold text-[#2f7420] ${shop.focus}`}>
          ดูทั้งหมด
        </Link>
      )}
    </div>
  );
}

/** Categories as round pictures with the name and product count (sideways scroll). */
function CategoryStrip({ cats }: { cats: ShopCategory[] }) {
  return (
    <section data-testid="shop-categories">
      <SectionHead title="หมวดหมู่สินค้า" href="/shop/products" />
      <div data-scroll-x className="-mx-4 flex sm:mx-0 snap-x gap-3 overflow-x-auto px-4 sm:px-0 pb-1 [scrollbar-width:none]">
        {cats.map((c) => (
          <Link
            key={c.id}
            href={`/shop/products?category=${encodeURIComponent(c.id)}`}
            className={`flex min-h-16 w-44 shrink-0 snap-start items-center gap-3 rounded-full bg-white py-1.5 pl-1.5 pr-4 shadow-[0_1px_6px_rgba(40,70,30,0.10)] active:bg-slate-50 ${shop.focus}`}
          >
            {c.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- served by our API, no optimizer through the tunnel
              <img src={c.imageUrl} alt="" loading="lazy" className="h-12 w-12 shrink-0 rounded-full bg-[#f4f7f1] object-cover" />
            ) : (
              <NoPhoto className="h-12 w-12 shrink-0 rounded-full" label={false} />
            )}
            <span className="min-w-0">
              <span className="block truncate text-base font-bold leading-tight text-slate-900">{c.name}</span>
              <span className="block text-sm text-slate-500">{c.count.toLocaleString('th-TH')} รายการ</span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

/** A titled sideways row of product cards (a category, สั่งบ่อย). Hidden when it has no product. */
function ProductRow({ title, href, request, testId, badge }: { title: string; href: string; request: string; testId: string; badge?: string }) {
  const [items, setItems] = useState<ShopProduct[] | null>(null);
  useEffect(() => {
    let live = true;
    shopFetch<ShopProductPage>(request).then(
      (r) => live && setItems(r.items),
      () => live && setItems([]),
    );
    return () => {
      live = false;
    };
  }, [request]);
  if (!items || items.length === 0) return null;
  return (
    <section data-testid={testId} aria-label={title}>
      <SectionHead title={title} href={href} badge={badge} />
      <div data-scroll-x className="-mx-4 flex sm:mx-0 snap-x gap-3 overflow-x-auto px-4 sm:px-0 pb-2 [scrollbar-width:none]">
        {items.map((p) => (
          <ProductCard key={p.id} product={p} row />
        ))}
      </div>
    </section>
  );
}

/** "สั่งบ่อย": only for a visitor with a session (LINE) who bought before. */
function FrequentRow() {
  const me = useShopSession((s) => s.me);
  if (!me) return null;
  return <ProductRow title="สั่งบ่อย" href="/shop/products?view=frequent" request={shopCatalogRequest({ q: '', category: '', view: 'frequent' }, 1, ROW_SIZE)} testId="shop-frequent-row" />;
}

/** "สินค้าใหม่ล่าสุด": newest first, more while scrolling (same paging as the product list). */
function NewestGrid() {
  const layout = useShopCardLayout();
  const [items, setItems] = useState<ShopProduct[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const load = useCallback(
    async (p: number) => {
      setLoading(true);
      try {
        const r = await shopFetch<ShopProductPage>(shopCatalogRequest({ q: '', category: '', view: 'all' }, p, NEW_PAGE, 'new'));
        setItems((prev) => (p === 1 ? r.items : [...prev, ...r.items.filter((i) => !prev.some((x) => x.id === i.id))]));
        setPage(p);
        setHasMore(r.hasMore);
      } catch {
        setHasMore(false);
      } finally {
        setLoading(false);
      }
    },
    [],
  );
  useEffect(() => {
    const t = setTimeout(() => void load(1), 0);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || loading || page === 0) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void load(page + 1);
    }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loading, page, load]);
  if (page > 0 && items.length === 0) return null;
  return (
    <section data-testid="shop-newest" aria-label="สินค้าใหม่ล่าสุด">
      <SectionHead title="สินค้าใหม่ล่าสุด" href="/shop/products" />
      <div className={`grid ${layout.columns === 3 ? 'gap-2' : 'gap-3'} ${SHOP_GRID_CLASS[layout.columns]}`}>
        {items.map((p) => (
          <ProductCard key={p.id} product={p} />
        ))}
      </div>
      <div ref={sentinel} aria-hidden className="h-1" />
      {loading && <p className="py-4 text-center text-lg text-slate-700">กำลังโหลด…</p>}
      {hasMore && !loading && page > 0 && (
        <button type="button" className={`${btn.secondary} mt-3 w-full`} onClick={() => void load(page + 1)}>
          ดูสินค้าเพิ่ม
        </button>
      )}
    </section>
  );
}

export function ShopHome() {
  return (
    <Suspense fallback={<p className="py-8 text-center text-lg">กำลังโหลด…</p>}>
      <Home />
    </Suspense>
  );
}
