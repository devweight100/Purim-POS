'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { readShopGridState, shopCatalogRequest, shopGridSearch, toggleShopView, type ShopGridState } from '@shared/shop-catalog';
import { shopFetch, type ShopCategory, type ShopProduct, type ShopProductPage } from '@/lib/shop/shop-api';
import { useShopSession } from '@/lib/shop/shop-store';
import { useShopFavorites } from '@/lib/shop/shop-favorites';
import { ProductCard, SHOP_GRID_CLASS, useShopCardLayout } from './ProductCard';
import { ImageZoom, type ZoomTarget } from './ImageZoom';
import { btn } from './ShopShell';

/** products per request: 1 / 2 / 3 / 4 / 6 columns fill whole rows */
const PAGE_SIZE = 24;


/**
 * The shop's main page (docs/online-shop-catalog-redesign.md): every product at once in a photo grid, paged by the
 * server while scrolling. Top bar: category dropdown, "♥ โปรด" and "↻ สั่งบ่อย" toggles (the same grid filtered;
 * pressed again = every product), search. The choice lives in the address (?category=&view=&q=) so reload / back keep it.
 */
function Catalog() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const grid = readShopGridState(params);
  const { q, category, view } = grid;
  const me = useShopSession((s) => s.me);
  const config = useShopSession((s) => s.config);
  const level = me?.member?.level ?? 1;
  const isMember = !!me?.member;
  const refreshMe = useShopSession((s) => s.refreshMe);
  const cardLayout = useShopCardLayout();
  const linkPrompt = useShopFavorites((s) => s.linkPrompt);
  const favError = useShopFavorites((s) => s.error);
  const openLinkPrompt = () => useShopFavorites.setState({ linkPrompt: true });

  const [cats, setCats] = useState<ShopCategory[] | null>(null);
  const [items, setItems] = useState<ShopProduct[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [zoom, setZoom] = useState<ZoomTarget | null>(null);
  const [searchText, setSearchText] = useState(q);
  const [shownQ, setShownQ] = useState(q);
  const seq = useRef(0);
  const sentinel = useRef<HTMLDivElement>(null);
  const zoomFrom = useRef<HTMLElement | null>(null);

  // the search box follows the address (back / forward)
  if (shownQ !== q) {
    setShownQ(q);
    setSearchText(q);
  }

  useEffect(() => {
    shopFetch<ShopCategory[]>('/categories').then(setCats, () => setCats([]));
  }, []);

  const setGrid = (next: Partial<ShopGridState>) => {
    router.replace(`${pathname}${shopGridSearch({ ...grid, ...next })}`, { scroll: false });
    window.scrollTo({ top: 0 });
  };

  const load = useCallback(
    async (p: number) => {
      const my = ++seq.current;
      setLoading(true);
      setErr(null);
      try {
        const r = await shopFetch<ShopProductPage>(shopCatalogRequest({ q, category, view }, p, PAGE_SIZE));
        if (my !== seq.current) return;
        // priced at another level than the page knows (link approved / level changed): refresh who we are
        if (r.level !== undefined && r.level !== level) void refreshMe();
        setItems((prev) => (p === 1 ? r.items : [...prev, ...r.items.filter((i) => !prev.some((x) => x.id === i.id))]));
        setPage(p);
        setHasMore(r.hasMore);
        setTotal(r.total);
      } catch (e) {
        if (my !== seq.current) return;
        setErr(e instanceof Error ? e.message : 'โหลดไม่สำเร็จ');
        setHasMore(false);
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [q, category, view, level, refreshMe],
  );

  // "♥ โปรด" needs a linked member: the server says so too; the page asks to link instead of showing an error
  const blockedFav = view === 'favorites' && !!me && !me.member;
  useEffect(() => {
    if (blockedFav) return;
    const t = setTimeout(() => void load(1), 0); // (not inside the effect body: load sets state)
    return () => clearTimeout(t);
  }, [load, blockedFav]);

  // next page while scrolling (the button below stays for keyboards / old phones)
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || loading) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void load(page + 1);
    }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loading, page, load]);

  const pressView = (v: 'favorites' | 'frequent') => {
    if (v === 'favorites' && !isMember && view !== 'favorites') {
      openLinkPrompt();
      return;
    }
    setGrid({ view: toggleShopView(view, v) });
  };

  const catName = category ? cats?.find((c) => c.id === category)?.name : null;
  const title = view === 'favorites' ? 'สินค้าโปรด' : view === 'frequent' ? 'สั่งบ่อย' : q ? `ค้นหา "${q}"` : catName || 'สินค้าทั้งหมด';
  const toggle = (on: boolean) =>
    `inline-flex min-h-12 shrink-0 items-center justify-center gap-1.5 rounded-xl border-2 px-2.5 text-lg font-bold focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400 ${
      on ? 'border-emerald-800 bg-emerald-800 text-white' : 'border-slate-400 bg-white text-slate-900 active:bg-slate-100'
    }`;

  return (
    <div className="space-y-3">
      {config?.notice && <p className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-3 text-lg font-semibold text-amber-950">{config.notice}</p>}
      {!me?.member && (
        <p className="rounded-2xl bg-white px-3 py-2 text-lg">
          สวัสดี <b>{me?.profile.name}</b>{' '}
          <Link href="/shop/link" className="inline-flex min-h-12 items-center font-bold text-emerald-800 underline underline-offset-4">
            เป็นลูกค้าประจำ? กดผูกบัญชีเพื่อดูราคาของคุณ
          </Link>
        </p>
      )}

      {/* top bar, stays under the header while scrolling: category dropdown + ♥ / ↻ toggles */}
      <div className="sticky top-[66px] z-20 -mx-4 border-b-2 border-slate-200 bg-slate-50/95 px-4 py-2 backdrop-blur" data-testid="shop-toolbar">
        <div className="flex items-center gap-2">
          <label htmlFor="shop-category" className="sr-only">หมวดหมู่</label>
          <div className="relative min-w-0 flex-1 sm:max-w-sm">
            <select
              id="shop-category"
              value={category}
              onChange={(e) => setGrid({ category: e.target.value })}
              className="h-12 w-full appearance-none truncate rounded-xl border-2 border-slate-500 bg-white pl-3 pr-8 text-lg font-semibold text-slate-900 focus:border-emerald-700 focus:outline-none focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400"
            >
              <option value="">ทั้งหมด</option>
              {cats?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-700" aria-hidden>
              ▼
            </span>
          </div>
          <button type="button" aria-pressed={view === 'favorites'} onClick={() => pressView('favorites')} className={toggle(view === 'favorites')} data-testid="shop-view-favorites">
            <span aria-hidden className={view === 'favorites' ? 'text-white' : 'text-rose-600'}>♥</span> โปรด
          </button>
          <button type="button" aria-pressed={view === 'frequent'} onClick={() => pressView('frequent')} className={toggle(view === 'frequent')} data-testid="shop-view-frequent">
            <span aria-hidden>↻</span> สั่งบ่อย
          </button>
        </div>
      </div>
      <form
          role="search"
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setGrid({ q: searchText.trim() });
          }}
        >
          <label className="sr-only" htmlFor="shop-search">ค้นหาสินค้า</label>
          <input
            id="shop-search"
            type="search"
            enterKeyHint="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="พิมพ์ชื่อสินค้า เช่น ปูน"
            className="h-12 min-w-0 flex-1 rounded-xl border-2 border-slate-500 bg-white px-3 text-lg placeholder:text-slate-500 focus:border-emerald-700 focus:outline-none"
          />
          <button type="submit" className="inline-flex min-h-12 shrink-0 items-center justify-center rounded-xl bg-emerald-800 px-4 text-lg font-bold text-white active:bg-emerald-900 focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400">
            ค้นหา
          </button>
      </form>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-2xl font-bold">
          {view === 'favorites' && <span className="mr-1 text-rose-600" aria-hidden>♥</span>}
          {view === 'frequent' && <span className="mr-1" aria-hidden>↻</span>}
          {title}
          {total !== null && !blockedFav && <span className="ml-2 text-lg font-semibold text-slate-600">({total.toLocaleString('th-TH')} รายการ)</span>}
        </h1>
        {q && (
          <button type="button" onClick={() => setGrid({ q: '' })} className={`${btn.secondary} min-h-12 rounded-xl px-3 text-base`}>
            ✕ ล้างคำค้น
          </button>
        )}
      </div>
      {view === 'frequent' && !isMember && (
        <p className="rounded-xl bg-white px-3 py-2 text-base text-slate-700">
          แสดงจากออเดอร์ออนไลน์ของคุณ ·{' '}
          <Link href="/shop/link" className="inline-flex min-h-12 items-center font-bold text-emerald-800 underline underline-offset-4">ผูกบัญชีลูกค้าประจำ</Link> เพื่อรวมบิลที่ซื้อหน้าร้าน
        </p>
      )}

      {favError && (
        <p role="alert" className="flex items-center justify-between gap-3 rounded-xl border-2 border-red-300 bg-red-50 px-3 py-1 text-lg font-semibold text-red-800">
          {favError}
          <button type="button" onClick={() => useShopFavorites.getState().clearError()} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-xl" aria-label="ปิดข้อความ">
            ✕
          </button>
        </p>
      )}
      {err && <p className="text-lg font-semibold text-red-800">{err}</p>}
      {blockedFav && (
        <div className="rounded-2xl bg-white p-4 text-lg">
          <p>สินค้าโปรดใช้ได้เมื่อผูกบัญชี LINE กับข้อมูลลูกค้าประจำของร้าน</p>
          <Link href="/shop/link" className={`${btn.primary} mt-3 w-full`}>ผูกบัญชีลูกค้าประจำ</Link>
        </div>
      )}
      {!loading && !err && !blockedFav && total === 0 && (
        <p className="rounded-2xl bg-white p-4 text-lg" data-testid="shop-empty">
          {view === 'favorites'
            ? q || category
              ? 'ไม่มีสินค้าโปรดที่ตรงกับที่เลือก'
              : 'ยังไม่มีสินค้าโปรด กด ♥ ที่มุมรูปสินค้าเพื่อเก็บไว้สั่งครั้งหน้า'
            : view === 'frequent'
              ? q || category
                ? 'ไม่มีสินค้าที่เคยสั่งที่ตรงกับที่เลือก'
                : 'ยังไม่มีประวัติการสั่งซื้อ สินค้าที่คุณสั่งจะมารวมไว้ที่นี่'
              : 'ไม่พบสินค้า ลองพิมพ์คำอื่น หรือเลือกหมวดอื่น'}
        </p>
      )}

      {!blockedFav && (
        <div className={`grid ${cardLayout.columns === 3 ? 'gap-2' : 'gap-3'} ${SHOP_GRID_CLASS[cardLayout.columns]}`} data-testid="shop-grid">
          {items.map((p) => (
            <ProductCard
              key={`${p.id}-${level}`}
              product={p}
              onZoom={(prod) => {
                if (!prod.imageUrl) return;
                zoomFrom.current = document.activeElement as HTMLElement | null;
                setZoom({ id: prod.id, name: prod.name, imageUrl: prod.imageUrl });
              }}
            />
          ))}
        </div>
      )}
      <div ref={sentinel} aria-hidden className="h-1" />
      {loading && <p className="py-4 text-center text-lg text-slate-700">กำลังโหลด…</p>}
      {hasMore && !loading && (
        <button type="button" className={`${btn.secondary} w-full`} onClick={() => void load(page + 1)}>
          ดูสินค้าเพิ่ม
        </button>
      )}

      {zoom && (
        <ImageZoom
          target={zoom}
          onClose={() => {
            setZoom(null);
            const back = zoomFrom.current;
            setTimeout(() => back?.focus?.({ preventScroll: true }), 0);
          }}
        />
      )}
      {linkPrompt && <LinkPrompt pending={me?.linkRequest?.status === 'PENDING'} />}
    </div>
  );
}

