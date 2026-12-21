import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CartItem, Product } from '@/lib/types';

// Store settings come from localStorage in the browser; the tests control them here.
const settings = vi.hoisted(() => ({ vatEnabled: false, vatRate: 7 as number | string }));
vi.mock('@/lib/store-settings-storage', () => ({
  loadStoreSettings: () => ({ ...settings }),
  getLowStockThreshold: () => 5,
}));

import { calculateSmartRollupAndPricing, getProductWholesaleSteps } from '@/lib/cart-pricing';
import { useCartStore, validateDiscount, validateLineDiscount, sanitizePersistedCart, storedLineDiscount } from '@/lib/store/cart-store';
import { useProductStore } from '@/lib/store/product-store';

const cart = () => useCartStore.getState();

function product(over: Partial<Product> & { id: string; price: number }): Product {
  const { price, ...rest } = over;
  return {
    name: over.id,
    sku: over.id.toUpperCase(),
    categoryId: 'c1',
    stock: 100,
    hasVat: true,
    image: null,
    units: [{ id: `u-${over.id}-base`, unitName: 'ชิ้น', factor: 1, price, barcode: '' }],
    ...rest,
  } as Product;
}

function line(over: Partial<CartItem>): CartItem {
  return {
    productId: 'p',
    name: 'p',
    sku: 'P',
    originalPrice: 10,
    customPrice: null,
    quantity: 1,
    unitId: 'u-p-base',
    unitName: 'ชิ้น',
    conversionFactor: 1,
    discountType: 'none',
    discountValue: 0,
    hasVat: true,
    ...over,
  };
}

beforeEach(() => {
  settings.vatEnabled = false;
  settings.vatRate = 7;
  useProductStore.setState({ products: [] });
  cart().clearCart();
  useCartStore.setState({ isVatEnabled: false, heldBills: [] });
});

