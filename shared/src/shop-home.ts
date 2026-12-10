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
