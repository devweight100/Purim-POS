/** Online shop product card layout (docs/online-shop-card-layout.md). Runs under backend jest and frontend vitest. */
import { cardShowsQtyStepper, CARD_FONT_PX, DEFAULT_SHOP_CARD_LAYOUT, normalizeShopCardLayout, shopGridColumns } from '../src/shop-card-layout';

describe('shop card layout', () => {
  it('nothing stored = the card as it was before (2 per row, square photo, no SKU, 18 px name, 20 px price)', () => {
    for (const raw of [null, undefined, {}, [], 'x', 5]) expect(normalizeShopCardLayout(raw)).toEqual(DEFAULT_SHOP_CARD_LAYOUT);
    const d = DEFAULT_SHOP_CARD_LAYOUT;
    expect(d.columns).toBe(2);
    expect(d.imageSize).toBe('medium');
    expect(d.showSku).toBe(false);
    expect(CARD_FONT_PX.name[d.nameSize]).toBe(18);
    expect(CARD_FONT_PX.price[d.priceSize]).toBe(20);
  });

  it('keeps valid choices, replaces bad ones with the default, drops unknown fields', () => {
    const r = normalizeShopCardLayout({
      columns: '3', imageSize: 'large', imageFit: 'cover', nameSize: 'xl', nameLines: 1, showSku: true, skuSize: 'md',
      showPrice: false, priceSize: 'sm', showFavorite: false, showQtyStepper: false, extra: 'x',
    });
    expect(r).toEqual({
      ...DEFAULT_SHOP_CARD_LAYOUT, columns: 3, imageSize: 'large', imageFit: 'cover', nameSize: 'xl', nameLines: 1, showSku: true,
      skuSize: 'md', showPrice: false, priceSize: 'sm', showFavorite: false, showQtyStepper: false,
    });
    expect('extra' in r).toBe(false);
    const bad = normalizeShopCardLayout({ columns: 7, imageSize: 'huge', nameSize: 'XL', nameLines: 0, showSku: 'yes', showImage: 1 });
    expect(bad).toEqual(DEFAULT_SHOP_CARD_LAYOUT);
  });

  it('grid columns grow from the phone setting', () => {
    expect(shopGridColumns(1)).toEqual([1, 2, 3, 4]);
    expect(shopGridColumns(2)).toEqual([2, 3, 4, 5]);
    expect(shopGridColumns(3)).toEqual([3, 4, 5, 6]);
  });

  it('no quantity stepper at 3 cards per row (too narrow), else as chosen', () => {
    expect(cardShowsQtyStepper({ showQtyStepper: true, columns: 2 })).toBe(true);
    expect(cardShowsQtyStepper({ showQtyStepper: true, columns: 1 })).toBe(true);
    expect(cardShowsQtyStepper({ showQtyStepper: true, columns: 3 })).toBe(false);
    expect(cardShowsQtyStepper({ showQtyStepper: false, columns: 2 })).toBe(false);
  });
});