describe('line and bill amounts', () => {
  it('adds the same product up and totals the lines', () => {
    const a = product({ id: 'a', price: 12.5 });
    const b = product({ id: 'b', price: 40 });
    cart().addItem(a);
    cart().addItem(a);
    cart().addItem(b);
    expect(cart().items).toHaveLength(2);
    expect(cart().getItemCount()).toBe(3);
    expect(cart().getSubtotal()).toBe(65);
    expect(cart().getTotal()).toBe(65);
  });

  it('percent and baht line discounts; a baht discount never exceeds the line', () => {
    const a = product({ id: 'a', price: 100 });
    const b = product({ id: 'b', price: 30 });
    cart().addItem(a);
    cart().updateQuantity('a', 2);
    cart().addItem(b);
    cart().setItemDiscount('a', 'percent', 10);
    cart().setItemDiscount('b', 'baht', 50); // per unit, clamped to the unit price 30
    const [la, lb] = cart().items;
    expect(cart().getItemDiscountAmount(la)).toBe(20);
    expect(cart().getItemLineTotal(la)).toBe(180);
    expect(cart().getItemDiscountAmount(lb)).toBe(30);
    expect(cart().getItemLineTotal(lb)).toBe(0);
    expect(cart().getSubtotal()).toBe(180);
  });

  it('a baht line discount is per unit: 5 off each of 3 = 15; capped at the unit price; claimed units free', () => {
    cart().addItem(product({ id: 'a', price: 120 }));
    cart().updateQuantity('a', 3);
    cart().setItemDiscount('a', 'baht', 5);
    const l = cart().items[0];
    expect(l.discountPerUnit).toBe(true);
    expect(cart().getItemDiscountAmount(l)).toBe(15);
    expect(cart().getItemLineTotal(l)).toBe(345);
    expect(cart().getTotal()).toBe(345);
    // more units: the discount follows the quantity
    cart().updateQuantity('a', 4);
    expect(cart().getItemLineTotal(cart().items[0])).toBe(460);
    // a per-unit discount above the unit price is clamped to the price
    cart().setItemDiscount('a', 'baht', 500);
    expect(cart().items[0].discountValue).toBe(120);
    expect(cart().getTotal()).toBe(0);
    cart().setItemDiscount('a', 'baht', 5);
    cart().setItemClaim('a', 1);
    expect(cart().getItemLineTotal(cart().items[0])).toBe(345); // 3 charged x (120 - 5)
  });

  it('validateLineDiscount: per-unit baht not above the unit price, percent 0-100', () => {
    const ln = { customPrice: null, originalPrice: 120, quantity: 3, claimQuantity: 0 };
    expect(validateLineDiscount(ln, 'baht', 120)).toBeNull();
    expect(validateLineDiscount(ln, 'baht', 120.01)).toMatch('ส่วนลดต่อหน่วยต้องไม่เกินราคาต่อหน่วย');
    expect(validateLineDiscount(ln, 'baht', 150, 200)).toBeNull(); // the price typed in the same dialog
    expect(validateLineDiscount(ln, 'percent', 101)).toMatch('0 - 100%');
    expect(validateLineDiscount(ln, 'baht', -1)).toMatch('ตั้งแต่ 0');
    expect(validateLineDiscount(ln, 'baht_line', 360)).toBeNull();
    expect(validateLineDiscount(ln, 'baht_line', 361)).toMatch('ไม่เกินยอดรายการ');
  });

  it('stored discounts are clamped (no negatives, percent at most 100)', () => {
    cart().addItem(product({ id: 'a', price: 100 }));
    cart().setItemDiscount('a', 'percent', 150);
    expect(cart().items[0].discountValue).toBe(100);
    cart().setItemDiscount('a', 'baht', -5);
    expect(cart().items[0].discountValue).toBe(0);
    cart().setBillDiscount('percent', 120);
    expect(cart().billDiscountValue).toBe(100);
  });

  it('custom price replaces the unit price', () => {
    cart().addItem(product({ id: 'a', price: 100 }));
    cart().setCustomPrice('a', 80);
    expect(cart().getEffectivePrice(cart().items[0])).toBe(80);
    expect(cart().getSubtotal()).toBe(80);
  });

  it('claimed (replacement) quantity is not charged', () => {
    cart().addItem(product({ id: 'a', price: 50 }));
    cart().updateQuantity('a', 3);
    cart().setItemClaim('a', 1, 'แตก');
    expect(cart().getSubtotal()).toBe(100);
    cart().setItemClaim('a', 99);
    expect(cart().items[0].claimQuantity).toBe(3);
    expect(cart().getSubtotal()).toBe(0);
  });

  it('bill discount: baht capped at the subtotal, percent of the subtotal', () => {
    cart().addItem(product({ id: 'a', price: 200 }));
    cart().setBillDiscount('baht', 500);
    expect(cart().getBillDiscountAmount()).toBe(200);
    expect(cart().getTotal()).toBe(0);
    cart().setBillDiscount('percent', 15);
    expect(cart().getBillDiscountAmount()).toBe(30);
    expect(cart().getTotal()).toBe(170);
  });

  it('points discount is limited to what is left after the bill discount', () => {
    cart().addItem(product({ id: 'a', price: 100 }));
    cart().setBillDiscount('baht', 70);
    cart().setPointsDiscount(50, 500);
    expect(cart().getPointsDiscountAmount()).toBe(30);
    expect(cart().getTotal()).toBe(0);
    cart().clearPointsDiscount();
    expect(cart().getPointsDiscountAmount()).toBe(0);
    expect(cart().pointsUsed).toBe(0);
  });

  it('removing the customer drops the points discount', () => {
    cart().addItem(product({ id: 'a', price: 100 }));
    cart().setCustomer('c1', 'ลูกค้า');
    cart().setPointsDiscount(10, 100);
    cart().setCustomer(null, null);
    expect(cart().pointsDiscountValue).toBe(0);
  });
});

describe('VAT (prices include VAT)', () => {
  it('no VAT when the store setting is off', () => {
    cart().addItem(product({ id: 'a', price: 107 }));
    expect(cart().getVatAmount()).toBe(0);
  });

  it('vat = amount x 7 / 107, only on VAT lines, after bill discounts; total unchanged', () => {
    settings.vatEnabled = true;
    useCartStore.setState({ isVatEnabled: true });
    cart().addItem(product({ id: 'a', price: 107 }));
    cart().addItem(product({ id: 'n', price: 50, hasVat: false }));
    expect(cart().getVatAmount()).toBeCloseTo(7, 10);
    expect(cart().getTotal()).toBe(157);

    // 10% off the bill reduces the VAT base the same way
    cart().setBillDiscount('percent', 10);
    expect(cart().getVatAmount()).toBeCloseTo(6.3, 10);
  });

  it('uses the store VAT rate, falling back to 7 on a bad value', () => {
    settings.vatEnabled = true;
    useCartStore.setState({ isVatEnabled: true });
    cart().addItem(product({ id: 'a', price: 110 }));
    settings.vatRate = 10;
    expect(cart().getVatAmount()).toBeCloseTo(10, 10);
    settings.vatRate = 'x';
    // rounded to the satang, as the server stores it (orders.vat_amount)
    expect(cart().getVatAmount()).toBe(Math.round(((110 * 7) / 107) * 100) / 100);
  });

  it('rounds to the satang when printed: 3 x 33.33 with VAT', () => {
    settings.vatEnabled = true;
    useCartStore.setState({ isVatEnabled: true });
    cart().addItem(product({ id: 'a', price: 33.33 }));
    cart().updateQuantity('a', 3);
    expect(cart().getSubtotal()).toBeCloseTo(99.99, 10);
    expect(Math.round(cart().getVatAmount() * 100) / 100).toBe(6.54);
  });
});

