/**
 * Product photos (docs/product-photos.md): up to 8 per product (patterns / colours); the product form shows 3 frames
 * at a time with ‹ › to move through the rest.
 */
export const MAX_PRODUCT_IMAGES = 8;
export const PRODUCT_IMAGES_VISIBLE = 3;

/** First tile shown so that `index` is inside the window of `visible` tiles out of `count`. */
export function windowStartFor(index: number, count: number, visible = PRODUCT_IMAGES_VISIBLE): number {
  const maxStart = Math.max(0, count - visible);
  return Math.min(maxStart, Math.max(0, index - visible + 1));
}
