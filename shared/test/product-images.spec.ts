/** Product photos window (shared/src/product-images.ts). Runs under backend jest and frontend vitest. */
import { MAX_PRODUCT_IMAGES, PRODUCT_IMAGES_VISIBLE, windowStartFor } from '../src/product-images';

describe('product photos window (docs/product-photos.md)', () => {
  it('8 photos, 3 frames at a time', () => {
    expect(MAX_PRODUCT_IMAGES).toBe(8);
    expect(PRODUCT_IMAGES_VISIBLE).toBe(3);
  });
  it('keeps the wanted tile inside the window', () => {
    expect(windowStartFor(0, 3)).toBe(0);
    expect(windowStartFor(2, 3)).toBe(0);
    expect(windowStartFor(3, 4)).toBe(1); // 3 photos + the add frame
    expect(windowStartFor(7, 8)).toBe(5);
    expect(windowStartFor(7, 9)).toBe(5);
    expect(windowStartFor(1, 2)).toBe(0); // fewer tiles than frames
  });
});