describe('smart roll-up and wholesale tiers', () => {
  const water = product({
    id: 'w',
    price: 7,
    units: [
      { id: 'u-w-base', unitName: 'ขวด', factor: 1, price: 7, barcode: '' },
      { id: 'u-w-pack', unitName: 'แพ็ค', factor: 6, price: 39, barcode: '' },
    ],
  });

  it('rolls loose units up into the pack unit with its own price', () => {
    useProductStore.setState({ products: [water] });
    for (let i = 0; i < 8; i++) cart().addItem(water);
    const lines = cart().items.map((i) => [i.unitName, i.quantity, i.originalPrice]);
    expect(lines).toEqual([
      ['แพ็ค', 1, 39],
      ['ขวด', 2, 7],
    ]);
    expect(cart().getSubtotal()).toBe(53);
  });

  it('a pack without a price is sold at base price x units', () => {
    const items = calculateSmartRollupAndPricing([line({ productId: 'q', quantity: 12, originalPrice: 5 })]);
    expect(items).toHaveLength(1);
    useProductStore.setState({
      products: [product({ id: 'q', price: 5, units: [{ id: 'b', unitName: 'ชิ้น', factor: 1, price: 5, barcode: '' }, { id: 'l', unitName: 'ลัง', factor: 12, price: 0, barcode: '' }] })],
    });
    const rolled = calculateSmartRollupAndPricing([line({ productId: 'q', quantity: 12, originalPrice: 5 })]);
    expect(rolled.map((i) => [i.unitName, i.quantity, i.originalPrice])).toEqual([['ลัง', 1, 60]]);
  });

  it('lines with a custom price or discount are not rolled up', () => {
    useProductStore.setState({ products: [water] });
    const items = calculateSmartRollupAndPricing([line({ productId: 'w', quantity: 6, originalPrice: 7, customPrice: 6 })]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ unitName: 'ชิ้น', quantity: 6, customPrice: 6 });
  });

  it('wholesale tiers: highest reached tier applies, only when cheaper', () => {
    useProductStore.setState({
      products: [
        product({
          id: 'r',
          price: 10,
          wholesalePrices: [
            { minQuantity: 10, unitPrice: 9 },
            { minQuantity: 50, unitPrice: 8 },
            { minQuantity: 5, unitPrice: 11 },
          ] as unknown as Product['wholesalePrices'],
        }),
      ],
    });
    expect(getProductWholesaleSteps('r').map((s) => s.minQuantity)).toEqual([50, 10, 5]);

    const at = (qty: number) => calculateSmartRollupAndPricing([line({ productId: 'r', quantity: qty, originalPrice: 10 })])[0];
    expect(at(4)).toMatchObject({ originalPrice: 10, isWholesaleApplied: false });
    expect(at(7)).toMatchObject({ originalPrice: 10, isWholesaleApplied: false }); // 11 is dearer
    expect(at(10)).toMatchObject({ originalPrice: 9, isWholesaleApplied: true });
    expect(at(60)).toMatchObject({ originalPrice: 8, isWholesaleApplied: true });
    expect(at(60).pricingNote).toContain('ราคาส่ง');
  });

  it('empty input', () => {
    expect(calculateSmartRollupAndPricing([])).toEqual([]);
  });

  it('every line keeps its place: a ค่าส่ง line with its own price made last stays last (owner 2026-12-11)', () => {
    useProductStore.setState({ products: [water] });
    const before = [
      line({ productId: 'a', name: 'A', unitId: 'u-a-base', quantity: 1 }),
      line({ productId: 'b', name: 'B', unitId: 'u-b-base', quantity: 2, discountType: 'baht', discountValue: 1 }),
      line({ productId: 'w', name: 'w', unitId: 'u-w-base', unitName: 'ขวด', quantity: 8, originalPrice: 7 }),
      line({ productId: 'fee', name: 'ค่าส่ง', unitId: 'u-fee-base', quantity: 1, originalPrice: 0, customPrice: 50 }),
    ];
    const names = (items: CartItem[]) => items.map((i) => `${i.name} ${i.unitName} ${i.quantity}`);
    expect(names(calculateSmartRollupAndPricing(before))).toEqual(['A ชิ้น 1', 'B ชิ้น 2', 'w แพ็ค 1', 'w ขวด 2', 'ค่าส่ง ชิ้น 1']);
    // agreed-price lines (online order) too, and a product added after the fee goes after it
    const agreed = [line({ productId: 'fee', name: 'ค่าส่ง', unitId: 'u-fee-base', originalPrice: 40, fixedPrice: true }), line({ productId: 'a', name: 'A', unitId: 'u-a-base' })];
    expect(names(calculateSmartRollupAndPricing([line({ productId: 'a', name: 'A', unitId: 'u-a-base' }), ...agreed.slice(0, 1)]))).toEqual(['A ชิ้น 1', 'ค่าส่ง ชิ้น 1']);
  });

  it('adding products to the cart keeps a ค่าส่ง line where it was', () => {
    const a = product({ id: 'pa', name: 'สินค้า A', price: 10 });
    const b = product({ id: 'pb', name: 'สินค้า B', price: 20 });
    const fee = product({ id: 'pfee', name: 'ค่าส่ง', price: 0, isService: true } as Partial<Product> & { id: string; price: number });
    useProductStore.setState({ products: [a, b, fee] });
    cart().clearCart();
    cart().addItem(a);
    cart().addItem(fee, undefined, 50);
    cart().addItem(a);
    cart().updateQuantity('pa', 3, 'u-pa-base');
    expect(cart().items.map((i) => i.name)).toEqual(['สินค้า A', 'ค่าส่ง']);
  });
});

