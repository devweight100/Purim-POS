/**
 * Online shop product card layout (owner 2026-12-05, docs/online-shop-card-layout.md): what the LINE shop's product
 * cards show and how big. Set in the back office (การ์ดสินค้าร้านออนไลน์), stored on the server
 * (online_shop_config.card_layout), read by the shop page through GET /api/public/shop/config.
 *
 * One rule, one place: the server normalizes what it stores and what it sends, the back-office page and the shop
 * page use the same defaults and size tables. Anything unknown or missing falls back to the default, and the
 * defaults are exactly the card as it looked before this setting existed.
 */

export type CardTextSize = 'sm' | 'md' | 'lg' | 'xl';
export type CardImageSize = 'small' | 'medium' | 'large';
export type CardImageFit = 'contain' | 'cover';
export type CardColumns = 1 | 2 | 3;
export type CardNameLines = 1 | 2 | 3;

export interface ShopCardLayout {
  /** cards per row on a phone (wider screens add columns from this) */
  columns: CardColumns;
  showImage: boolean;
  /** photo height: small = wide (4:3), medium = square, large = tall (3:4) */
  imageSize: CardImageSize;
  /** contain = whole photo visible, cover = photo fills the frame (edges may be cut) */
  imageFit: CardImageFit;
  nameSize: CardTextSize;
  /** at most this many lines of the name, the rest is cut with "…" */
  nameLines: CardNameLines;
  showSku: boolean;
  skuSize: CardTextSize;
  showPrice: boolean;
  priceSize: CardTextSize;
  /** "/ ชิ้น" after the price */
  showUnitName: boolean;
  /** มีของ / หมด on the photo */
  showStockBadge: boolean;
  /** ♥ on the photo */
  showFavorite: boolean;
  /** "↻ สั่งแล้ว N ครั้ง" in the สั่งบ่อย view */
  showBoughtCount: boolean;
  /** unit buttons (ชิ้น / แพ็ค / ลัง) when a product has more than one unit; hidden = the first unit in stock */
  showUnitChoice: boolean;
  /** − 1 + quantity stepper; hidden = "+ ใส่ตะกร้า" adds 1 each press */
  showQtyStepper: boolean;
}

/** The card as it was before the setting existed (2026-12-03 redesign). */
export const DEFAULT_SHOP_CARD_LAYOUT: Readonly<ShopCardLayout> = Object.freeze({
  columns: 2,
  showImage: true,
  imageSize: 'medium',
  imageFit: 'contain',
  nameSize: 'lg',
  nameLines: 2,
  showSku: false,
  skuSize: 'sm',
  showPrice: true,
  priceSize: 'lg',
  showUnitName: true,
  showStockBadge: true,
  showFavorite: true,
  showBoughtCount: true,
  showUnitChoice: true,
  showQtyStepper: true,
});

export const CARD_TEXT_SIZES: readonly CardTextSize[] = ['sm', 'md', 'lg', 'xl'];
export const CARD_IMAGE_SIZES: readonly CardImageSize[] = ['small', 'medium', 'large'];
export const CARD_IMAGE_FITS: readonly CardImageFit[] = ['contain', 'cover'];
export const CARD_COLUMNS: readonly CardColumns[] = [1, 2, 3];
export const CARD_NAME_LINES: readonly CardNameLines[] = [1, 2, 3];

/** Font sizes in px per field (lg name = 18 px and lg price = 20 px are the old card). */
export const CARD_FONT_PX: Readonly<Record<'name' | 'sku' | 'price', Record<CardTextSize, number>>> = Object.freeze({
  name: { sm: 15, md: 16, lg: 18, xl: 22 },
  sku: { sm: 14, md: 15, lg: 16, xl: 18 },
  price: { sm: 16, md: 18, lg: 20, xl: 26 },
});

/** CSS aspect-ratio of the photo frame. */
export const CARD_IMAGE_RATIO: Readonly<Record<CardImageSize, string>> = Object.freeze({ small: '4 / 3', medium: '1 / 1', large: '3 / 4' });

/** Thai labels for the back-office page. */
export const CARD_TEXT_SIZE_LABELS: Readonly<Record<CardTextSize, string>> = Object.freeze({ sm: 'เล็ก', md: 'กลาง', lg: 'ใหญ่', xl: 'ใหญ่มาก' });
export const CARD_IMAGE_SIZE_LABELS: Readonly<Record<CardImageSize, string>> = Object.freeze({ small: 'เตี้ย (4:3)', medium: 'จัตุรัส (1:1)', large: 'สูง (3:4)' });
export const CARD_IMAGE_FIT_LABELS: Readonly<Record<CardImageFit, string>> = Object.freeze({ contain: 'เห็นทั้งรูป', cover: 'เต็มกรอบ' });

const BOOL_KEYS = [
  'showImage', 'showSku', 'showPrice', 'showUnitName', 'showStockBadge', 'showFavorite', 'showBoughtCount', 'showUnitChoice', 'showQtyStepper',
] as const satisfies readonly (keyof ShopCardLayout)[];

function pick<T>(allowed: readonly T[], v: unknown, fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

/** Any stored / sent value -> a complete, valid layout (unknown fields dropped, bad values = default). */
export function normalizeShopCardLayout(raw: unknown): ShopCardLayout {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_SHOP_CARD_LAYOUT;
  const out: ShopCardLayout = {
    ...d,
    columns: pick(CARD_COLUMNS, Number(r.columns), d.columns),
    imageSize: pick(CARD_IMAGE_SIZES, r.imageSize, d.imageSize),
    imageFit: pick(CARD_IMAGE_FITS, r.imageFit, d.imageFit),
    nameSize: pick(CARD_TEXT_SIZES, r.nameSize, d.nameSize),
    nameLines: pick(CARD_NAME_LINES, Number(r.nameLines), d.nameLines),
    skuSize: pick(CARD_TEXT_SIZES, r.skuSize, d.skuSize),
    priceSize: pick(CARD_TEXT_SIZES, r.priceSize, d.priceSize),
  };
  for (const k of BOOL_KEYS) out[k] = typeof r[k] === 'boolean' ? (r[k] as boolean) : d[k];
  return out;
}

/** Columns of the grid per screen width, from the phone setting: [phone, ≥640, ≥1024, ≥1280]. */
export function shopGridColumns(columns: CardColumns): [number, number, number, number] {
  if (columns === 1) return [1, 2, 3, 4];
  if (columns === 3) return [3, 4, 5, 6];
  return [2, 3, 4, 5];
}

/**
 * The − 1 + stepper needs two 44 px buttons and a number box: at 3 cards per row a phone card is too narrow
 * (~95 px inside), so there "+ ใส่ตะกร้า" adds 1 per press and the quantity is changed in the cart.
 */
export function cardShowsQtyStepper(layout: Pick<ShopCardLayout, 'showQtyStepper' | 'columns'>): boolean {
  return layout.showQtyStepper && layout.columns < 3;
}
