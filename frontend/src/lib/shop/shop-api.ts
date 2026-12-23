/**
 * Online shop (LINE LIFF) client: talks only to /api/public/shop/* (the routes reachable through the tunnel).
 * The shop session token (not a staff login) is kept in memory and localStorage.
 */
import type { PriceLevel } from '@shared/online-shop';
import type { ShopCardLayout } from '@shared/shop-card-layout';
import type { BannerLink, ShopHomeSections } from '@shared/shop-home';

export interface ShopConfig {
  open: boolean;
  liffId: string | null;
  devLogin: boolean;
  /** the counter "ผูก LINE" QR page signs in even while the shop takes no orders (docs/line-link-qr.md); missing on an old server */
  joinOpen?: boolean;
  storeName: string;
  branchName: string | null;
  storePhone: string | null;
  storeAddress: string | null;
  allowPickup: boolean;
  allowDelivery: boolean;
  notice: string | null;
  levelNames: Record<PriceLevel, string>;
  /** product card layout chosen in the back office (docs/online-shop-card-layout.md); missing on an old server */
  cardLayout?: ShopCardLayout;
  /** home page (docs/online-shop-home.md); missing on an old server */
  banners?: ShopBanner[];
  keywords?: string[];
  /** which categories / สินค้าใหม่ the home page shows (docs/online-shop-photos-home-visibility.md); missing on an old server */
  homeSections?: ShopHomeSections;
  /** the shop logo under the shop prefix; null = no logo set */
  logoUrl?: string | null;
}

export interface ShopBanner {
  id: string;
  title: string | null;
  link: BannerLink;
  imageUrl: string;
}

export interface ShopMe {
  profile: { name: string; picture: string | null; test: boolean };
  member: { name: string; level: PriceLevel; levelName: string; deliveryFee: number | null } | null;
  contact: { name: string; phone: string; address: string };
  linkRequest: { status: 'PENDING' | 'APPROVED' | 'REJECTED'; phone: string; note: string | null; createdAt: string } | null;
}

export interface ShopUnit {
  id: string | null;
  name: string;
  price: number;
  inStock: boolean;
  /** members only: false = no price at the member's level for this unit, the retail price is shown */
  levelPrice?: boolean;
}

export interface ShopProduct {
  id: string;
  name: string;
  /** only when the card layout shows the SKU */
  sku?: string;
  categoryId: string;
  imageUrl: string | null;
  units: ShopUnit[];
  inStock: boolean;
  /** linked members only: in the member's ♥ list */
  favorite?: boolean;
  /** "สั่งบ่อย" view: how many bills / orders contained it */
  boughtCount?: number;
  /** colour / pattern options to pick when ordering (docs/product-variant-options.md); absent = none */
  variantOptions?: string[];
}

/** One page of the catalogue grid (GET /products, /favorites, /frequent). */
export interface ShopProductPage {
  items: ShopProduct[];
  total: number;
  hasMore: boolean;
  page: number;
  /** price level the server priced the page at */
  level?: number;
  view?: 'all' | 'favorites' | 'frequent';
}

/** Photos of one product for the zoom viewer (GET /products/:id/images). */
export interface ShopProductImages {
  images: { id: string; thumbUrl: string; url: string }[];
}

export interface ShopCategory {
  id: string;
  name: string;
  count: number;
  imageUrl: string | null;
}

export interface ShopOrderItem {
  productId: string;
  name: string;
  unitName: string;
  quantity: number;
  unitPrice: number;
  total: number;
  /** colour / pattern picks of the line; absent = mixed */
  variantPicks?: { name: string; qty: number }[];
  /** the customer's note on the line (docs/online-shop-line-note.md); absent = none */
  note?: string;
}

export type ShopOrderStatus = 'NEW' | 'ACCEPTED' | 'PREPARING' | 'READY' | 'DELIVERING' | 'DONE' | 'CANCELLED';

export interface ShopOrder {
  id: string;
  orderNo: string;
  status: ShopOrderStatus;
  statusLabel: string;
  fulfillment: 'PICKUP' | 'DELIVERY';
  contactName: string;
  contactPhone: string;
  address: string | null;
  note: string | null;
  subtotal: number;
  deliveryFee: number | null;
  feePending: boolean;
  totalAmount: number;
  rejectReason: string | null;
  paid: boolean;
  createdAt: string;
  items: ShopOrderItem[];
  payment?: { amount: number; payload: string; accountName: string; bankName: string; maskedId: string } | null;
}

export interface ShopQuote {
  lines: { productId: string; unitId: string | null; ok: boolean; name?: string; unitName?: string; quantity: number; unitPrice: number; total: number; problem: string | null }[];
  subtotal: number;
  deliveryFee: number | null;
  feePending: boolean;
  total: number;
  fulfillment: 'PICKUP' | 'DELIVERY';
  /** price level the server priced the cart at */
  level?: PriceLevel;
}

const TOKEN_KEY = 'purim-shop-session';
let token: string | null = null;

export function loadToken(): string | null {
  if (token) return token;
  try {
    const raw = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null') as { token: string; expiresAt: string } | null;
    if (raw && Date.parse(raw.expiresAt) > Date.now() + 3600_000) token = raw.token;
  } catch {
    /* ignore */
  }
  return token;
}

export function saveToken(t: string | null, expiresAt?: string) {
  token = t;
  try {
    if (t && expiresAt) localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: t, expiresAt }));
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export class ShopError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export async function shopFetch<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const t = loadToken();
  if (t) headers.authorization = `Bearer ${t}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`/api/public/shop${path}`, { method: init.method || 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), cache: 'no-store' });
  } catch {
    throw new ShopError('ต่ออินเทอร์เน็ตไม่ได้ กรุณาลองใหม่', 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message;
    throw new ShopError(typeof msg === 'string' && msg ? msg : 'เกิดข้อผิดพลาด กรุณาลองใหม่', res.status, typeof data?.code === 'string' ? data.code : undefined);
  }
  return data as T;
}

/** money in the shop: same rule as the back office (formatCurrency): always 2 decimals */
export const baht = (n: number) => (n < 0 ? '-฿' : '฿') + Math.abs(n).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