describe('held bills', () => {
  it('hold and recall keep items and discounts', () => {
    cart().addItem(product({ id: 'a', price: 20 }));
    cart().setBillDiscount('baht', 5);
    cart().holdBill('โต๊ะ 1');
    expect(cart().items).toHaveLength(0);
    expect(cart().heldBills).toHaveLength(1);
    cart().recallBill(cart().heldBills[0].id);
    expect(cart().getTotal()).toBe(15);
    expect(cart().heldBills).toHaveLength(0);
  });
});

describe('validateDiscount / sanitizePersistedCart', () => {
  it('validateDiscount', () => {
    expect(validateDiscount('none', 999, 0)).toBeNull();
    expect(validateDiscount('percent', 100, 0)).toBeNull();
    expect(validateDiscount('percent', 101, 0)).toMatch(/0 - 100/);
    expect(validateDiscount('baht', 50.01, 50)).toMatch(/ไม่เกินยอด/);
    expect(validateDiscount('baht', -1, 50)).toMatch(/ตั้งแต่ 0/);
  });

  it('drops malformed cart data instead of crashing', () => {
    const out = sanitizePersistedCart({
      items: [line({}), { productId: 1 }, line({ quantity: 0 }), null],
      billDiscountType: 'weird',
      billDiscountValue: 'x',
      heldBills: [{ id: 'h', items: [] }, { id: 'h2', items: [line({})] }],
    });
    expect(out.items).toHaveLength(1);
    expect(out.billDiscountType).toBe('none');
    expect(out.billDiscountValue).toBe(0);
    expect(out.heldBills?.map((b) => b.id)).toEqual(['h2']);
    expect(sanitizePersistedCart(null)).toEqual({});
  });

  it('held bills / persisted cart stored with the OLD whole-line meaning keep their totals (docs/pos-line-discount-per-unit.md)', () => {
    const old = { items: [line({ originalPrice: 120, quantity: 3, discountType: 'baht', discountValue: 30 })], heldBills: [
      { id: 'h1', label: 'บิลพัก #1', items: [
        line({ productId: 'a', originalPrice: 120, quantity: 3, discountType: 'baht', discountValue: 10 }), // 10 / 3: no whole satang
        line({ productId: 'b', originalPrice: 50, quantity: 3, claimQuantity: 1, discountType: 'baht', discountValue: 8 }),
        line({ productId: 'c', originalPrice: 40, quantity: 2, discountType: 'percent', discountValue: 10 }),
        // already per unit (written by this version): untouched
        line({ productId: 'd', originalPrice: 40, quantity: 2, discountType: 'baht', discountValue: 5, discountPerUnit: true }),
      ] },
    ] };
    const out = sanitizePersistedCart(JSON.parse(JSON.stringify(old)));
    expect(out.items?.[0]).toMatchObject({ discountType: 'baht', discountValue: 10, discountPerUnit: true });
    const held = out.heldBills![0].items;
    expect(held.map((i) => [i.discountType, i.discountValue, i.discountPerUnit])).toEqual([
      ['baht_line', 10, true], ['baht', 4, true], ['percent', 10, true], ['baht', 5, true],
    ]);
    useCartStore.setState({ items: held });
    // old totals: 360 - 10, 100 - 8, 80 - 8, and the per-unit line 80 - 10
    expect(held.map((i) => cart().getItemLineTotal(i))).toEqual([350, 92, 72, 70]);
    // loading again changes nothing
    expect(sanitizePersistedCart(JSON.parse(JSON.stringify(out))).heldBills![0].items).toEqual(held);
  });

  it('repeat / edit from history: recorded per-unit lines kept, older whole-line records converted', () => {
    expect(storedLineDiscount({ quantity: 3, discountType: 'baht', discountValue: 5, discountPerUnit: true })).toEqual({ discountType: 'baht', discountValue: 5 });
    expect(storedLineDiscount({ quantity: 3, discountType: 'baht', discountValue: 15 })).toEqual({ discountType: 'baht', discountValue: 5 });
    expect(storedLineDiscount({ quantity: 3, discountValue: 10 })).toEqual({ discountType: 'baht_line', discountValue: 10 });
    expect(storedLineDiscount({ quantity: 3, discountType: 'percent', discountValue: 10 })).toEqual({ discountType: 'percent', discountValue: 10 });
  });
});

