import { shopGridColumns, type CardColumns } from '@shared/shop-card-layout';

/**
 * Shop product photos in two sizes (owner 2026-12-23 "ภาพที่แสดงในเว็บขายของไลน์ไม่ชัดเลย", docs/online-shop-photos-home-visibility.md):
 * `/api/public/shop/images/:id` is the ~240 px thumbnail the back office makes on upload; `?size=full` is the photo
 * itself (up to 900 px). A 2-per-row phone card is ~165 CSS px = 330-500 screen pixels, so the thumbnail alone was
 * stretched 2x. The card gives the browser both with their widths and how wide the card is drawn; it picks the
 * thumbnail where that is enough (small cards, low-density screens) and the full photo elsewhere.
 */
export const SHOP_THUMB_WIDTH = 240;
export const SHOP_FULL_WIDTH = 900;

export const fullPhotoUrl = (thumb: string) => `${thumb}${thumb.includes('?') ? '&' : '?'}size=full`;

export const photoSrcSet = (thumb: string) => `${thumb} ${SHOP_THUMB_WIDTH}w, ${fullPhotoUrl(thumb)} ${SHOP_FULL_WIDTH}w`;

/** `sizes` of a card photo: the card's share of the screen at each grid breakpoint (row cards: 44vw, at most 13rem). */
export function cardPhotoSizes(columns: CardColumns, row = false): string {
  if (row) return 'min(44vw, 13rem)';
  const [phone, sm, lg, xl] = shopGridColumns(columns);
  const vw = (n: number) => `${Math.ceil(100 / n)}vw`;
  return `(min-width: 1280px) ${vw(xl)}, (min-width: 1024px) ${vw(lg)}, (min-width: 640px) ${vw(sm)}, ${vw(phone)}`;
}
