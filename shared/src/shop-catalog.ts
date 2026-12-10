/**
 * Online shop catalogue grid (docs/online-shop-catalog-redesign.md): the one rule for what the grid asks for and how
 * the page keeps it in its address. Used by the backend (GET /api/public/shop/products, /favorites, /frequent) and by
 * the shop page. Which products are public at all stays in the SQL of the catalogue (active, not a service product).
 */

/** "ทั้งหมด" (every public product), "♥ โปรด" (the member's favourites), "↻ สั่งบ่อย" (bought before, most often first). */
export const SHOP_VIEWS = ['all', 'favorites', 'frequent'] as const;
export type ShopView = (typeof SHOP_VIEWS)[number];

export const SHOP_CATALOG_LIMITS = {
  /** products per page (the page asks for 24: 2 / 3 / 4 columns fill whole rows) */
  defaultLimit: 20,
  maxLimit: 40,
  maxPage: 10_000,
  /** search words used (every word must match the name or the SKU) */
  maxWords: 5,
  maxQueryLength: 80,
  /** favourites one member may keep */
  maxFavorites: 500,
} as const;

/** Grid order: by name (the list page) or newest first (the home page's "สินค้าใหม่ล่าสุด" row). Only for view "all". */
export const SHOP_SORTS = ['name', 'new'] as const;
export type ShopSort = (typeof SHOP_SORTS)[number];

export function parseShopView(raw: unknown): ShopView {
  return typeof raw === 'string' && (SHOP_VIEWS as readonly string[]).includes(raw) ? (raw as ShopView) : 'all';
}

export interface ShopCatalogQuery {
  page: number;
  limit: number;
  /** search words (empty = no search) */
  words: string[];
  /** '' = every category; 'none' = products without a category */
  categoryId: string;
  view: ShopView;
  sort: ShopSort;
}

const int = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.max(min, Math.min(max, n)) : dflt;
};

/** Query string of the catalogue request -> safe, bounded values (anything odd falls back to the default). */
export function parseShopCatalogQuery(raw: Record<string, unknown> | null | undefined): ShopCatalogQuery {
  const q = raw || {};
  const text = typeof q.q === 'string' ? q.q.trim().slice(0, SHOP_CATALOG_LIMITS.maxQueryLength) : '';
  return {
    page: int(q.page, 1, SHOP_CATALOG_LIMITS.maxPage, 1),
    limit: int(q.limit, 1, SHOP_CATALOG_LIMITS.maxLimit, SHOP_CATALOG_LIMITS.defaultLimit),
    words: text.split(/\s+/).filter(Boolean).slice(0, SHOP_CATALOG_LIMITS.maxWords),
    categoryId: typeof q.categoryId === 'string' ? q.categoryId.slice(0, 64) : '',
    view: parseShopView(q.view),
    sort: q.sort === 'new' ? 'new' : 'name',
  };
}

/** What the shop page shows, kept in its address (?q=&category=&view=) so reload / back keep the same grid. */
export interface ShopGridState {
  q: string;
  category: string;
  view: ShopView;
}

/** Reads the page address. Old links `/shop/products?category=<id>&name=<name>` keep working (name is ignored). */
export function readShopGridState(params: { get(name: string): string | null }): ShopGridState {
  return {
    q: (params.get('q') || '').trim().slice(0, SHOP_CATALOG_LIMITS.maxQueryLength),
    category: (params.get('category') || '').slice(0, 64),
    view: parseShopView(params.get('view')),
  };
}

/**
 * `a=1&b=x+y`: the same text as URLSearchParams (form encoding: space -> '+', `!'()~` escaped too). shared/ has no DOM
 * or Node lib (shared/tsconfig.json), so URLSearchParams is not used here.
 */
function formQuery(pairs: [string, string][]): string {
  const enc = (v: string) =>
    encodeURIComponent(v)
      .replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
      .replace(/%20/g, '+');
  return pairs.map(([k, v]) => `${enc(k)}=${enc(v)}`).join('&');
}

/** The page address part for a grid state (empty values left out; '' when it is the plain "all products" grid). */
export function shopGridSearch(s: ShopGridState): string {
  const p: [string, string][] = [];
  if (s.q) p.push(['q', s.q]);
  if (s.category) p.push(['category', s.category]);
  if (s.view !== 'all') p.push(['view', s.view]);
  const out = formQuery(p);
  return out ? `?${out}` : '';
}

/** The ♥ / ↻ buttons are toggles: pressing the active one goes back to every product. */
export function toggleShopView(current: ShopView, pressed: Exclude<ShopView, 'all'>): ShopView {
  return current === pressed ? 'all' : pressed;
}

/** API request for one page of the grid (`sort` 'new' = newest first, for the home page's rows). */
export function shopCatalogRequest(s: ShopGridState, page: number, limit: number, sort: ShopSort = 'name'): string {
  const p: [string, string][] = [['page', String(page)], ['limit', String(limit)]];
  if (s.q) p.push(['q', s.q]);
  if (s.category) p.push(['categoryId', s.category]);
  if (s.view !== 'all') p.push(['view', s.view]);
  if (sort !== 'name') p.push(['sort', sort]);
  return `/products?${formQuery(p)}`;
}