describe('colour / pattern picks (docs/product-variant-options.md)', () => {
  const toy = product({ id: 't', price: 20, variantOptions: ['แดง', 'น้ำเงิน', 'เขียว'] });

  it('picks are kept on the line, cleaned, and follow more scans', () => {
    useProductStore.setState({ products: [toy] });
    cart().addItem(toy);
    cart().addItem(toy);
    cart().addItem(toy);
    const unitId = cart().items[0].unitId;
    cart().setItemVariantPicks('t', unitId, [{ name: 'น้ำเงิน', qty: 1 }, { name: 'แดง', qty: 5 }, { name: 'ม่วง', qty: 1 }]);
    // never more than the line; the product's order
    expect(cart().items[0].variantPicks).toEqual([{ name: 'แดง', qty: 3 }]);
    cart().setItemVariantPicks('t', unitId, [{ name: 'แดง', qty: 1 }, { name: 'เขียว', qty: 1 }]);
    cart().addItem(toy); // a 4th piece: mixed
    expect(cart().items).toHaveLength(1);
    expect(cart().items[0]).toMatchObject({ quantity: 4, variantPicks: [{ name: 'แดง', qty: 1 }, { name: 'เขียว', qty: 1 }] });
  });

  it('a lower quantity cuts the last picks; none left = mixed', () => {
    useProductStore.setState({ products: [toy] });
    cart().addItem(toy);
    const unitId = cart().items[0].unitId;
    cart().updateQuantity('t', 5, unitId);
    cart().setItemVariantPicks('t', unitId, [{ name: 'แดง', qty: 2 }, { name: 'น้ำเงิน', qty: 2 }]);
    cart().updateQuantity('t', 3, unitId);
    expect(cart().items[0].variantPicks).toEqual([{ name: 'แดง', qty: 2 }, { name: 'น้ำเงิน', qty: 1 }]);
    cart().setItemVariantPicks('t', unitId, []);
    expect(cart().items[0].variantPicks).toBeUndefined();
  });

  it('a product with a pack unit: picked pieces are not rolled into packs (the picks would be lost)', () => {
    const boxed = product({
      id: 'k',
      price: 10,
      variantOptions: ['แดง', 'ฟ้า'],
      units: [
        { id: 'u-k-base', unitName: 'ชิ้น', factor: 1, price: 10, barcode: '' },
        { id: 'u-k-box', unitName: 'กล่อง', factor: 6, price: 55, barcode: '' },
      ],
    });
    useProductStore.setState({ products: [boxed] });
    const items = calculateSmartRollupAndPricing([line({ productId: 'k', unitId: 'u-k-base', quantity: 7, variantPicks: [{ name: 'แดง', qty: 3 }] })]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ unitName: 'ชิ้น', quantity: 7, variantPicks: [{ name: 'แดง', qty: 3 }] });
    // without picks the same quantity rolls up as before
    const plain = calculateSmartRollupAndPricing([line({ productId: 'k', unitId: 'u-k-base', quantity: 7 })]);
    expect(plain.map((i) => [i.unitName, i.quantity])).toEqual([['กล่อง', 1], ['ชิ้น', 1]]);
  });
});
