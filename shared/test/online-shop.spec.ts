/** Online shop rules. Runs under backend jest and frontend vitest. */
import {
  checkOrderLineDiscount,
  cleanLineNote,
  mergeLineNotes,
  deliveryFeeFor,
  onlineLineDiscount,
  onlineLineTotal,
  orderLineDiscountText,
  parseOrderLineDiscountText,
  levelNames,
  nextStatuses,
  normalizeLevel,
  normalizeThaiPhone,
  onlineOrderTotals,
  parseDeliveryFee,
  shopUnits,
} from '../src/online-shop';

const product = { basePrice: 100, priceLevel1: 100, priceLevel2: 90, priceLevel3: 85, priceLevel4: null, priceLevel5: 0, unit: 'ชิ้น' };
const packs = [
  { id: 'pk', name: 'แพค', qtyPerPrev: 6, priceLevel1: 570, priceLevel2: null, priceLevel3: 480 },
  { id: 'cs', name: 'ลัง', qtyPerPrev: 4, priceLevel1: null, priceLevel2: 2000, priceLevel3: null },
];

describe('shopUnits', () => {
  it('retail (level 1): base, pack price, case = retail x factor when unset', () => {
    expect(shopUnits(product, packs, 1)).toEqual([
      { id: null, name: 'ชิ้น', factor: 1, price: 100, atLevel: true },
      { id: 'pk', name: 'แพค', factor: 6, price: 570, atLevel: true },
      { id: 'cs', name: 'ลัง', factor: 24, price: 2400, atLevel: true },
    ]);
  });
  it('level 2: pack falls back to base level x factor, capped by the pack retail price', () => {
    // pack: 90 x 6 = 540 (< 570); case: own level-2 price 2000
    expect(shopUnits(product, packs, 2).map((u) => u.price)).toEqual([90, 540, 2000]);
  });
  it('level 3: own pack price; case from base level 3 x 24', () => {
    expect(shopUnits(product, packs, 3).map((u) => u.price)).toEqual([85, 480, 2040]);
  });
  it('a level without prices = retail; a typed level price is used as typed (shared rule, docs/pos-price-level.md)', () => {
    expect(shopUnits(product, packs, 4).map((u) => u.price)).toEqual([100, 570, 2400]);
    expect(shopUnits({ basePrice: 50, priceLevel1: 50, priceLevel2: 60 }, [], 2)).toEqual([{ id: null, name: 'ชิ้น', factor: 1, price: 60, atLevel: true }]);
    // no ราคา 1: a guest gets the first non-zero of ราคา 2 -> 5 (never 0)
    expect(shopUnits({ basePrice: 0, priceLevel1: 0, priceLevel3: 80 }, [], 1)).toEqual([{ id: null, name: 'ชิ้น', factor: 1, price: 80, atLevel: true }]);
  });
  it('atLevel tells a member price from the retail fallback (prices unchanged)', () => {
    expect(shopUnits(product, packs, 2).map((u) => u.atLevel)).toEqual([true, true, true]);
    expect(shopUnits(product, packs, 3).map((u) => u.atLevel)).toEqual([true, true, true]);
    expect(shopUnits(product, packs, 4).map((u) => u.atLevel)).toEqual([false, false, false]);
    // only the pack has a level-2 price: base unit retail, pack at level 2
    const packOnly = shopUnits({ basePrice: 10, priceLevel1: 10 }, [{ id: 'p', name: 'แพค', qtyPerPrev: 12, priceLevel1: 115, priceLevel2: 100 }], 2);
    expect(packOnly.map((u) => [u.price, u.atLevel])).toEqual([[10, false], [100, true]]);
    // a level price equal to retail counts as the level price
    expect(shopUnits({ basePrice: 10, priceLevel1: 10, priceLevel2: 10 }, [], 2)[0].atLevel).toBe(true);
  });
  it('basePrice when level 1 is empty; no price -> no unit; broken chain stops', () => {
    expect(shopUnits({ basePrice: '12.50', priceLevel1: null }, [], 1)[0].price).toBe(12.5);
    expect(shopUnits({ basePrice: 0 }, [], 1)).toEqual([]);
    expect(shopUnits(product, [{ id: 'x', name: 'x', qtyPerPrev: 0 }, packs[0]], 1)).toHaveLength(1);
  });
});

describe('delivery fee', () => {
  it('pickup 0, delivery = member fee or pending', () => {
    expect(deliveryFeeFor('PICKUP', 80)).toBe(0);
    expect(deliveryFeeFor('DELIVERY', 80)).toBe(80);
    expect(deliveryFeeFor('DELIVERY', '120')).toBe(120);
    expect(deliveryFeeFor('DELIVERY', undefined)).toBeNull();
    expect(deliveryFeeFor('DELIVERY', 'abc')).toBeNull();
  });
  it('validates', () => {
    expect(parseDeliveryFee('')).toEqual({ ok: true, value: null });
    expect(parseDeliveryFee(50)).toEqual({ ok: true, value: 50 });
    expect(parseDeliveryFee(-1).ok).toBe(false);
    expect(parseDeliveryFee(10001).ok).toBe(false);
    expect(parseDeliveryFee(1.005).ok).toBe(false);
    expect(parseDeliveryFee(true).ok).toBe(false);
  });
  it('totals', () => {
    expect(onlineOrderTotals([{ quantity: 3, unitPrice: 33.33 }, { quantity: 1, unitPrice: 0.01 }], 70)).toEqual({ subtotal: 100, deliveryFee: 70, feePending: false, total: 170 });
    expect(onlineOrderTotals([{ quantity: 2, unitPrice: 10 }], null)).toEqual({ subtotal: 20, deliveryFee: null, feePending: true, total: 20 });
  });
});

