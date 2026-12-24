/**
 * Online shop home page (docs/online-shop-home.md): the owner's banners and popular search words. The one rule for
 * what may be saved and where a banner leads; used by the backend (save / public config) and both pages.
 */

export const SHOP_HOME_LIMITS = {
  /** banners shown in the slider */
  maxBanners: 8,
  /** popular search words under the search box */
  maxKeywords: 12,
  keywordMaxLength: 30,
  bannerTitleMax: 60,
  /** a banner photo is resized by the browser (1200 px wide JPEG, a few hundred kB); anything bigger is refused */
  bannerMaxDataUrl: 3_000_000,
  linkValueMax: 80,
} as const;

/** Where a tap on a banner goes: nowhere, a category's products, a search, or one product (its order sheet). */
export const BANNER_LINK_KINDS = ['none', 'category', 'search', 'product'] as const;
export type BannerLinkKind = (typeof BANNER_LINK_KINDS)[number];

export interface BannerLink {
  kind: BannerLinkKind;
  /** category id / search text / product id; '' for none */
  value: string;
}

export const BANNER_LINK_LABEL: Record<BannerLinkKind, string> = {
  none: 'ไม่ลิงก์ (แสดงรูปอย่างเดียว)',
  category: 'หมวดหมู่สินค้า',
  search: 'ค้นหาคำ',
  product: 'สินค้าชิ้นเดียว',
};

/** Popular search words: trimmed, inner spaces collapsed, empty / duplicate (case-insensitive) dropped, capped. */
export function normalizeShopKeywords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    const w = v.replace(/\s+/g, ' ').trim().slice(0, SHOP_HOME_LIMITS.keywordMaxLength).trim();
    const key = w.toLowerCase();
    if (!w || seen.has(key)) continue;
    seen.add(key);
    out.push(w);
    if (out.length >= SHOP_HOME_LIMITS.maxKeywords) break;
  }
  return out;
}

/** A banner's link from stored / sent values: unknown kind or an empty value = no link. */
export function normalizeBannerLink(kind: unknown, value: unknown): BannerLink {
  const k = typeof kind === 'string' && (BANNER_LINK_KINDS as readonly string[]).includes(kind) ? (kind as BannerLinkKind) : 'none';
  const v = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, SHOP_HOME_LIMITS.linkValueMax) : '';
  if (k === 'none' || !v) return { kind: 'none', value: '' };
  return { kind: k, value: v };
}

/**
 * The shop address a banner opens (category / search go to the product list; a product opens its order sheet on the
 * home page). null = the banner is a picture only.
 */
export function bannerHref(link: BannerLink): string | null {
  const q = (k: string, v: string) => `${k}=${encodeURIComponent(v)}`;
  switch (link.kind) {
    case 'category':
      return `/shop/products?${q('category', link.value)}`;
    case 'search':
      return `/shop/products?${q('q', link.value)}`;
    case 'product':
      return `/shop?${q('product', link.value)}`;
    default:
      return null;
  }
}

/**
 * What the shop home page shows under the category strip (owner 2026-12-23 "สามารถจัดเองได้ไหมว่า ในหน้าแรกจะให้โชว์
 * สินค้าหมวดหมู่ไหน หรือสินค้าเข้าใหม่", docs/online-shop-photos-home-visibility.md):
 * - `categories`: 'auto' = the first 3 categories that have products (the page before this setting); otherwise the
 *   owner's categories in order, one sideways row each (newest 8 + "ดูทั้งหมด"); [] = no category rows.
 * - `newest`: สินค้าใหม่ล่าสุด as the long grid at the bottom (default), as a sideways row at the top, or not shown.
 * Saved as `online_shop_config.home_sections`; null = the default (the page looks exactly as before).
 */
export const HOME_NEWEST_PLACES = ['bottom', 'top', 'off'] as const;
export type HomeNewestPlace = (typeof HOME_NEWEST_PLACES)[number];

export const HOME_NEWEST_LABEL: Record<HomeNewestPlace, string> = {
  bottom: 'ท้ายหน้า (ตารางยาว เลื่อนดูต่อได้)',
  top: 'บนสุด (แถวเลื่อนข้าง 8 ชิ้นล่าสุด)',
  off: 'ไม่แสดง',
};

export interface ShopHomeSections {
  categories: 'auto' | string[];
  newest: HomeNewestPlace;
}

export const HOME_SECTION_LIMITS = { maxCategoryRows: 8, autoCategoryRows: 3 } as const;

export const DEFAULT_HOME_SECTIONS: ShopHomeSections = { categories: 'auto', newest: 'bottom' };

/** Saved / sent sections, cleaned: unknown values = default, category ids trimmed, de-duplicated and capped. */
export function normalizeHomeSections(raw: unknown): ShopHomeSections {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const newest = (HOME_NEWEST_PLACES as readonly string[]).includes(r.newest as string) ? (r.newest as HomeNewestPlace) : DEFAULT_HOME_SECTIONS.newest;
  let categories: ShopHomeSections['categories'] = 'auto';
  if (Array.isArray(r.categories)) {
    const seen = new Set<string>();
    categories = [];
    for (const v of r.categories) {
      const id = typeof v === 'string' ? v.trim().slice(0, 64) : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      categories.push(id);
      if (categories.length >= HOME_SECTION_LIMITS.maxCategoryRows) break;
    }
  }
  return { categories, newest };
}

/**
 * The category rows the home page draws, from the shop's categories (in their menu order, with product counts):
 * 'auto' = the first 3 with products; a chosen list = those still in the shop with products, in the owner's order.
 */
export function homeCategoryRows<C extends { id: string; count: number }>(sections: ShopHomeSections, cats: C[]): C[] {
  const withProducts = cats.filter((c) => c.count > 0);
  if (sections.categories === 'auto') return withProducts.slice(0, HOME_SECTION_LIMITS.autoCategoryRows);
  const byId = new Map(withProducts.map((c) => [c.id, c]));
  return sections.categories.map((id) => byId.get(id)).filter((c): c is C => !!c);
}
