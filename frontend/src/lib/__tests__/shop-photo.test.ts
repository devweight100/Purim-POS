import { describe, expect, it } from 'vitest';
import { cardPhotoSizes, fullPhotoUrl, photoSrcSet } from '../shop/shop-photo';

describe('shop photos: thumbnail + full photo, the browser picks by card width (owner 2026-12-23 "ภาพไม่ชัด")', () => {
  it('srcset lists the 240 px thumbnail and the 900 px photo', () => {
    expect(photoSrcSet('/api/public/shop/images/a1')).toBe('/api/public/shop/images/a1 240w, /api/public/shop/images/a1?size=full 900w');
    expect(fullPhotoUrl('/x?v=2')).toBe('/x?v=2&size=full');
  });
  it('sizes follow the owner\'s cards per row (2 per row on a phone = half the screen)', () => {
    expect(cardPhotoSizes(2)).toBe('(min-width: 1280px) 20vw, (min-width: 1024px) 25vw, (min-width: 640px) 34vw, 50vw');
    expect(cardPhotoSizes(1).endsWith(', 100vw')).toBe(true);
    expect(cardPhotoSizes(3, true)).toBe('min(44vw, 13rem)');
  });
});