describe('misc', () => {
  it('levels and names', () => {
    expect(normalizeLevel('3')).toBe(3);
    expect(normalizeLevel(9)).toBe(1);
    expect(normalizeLevel(undefined)).toBe(1);
    expect(levelNames({ 2: ' ส่งช่าง ', 3: '' })[2]).toBe('ส่งช่าง');
    expect(levelNames(null)[3]).toBe('ราคาส่งพิเศษ');
  });
  it('status flow', () => {
    expect(nextStatuses('ACCEPTED', 'PICKUP')).toEqual(['PREPARING', 'DONE', 'CANCELLED']);
    expect(nextStatuses('PREPARING', 'DELIVERY')).toContain('DELIVERING');
    expect(nextStatuses('DONE', 'DELIVERY')).toEqual([]);
    expect(nextStatuses('NEW', 'DELIVERY')).toEqual([]);
    // READY ("จัดของเสร็จ") is set by its own action, never by a status button; from READY: deliver / done
    expect(nextStatuses('ACCEPTED', 'DELIVERY')).not.toContain('READY');
    expect(nextStatuses('READY', 'DELIVERY')).toEqual(['DELIVERING', 'DONE', 'CANCELLED']);
    expect(nextStatuses('READY', 'PICKUP')).toEqual(['DONE', 'CANCELLED']);
  });
  it('phones', () => {
    expect(normalizeThaiPhone('081-234-5678')).toBe('0812345678');
    expect(normalizeThaiPhone('+66 81 234 5678')).toBe('0812345678');
    expect(normalizeThaiPhone('02 123 4567')).toBe('021234567');
    expect(normalizeThaiPhone('12345')).toBeNull();
  });
});

describe('line discount of quotations / back-office orders (POS rule)', () => {
  it('no discount keeps the old total', () => {
    expect(onlineLineTotal({ quantity: 3, unitPrice: 33.33 })).toBe(99.99);
    expect(onlineLineTotal({ quantity: 3, unitPrice: 33.33, discountType: null, discountValue: null })).toBe(99.99);
    expect(onlineLineDiscount({ quantity: 3, unitPrice: 10 })).toBe(0);
  });
  it('baht = off each unit, percent = of the line', () => {
    expect(onlineLineTotal({ quantity: 3, unitPrice: 100, discountType: 'baht', discountValue: 5 })).toBe(285);
    expect(onlineLineDiscount({ quantity: 3, unitPrice: 100, discountType: 'baht', discountValue: 5 })).toBe(15);
    expect(onlineLineTotal({ quantity: 2, unitPrice: 99.5, discountType: 'percent', discountValue: 10 })).toBe(179.1);
    expect(onlineLineTotal({ quantity: '2' as unknown as number, unitPrice: '50' as unknown as number, discountType: 'baht', discountValue: '50' })).toBe(0);
    expect(onlineOrderTotals([{ quantity: 2, unitPrice: 100, discountType: 'percent', discountValue: 50 }, { quantity: 1, unitPrice: 10 }], 20).total).toBe(130);
  });
  it('check', () => {
    expect(checkOrderLineDiscount(null, null, 10)).toEqual({ ok: true, type: null, value: null });
    expect(checkOrderLineDiscount('baht', 0, 10)).toEqual({ ok: true, type: null, value: null });
    expect(checkOrderLineDiscount('baht', '2.5', 10)).toEqual({ ok: true, type: 'baht', value: 2.5 });
    expect(checkOrderLineDiscount('baht', 11, 10).ok).toBe(false);
    expect(checkOrderLineDiscount('percent', 101, 10).ok).toBe(false);
    expect(checkOrderLineDiscount('percent', 1.234, 10).ok).toBe(false);
    expect(checkOrderLineDiscount('baht', -1, 10).ok).toBe(false);
    expect(checkOrderLineDiscount('free', 1, 10).ok).toBe(false);
  });
  it('text', () => {
    expect(parseOrderLineDiscountText('5')).toEqual({ type: 'baht', value: 5 });
    expect(parseOrderLineDiscountText(' 7.5 % ')).toEqual({ type: 'percent', value: 7.5 });
    expect(parseOrderLineDiscountText('')).toEqual({ type: null, value: null });
    expect(parseOrderLineDiscountText('0%')).toEqual({ type: null, value: null });
    expect(parseOrderLineDiscountText('abc')).toBeNull();
    expect(parseOrderLineDiscountText('1.234')).toBeNull();
    expect(orderLineDiscountText('percent', '7.50')).toBe('7.5%');
    expect(orderLineDiscountText('baht', 5)).toBe('5');
    expect(orderLineDiscountText(null, null)).toBe('');
  });
});

describe('customer note on a cart line (docs/online-shop-line-note.md)', () => {
  it('one line, spaces collapsed, at most 120 characters', () => {
    expect(cleanLineNote('  ขอสี\nเข้ม   นะคะ ')).toBe('ขอสี เข้ม นะคะ');
    expect(cleanLineNote(42)).toBe('');
    expect(cleanLineNote(undefined)).toBe('');
    expect(cleanLineNote('ก'.repeat(200))).toHaveLength(120);
    expect(cleanLineNote('a\u0000b\tc')).toBe('a b c');
  });
  it('merged lines keep each different note once', () => {
    expect(mergeLineNotes(['ตัด 2 ม.', '', ' ตัด  2 ม. ', 'สีเข้ม'])).toBe('ตัด 2 ม. / สีเข้ม');
    expect(mergeLineNotes(['', ' '])).toBe('');
  });
});
