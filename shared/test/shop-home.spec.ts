/** Online shop home rules (docs/online-shop-home.md). Runs under backend jest and frontend vitest. */
import { bannerHref, normalizeBannerLink, normalizeShopKeywords, SHOP_HOME_LIMITS } from '../src/shop-home';

describe('normalizeShopKeywords', () => {
  it('trims, collapses spaces, drops empty and duplicates (any case), keeps the order', () => {
    expect(normalizeShopKeywords(['  ปูน ', 'สี  ทา บ้าน', '', 'ปูน', 'PVC', 'pvc', 3, null])).toEqual(['ปูน', 'สี ทา บ้าน', 'PVC']);
  });
  it('caps the count and the length; anything that is not a list = none', () => {
    const many = Array.from({ length: 30 }, (_, i) => `คำ${i}`);
    expect(normalizeShopKeywords(many)).toHaveLength(SHOP_HOME_LIMITS.maxKeywords);
    expect(normalizeShopKeywords(['ก'.repeat(80)])[0]).toHaveLength(SHOP_HOME_LIMITS.keywordMaxLength);
    expect(normalizeShopKeywords('ปูน')).toEqual([]);
    expect(normalizeShopKeywords(null)).toEqual([]);
  });
});

describe('banner links', () => {
  it('unknown kind or empty value = picture only', () => {
    expect(normalizeBannerLink('somewhere', 'x')).toEqual({ kind: 'none', value: '' });
    expect(normalizeBannerLink('category', '  ')).toEqual({ kind: 'none', value: '' });
    expect(normalizeBannerLink('none', 'abc')).toEqual({ kind: 'none', value: '' });
    expect(normalizeBannerLink('search', '  ชุด   ตักทราย ')).toEqual({ kind: 'search', value: 'ชุด ตักทราย' });
    expect(normalizeBannerLink('product', 'p'.repeat(200)).value).toHaveLength(SHOP_HOME_LIMITS.linkValueMax);
  });
  it('where a tap goes', () => {
    expect(bannerHref({ kind: 'none', value: '' })).toBeNull();
    expect(bannerHref({ kind: 'category', value: 'c 1' })).toBe('/shop/products?category=c%201');
    expect(bannerHref({ kind: 'search', value: 'ปูน' })).toBe('/shop/products?q=%E0%B8%9B%E0%B8%B9%E0%B8%99');
    expect(bannerHref({ kind: 'product', value: 'p1' })).toBe('/shop?product=p1');
  });
});
