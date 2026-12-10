/** Online shop catalogue grid rules (docs/online-shop-catalog-redesign.md). Runs under backend jest and frontend vitest. */
import {
  parseShopCatalogQuery,
  parseShopView,
  readShopGridState,
  SHOP_CATALOG_LIMITS,
  shopCatalogRequest,
  shopGridSearch,
  toggleShopView,
} from '../src/shop-catalog';

describe('shop catalogue grid', () => {
  it('views: only all / favorites / frequent, anything else is all', () => {
    expect(parseShopView('favorites')).toBe('favorites');
    expect(parseShopView('frequent')).toBe('frequent');
    expect(parseShopView('FAVORITES')).toBe('all');
    expect(parseShopView(undefined)).toBe('all');
    expect(parseShopView(['favorites'])).toBe('all');
  });

  it('request query is bounded: page, limit, at most 5 search words, category id length', () => {
    expect(parseShopCatalogQuery({})).toEqual({ page: 1, limit: SHOP_CATALOG_LIMITS.defaultLimit, words: [], categoryId: '', view: 'all', sort: 'name' });
    expect(parseShopCatalogQuery({ page: '3', limit: '24', q: '  ปูน   ช้าง ', categoryId: 'c1', view: 'frequent' })).toEqual({
      page: 3, limit: 24, words: ['ปูน', 'ช้าง'], categoryId: 'c1', view: 'frequent', sort: 'name',
    });
    expect(parseShopCatalogQuery({ sort: 'new' }).sort).toBe('new');
    expect(parseShopCatalogQuery({ sort: 'price; drop' }).sort).toBe('name');
    const odd = parseShopCatalogQuery({ page: '-4', limit: '1000', q: 'a b c d e f g', categoryId: 'x'.repeat(100) });
    expect(odd.page).toBe(1);
    expect(odd.limit).toBe(SHOP_CATALOG_LIMITS.maxLimit);
    expect(odd.words).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(odd.categoryId).toHaveLength(64);
    expect(parseShopCatalogQuery({ page: 'abc', limit: '0' })).toMatchObject({ page: 1, limit: SHOP_CATALOG_LIMITS.defaultLimit });
    expect(parseShopCatalogQuery({ page: 99999999 }).page).toBe(SHOP_CATALOG_LIMITS.maxPage);
    expect(parseShopCatalogQuery({ q: 'ก'.repeat(200) }).words[0]).toHaveLength(SHOP_CATALOG_LIMITS.maxQueryLength);
  });

  it('page address: read (old /shop/products?category=&name= links too) and written back without empty parts', () => {
    const params = new URLSearchParams('category=cat-9&name=%E0%B8%9B%E0%B8%B9%E0%B8%99&q=%20ทราย%20');
    expect(readShopGridState(params)).toEqual({ q: 'ทราย', category: 'cat-9', view: 'all' });
    expect(readShopGridState(new URLSearchParams('view=favorites'))).toEqual({ q: '', category: '', view: 'favorites' });
    expect(shopGridSearch({ q: '', category: '', view: 'all' })).toBe('');
    expect(shopGridSearch({ q: 'ปูน ช้าง', category: 'c1', view: 'frequent' })).toBe('?q=%E0%B8%9B%E0%B8%B9%E0%B8%99+%E0%B8%8A%E0%B9%89%E0%B8%B2%E0%B8%87&category=c1&view=frequent');
    // round trip
    const s = { q: 'สี ขาว', category: 'none', view: 'favorites' as const };
    expect(readShopGridState(new URLSearchParams(shopGridSearch(s)))).toEqual(s);
    // the same text as the browser's URLSearchParams, also for characters that encodeURIComponent leaves alone
    const odd = { q: "ท่อ (PVC) 1/2\" ~ ไม่ใช่ 50%! O'ring & *", category: 'c=1', view: 'favorites' as const };
    expect(shopGridSearch(odd)).toBe(`?${new URLSearchParams({ q: odd.q, category: odd.category, view: odd.view })}`);
    expect(readShopGridState(new URLSearchParams(shopGridSearch(odd)))).toEqual(odd);
  });

  it('♥ / ↻ are toggles: pressing the active one returns to every product', () => {
    expect(toggleShopView('all', 'favorites')).toBe('favorites');
    expect(toggleShopView('favorites', 'favorites')).toBe('all');
    expect(toggleShopView('favorites', 'frequent')).toBe('frequent');
    expect(toggleShopView('frequent', 'frequent')).toBe('all');
  });

  it('API request of one grid page', () => {
    expect(shopCatalogRequest({ q: '', category: '', view: 'all' }, 1, 24)).toBe('/products?page=1&limit=24');
    expect(shopCatalogRequest({ q: 'ปูน', category: 'c1', view: 'favorites' }, 2, 24)).toBe('/products?page=2&limit=24&q=%E0%B8%9B%E0%B8%B9%E0%B8%99&categoryId=c1&view=favorites');
    expect(shopCatalogRequest({ q: '', category: 'c1', view: 'all' }, 1, 10, 'new')).toBe('/products?page=1&limit=10&categoryId=c1&sort=new');
  });
});
