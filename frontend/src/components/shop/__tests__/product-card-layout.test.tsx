import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_SHOP_CARD_LAYOUT, shopGridColumns, type CardColumns, type ShopCardLayout } from '@shared/shop-card-layout';
import { ProductCard, QtyStepper, SHOP_GRID_CLASS, qtyDigits } from '../ProductCard';
import type { ShopProduct } from '@/lib/shop/shop-api';

/** Online shop product card follows the owner's card layout (docs/online-shop-card-layout.md). */
const P: ShopProduct = {
  id: 'p1',
  name: 'สว่านไฟฟ้า',
  sku: 'DR-650',
  categoryId: 'c1',
  imageUrl: '/api/public/shop/images/x',
  inStock: true,
  boughtCount: 4,
  units: [
    { id: null, name: 'ชิ้น', price: 1290, inStock: true },
    { id: 'u2', name: 'ลัง', price: 12000, inStock: true },
  ],
};
const html = (layout: Partial<ShopCardLayout>, p: ShopProduct = P) =>
  renderToStaticMarkup(<ProductCard product={p} layout={{ ...DEFAULT_SHOP_CARD_LAYOUT, ...layout }} preview />);

describe('shop product card layout', () => {
  it('default layout: square photo, ♥, "N หน่วย" badge, round cart button, price / unit, no SKU; units and quantity live in the order sheet', () => {
    const h = html({});
    expect(h).toContain('aspect-ratio:1 / 1');
    expect(h).toContain('data-testid="shop-fav"');
    expect(h).toContain('data-testid="shop-stock-badge"');
    expect(h).toContain('2 หน่วย');
    expect(h).toContain('aria-label="ใส่ตะกร้า สว่านไฟฟ้า"');
    expect(h).toContain('aria-label="ดู สว่านไฟฟ้า"');
    expect(h).toContain('/ ชิ้น');
    expect(h).toContain('สั่งแล้ว 4 ครั้ง');
    expect(h).toContain('font-size:18px');
    expect(h).toContain('font-size:20px');
    expect(h).not.toContain('DR-650');
    // whole baht shown without ".00"
    expect(h).toContain('฿1,290');
    expect(h).not.toContain('เลือกหน่วย');
    expect(h).not.toContain('ลดจำนวน');
  });

  it('hides what the owner turned off; the cart button always stays', () => {
    const h = html({ showImage: false, showFavorite: false, showStockBadge: false, showPrice: false, showBoughtCount: false });
    expect(h).not.toContain('shop-photo-frame');
    expect(h).not.toContain('shop-fav');
    expect(h).not.toContain('shop-stock-badge');
    expect(h).not.toContain('shop-price');
    expect(h).not.toContain('สั่งแล้ว');
    expect(h).toContain('data-testid="shop-card-cart"');
  });

  it('out of stock: "หมด" badge', () => {
    const h = html({}, { ...P, inStock: false, units: P.units.map((u) => ({ ...u, inStock: false })) });
    expect(h).toContain('หมด');
  });

  it('SKU, sizes, photo shape and fit, name lines', () => {
    const h = html({ showSku: true, skuSize: 'lg', nameSize: 'xl', priceSize: 'xl', imageSize: 'large', imageFit: 'cover', nameLines: 1, showUnitName: false });
    expect(h).toContain('data-testid="shop-sku"');
    expect(h).toContain('DR-650');
    expect(h).toContain('font-size:16px');
    expect(h).toContain('font-size:22px');
    expect(h).toContain('font-size:26px');
    expect(h).toContain('aspect-ratio:3 / 4');
    expect(h).toContain('object-cover');
    expect(h).toContain('line-clamp-1');
    expect(h).not.toContain('/ ชิ้น');
    // a product without a SKU sent (server leaves it out when hidden): no empty SKU line
    expect(html({ showSku: true }, { ...P, sku: undefined })).not.toContain('shop-sku');
  });

  it('grid classes match the shared column rule', () => {
    for (const c of [1, 2, 3] as CardColumns[]) {
      const [phone, sm, lg, xl] = shopGridColumns(c);
      expect(SHOP_GRID_CLASS[c]).toBe(`grid-cols-${phone} sm:grid-cols-${sm} lg:grid-cols-${lg} xl:grid-cols-${xl}`);
    }
  });
});

describe('shop quantity box (QtyStepper)', () => {
  it('keeps only digits, at most 4 (max 9999 per line)', () => {
    expect(qtyDigits('84')).toBe('84');
    expect(qtyDigits('8a4')).toBe('84');
    expect(qtyDigits('')).toBe('');
    expect(qtyDigits('12345')).toBe('1234');
    expect(qtyDigits('1.5')).toBe('15');
  });
  it('is a text box with the number keypad (a number box loses the cursor when its value is rewritten)', () => {
    const h = renderToStaticMarkup(<QtyStepper value={3} onChange={() => {}} label="ปูน" />);
    expect(h).toContain('type="text"');
    expect(h).toContain('inputMode="numeric"');
    expect(h).toContain('value="3"');
    expect(h).not.toContain('type="number"');
  });
});