/** ♥ pressed by a visitor who is not linked to a member yet. */
function LinkPrompt({ pending }: { pending: boolean }) {
  const close = () => useShopFavorites.getState().closePrompt();
  const first = useRef<HTMLAnchorElement & HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shop-link-prompt-title"
        data-testid="shop-link-prompt"
        className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            close();
          }
        }}
      >
        <h2 id="shop-link-prompt-title" className="text-2xl font-bold">
          <span className="text-rose-600" aria-hidden>♥</span> เก็บสินค้าโปรด
        </h2>
        {pending ? (
          <p className="text-lg">ร้านกำลังตรวจสอบคำขอผูกบัญชีของคุณ เมื่ออนุมัติแล้วจะกด ♥ เก็บสินค้าไว้สั่งครั้งหน้าได้</p>
        ) : (
          <p className="text-lg">ผูกบัญชี LINE กับข้อมูลลูกค้าประจำของร้านก่อน แล้วกด ♥ เก็บสินค้าไว้สั่งครั้งหน้าได้ทุกเครื่อง</p>
        )}
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          {pending ? (
            <button ref={first} type="button" className={`${btn.primary} flex-1`} onClick={close}>
              ตกลง
            </button>
          ) : (
            <>
              <Link ref={first} href="/shop/link" className={`${btn.primary} flex-1`} onClick={close}>
                ผูกบัญชีลูกค้าประจำ
              </Link>
              <button type="button" className={`${btn.secondary} flex-1`} onClick={close}>
                ไว้ทีหลัง
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function ShopCatalog() {
  return (
    <Suspense fallback={<p className="py-8 text-center text-lg">กำลังโหลด…</p>}>
      <Catalog />
    </Suspense>
  );
}
