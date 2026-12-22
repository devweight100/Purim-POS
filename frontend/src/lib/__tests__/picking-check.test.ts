import { beforeEach, describe, expect, it, vi } from 'vitest';

// เช็คของตามใบจัดของ + POS ค่าส่ง (owner 2026-12-11, docs/quotations-and-picking-check.md)
vi.mock('@/lib/store-settings-storage', () => ({
  loadStoreSettings: () => ({ vatEnabled: false, vatRate: 7, posAskCustomerAtStart: false, walkInLevelNeedsDiscount: false }),
  getLowStockThreshold: () => 5,
}));
vi.mock('@/lib/customer-service', () => ({ getCustomerById: () => null }));
vi.mock('@/lib/ask-dialog', () => ({ askConfirm: vi.fn(async () => false), askReason: vi.fn(async () => null) }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

import { useCartStore } from '@/lib/store/cart-store';
import { toStoreProduct, useProductStore } from '@/lib/store/product-store';
import { allDone, applyScan, carryCounts, countInUnit, findScannedProduct, isDone, isOver, lineKey, overBy, productPhotos, setLineCount, tickLine, type CheckLine } from '@/lib/pos/picking-check';
import { allChecked, cartCheckLines, openCartPickingCheck, usePickingCheck } from '@/lib/pos/picking-check-store';
import { orderUnitId } from '@/lib/pos/picking-check-order';

const dish = toStoreProduct({
  id: 'dish', sku: 'D1', name: 'น้ำยาล้างจาน', unit: 'ขวด', basePrice: '20', priceLevel1: '20', priceLevel2: '18',
  barcodes: [{ barcode: '8850001' }],
  packagingUnits: [{ id: 'pk', name: 'แพ็ค', qtyPerPrev: 6, priceLevel1: '110', barcode: '8850006' }],
  images: [{ id: 'img1', url: '/api/product-images/img1', thumbUrl: '/api/product-images/img1?size=thumb', isCover: true }],
} as never);
const glue = toStoreProduct({ id: 'glue', sku: 'G1', name: 'กาว', unit: 'หลอด', basePrice: '50', priceLevel1: '50', priceLevel2: '45', barcodes: [{ barcode: '8850002' }] } as never);
const tape = toStoreProduct({ id: 'tape', sku: 'T1', name: 'เทป', unit: 'ม้วน', basePrice: '30', priceLevel1: '30', barcodes: [{ barcode: '8850003' }] } as never);
const fee = { id: 'fee', sku: 'SYS-DELIVERY-FEE', name: 'ค่าส่ง', unit: 'ครั้ง' };

const cart = () => useCartStore.getState();
const check = () => usePickingCheck.getState();
const line = (over: Partial<CheckLine>): CheckLine => ({
  key: lineKey(over.productId ?? 'dish', over.unitId ?? null), productId: 'dish', unitId: null, name: 'x', sku: 'x', unitName: 'ขวด',
  factor: 1, quantity: 1, counted: 0, ticked: false, ...over,
});

beforeEach(() => {
  useProductStore.setState({ products: [dish, glue, tape] });
  cart().clearCart();
  useCartStore.setState({ heldBills: [] });
  check().close();
  Object.values(toasts).forEach((f) => f.mockClear());
});

describe('picking check rules', () => {
  it('finds a product by SKU, extra barcode, pack barcode and Thai-keyboard text', () => {
    expect(findScannedProduct([dish, glue], 'D1')?.product.id).toBe('dish');
    expect(findScannedProduct([dish, glue], '8850002')?.product.id).toBe('glue');
    const pack = findScannedProduct([dish, glue], '8850006');
    expect([pack?.product.id, pack?.unit.unitName, pack?.unit.factor]).toEqual(['dish', 'แพ็ค', 6]);
    expect(findScannedProduct([dish, glue], 'nope')).toBeNull();
  });

  it('counts base units; a pack scan counts its size; done at the quantity, over after it', () => {
    let lines = [line({ quantity: 2, unitName: 'แพ็ค', factor: 6 })];
    for (let i = 0; i < 11; i++) lines = applyScan(lines, 'dish', 1).lines;
    expect(isDone(lines[0])).toBe(false);
    const r = applyScan(lines, 'dish', 1);
    expect(r.result).toEqual({ kind: 'counted', key: lines[0].key, done: true, over: false });
    const over = applyScan(r.lines, 'dish', 6);
    expect(isOver(over.lines[0])).toBe(true);
    expect(applyScan([line({ quantity: 1, factor: 6 })], 'dish', 6).result).toMatchObject({ done: true, over: false });
  });

  it('a product that is not on the bill is reported, the lines stay as they are', () => {
    const lines = [line({})];
    const r = applyScan(lines, 'glue', 1);
    expect(r.result).toEqual({ kind: 'not-in-bill' });
    expect(r.lines).toBe(lines);
  });

  it('two lines of one product: the scan fills the first one still short', () => {
    const a = line({ unitId: null, quantity: 1 });
    const b = line({ unitId: 'pk', key: lineKey('dish', 'pk'), quantity: 1, factor: 6 });
    const r1 = applyScan([a, b], 'dish', 1);
    const r2 = applyScan(r1.lines, 'dish', 1);
    expect(r2.lines.map((l) => l.counted)).toEqual([1, 1]);
  });

  it('a tick makes a line done without a scan; counts follow lines that stay after a change', () => {
    expect(isDone(line({ ticked: true }))).toBe(true);
    const kept = carryCounts([{ ...line({}), key: lineKey('dish', null) }, { ...line({ productId: 'glue' }), key: lineKey('glue', null) }], [line({ counted: 3, ticked: true })]);
    expect(kept.map((l) => [l.counted, l.ticked])).toEqual([[3, true], [0, false]]);
  });

  it('photos: catalogue photo URLs, else the cover', () => {
    expect(productPhotos(dish)).toEqual(['/api/product-images/img1']);
    expect(productPhotos({ ...glue, images: [], imageUrl: '/x.png' })).toEqual(['/x.png']);
    expect(productPhotos(undefined)).toEqual([]);
  });

  it('order unit id: base = null, a scanned pack barcode maps back to its packaging unit', () => {
    const pack = findScannedProduct([dish], '8850006')!;
    expect(orderUnitId(dish, pack.unit)).toBe('pk');
    expect(orderUnitId(dish, dish.units[0])).toBeNull();
  });
});

describe('POS: check the cart (F6)', () => {
  it('goods lines only (no ค่าส่ง line); scans count; a wrong product opens the alert; substitute uses the new price', async () => {
    cart().addItem(dish);
    cart().addItem(glue);
    cart().setDeliveryFeeLine(fee, 40);
    expect(cartCheckLines(cart().items).map((l) => l.productId)).toEqual(['dish', 'glue']);
    expect(openCartPickingCheck()).toBe(true);

    check().scan('8850001');
    expect(check().session!.lines[0].counted).toBe(1);
    expect(check().lastKey).toBe(check().session!.lines[0].key);

    check().scan('8850003'); // เทป is not on the bill
    expect(check().mismatch?.product.id).toBe('tape');

    await check().substituteWith(check().session!.lines[1].key); // กาว -> เทป
    expect(cart().items.map((i) => [i.name, i.originalPrice])).toEqual([['น้ำยาล้างจาน', 20], ['เทป', 30], ['ค่าส่ง', 40]]);
    expect(check().mismatch).toBeNull();
    expect(check().session!.lines.map((l) => [l.productId, l.counted])).toEqual([['dish', 1], ['tape', 1]]);
    expect(allChecked(check().session)).toBe(true);
  });

  it('over / done notices (owner 2026-12-15): red when more than the bill, green once when every line is ครบ', () => {
    expect(overBy(line({ quantity: 1, counted: 3 }))).toBe(2);
    expect(overBy(line({ quantity: 1, factor: 6, counted: 9 }))).toBe(0.5);
    expect(allDone([])).toBe(false);
    cart().addItem(dish);
    cart().addItem(glue);
    cart().addItem(glue);
    openCartPickingCheck();
    check().scan('8850001'); // dish 1/1, glue 0/2
    expect(check().alert).toBeNull();
    check().scan('8850002');
    expect(check().alert).toBeNull();
    check().scan('8850002'); // glue 2/2 -> every line ครบ
    expect(check().alert).toMatchObject({ kind: 'done', count: 2 });
    check().scan('8850002'); // one more glue -> over by 1
    expect(check().alert).toMatchObject({ kind: 'over', name: 'กาว', extra: 1, unitName: 'หลอด' });
    expect(toasts.warning).not.toHaveBeenCalled();
    check().dismissAlert();
    expect(check().alert).toBeNull();
    // ticking the last line by hand also completes the check
    check().close();
    openCartPickingCheck();
    check().scan('8850001');
    check().toggleTick(check().session!.lines[1].key);
    expect(check().alert).toMatchObject({ kind: 'done' });
  });

  it('show photo of a line; unknown code = error toast; empty cart does not open', () => {
    expect(openCartPickingCheck()).toBe(false);
    cart().addItem(dish);
    openCartPickingCheck();
    check().showPhoto(check().session!.lines[0].key);
    expect(check().photo).toEqual({ name: 'น้ำยาล้างจาน', urls: ['/api/product-images/img1'] });
    check().scan('zzz');
    expect(toasts.error).toHaveBeenCalled();
    check().toggleTick(check().session!.lines[0].key);
    expect(allChecked(check().session)).toBe(true);
  });
});

describe('count typed by hand, tick = full count (owner 2026-12-22)', () => {
  it('a tick fills the count to the quantity; untick gives the count back; a done line unticks to 0', () => {
    const l = line({ quantity: 5, counted: 2 });
    const t = tickLine(l);
    expect([t.ticked, t.counted, countInUnit(t), isDone(t)]).toEqual([true, 5, 5, true]);
    const u = tickLine(t);
    expect([u.ticked, u.counted, isDone(u)]).toEqual([false, 2, false]);
    // packs: the count is in base units, the row shows it in the line's unit
    const pack = tickLine(line({ quantity: 2, factor: 6, unitName: 'แพ็ค' }));
    expect([pack.counted, countInUnit(pack)]).toEqual([12, 2]);
    // ครบ by scans (or over the bill): the box is checked; a click keeps the scans (fixed in the count box / with −)
    expect(tickLine(line({ quantity: 1, counted: 1 }))).toMatchObject({ ticked: false, counted: 1 });
    expect(tickLine(line({ quantity: 1, counted: 3, ticked: false }))).toMatchObject({ ticked: false, counted: 3 });
  });

  it('typed count in the line unit replaces scans and the tick; never below 0', () => {
    const l = setLineCount(line({ quantity: 3, factor: 6, counted: 20, ticked: true, countedBeforeTick: 1 }), 2);
    expect([l.counted, l.ticked, l.countedBeforeTick, countInUnit(l), isDone(l)]).toEqual([12, false, undefined, 2, false]);
    expect(setLineCount(line({}), -4).counted).toBe(0);
    expect(setLineCount(line({}), Number.NaN).counted).toBe(0);
    expect(countInUnit(setLineCount(line({ factor: 12 }), 1.5))).toBe(1.5);
  });

  it('store: setCount / stepCount on a line, done and over notices, tick carried over a new bill', () => {
    cart().addItem(dish);
    cart().addItem(glue);
    cart().addItem(glue);
    openCartPickingCheck();
    const [d, g] = check().session!.lines;
    check().scan('8850002');
    check().scan('8850002');
    check().scan('8850002'); // glue 3/2: one scan too many
    expect(overBy(check().session!.lines[1])).toBe(1);
    check().stepCount(g.key, -1); // back to 2/2
    expect(countInUnit(check().session!.lines[1])).toBe(2);
    expect(check().alert).toBeNull();
    check().setCount(d.key, 1); // the big one, counted by eye
    expect(check().alert).toMatchObject({ kind: 'done', count: 2 });
    check().setCount(d.key, 3);
    expect(check().alert).toMatchObject({ kind: 'over', extra: 2 });
    check().setCount(d.key, 0);
    expect(allChecked(check().session)).toBe(false);
    check().toggleTick(d.key);
    expect(check().session!.lines[0]).toMatchObject({ ticked: true, counted: 1 });
    expect(carryCounts([{ ...d }], check().session!.lines)[0]).toMatchObject({ ticked: true, counted: 1, countedBeforeTick: 0 });
  });
});

describe('POS ค่าส่ง line (F7)', () => {
  it('added at the end, changed in place (keeps its place), removed with 0', () => {
    cart().addItem(dish);
    cart().setDeliveryFeeLine(fee, 50);
    cart().addItem(glue);
    expect(cart().items.map((i) => i.name)).toEqual(['น้ำยาล้างจาน', 'ค่าส่ง', 'กาว']);
    cart().setDeliveryFeeLine(fee, 70);
    expect(cart().items.map((i) => [i.name, i.customPrice ?? i.originalPrice])).toEqual([['น้ำยาล้างจาน', 20], ['ค่าส่ง', 70], ['กาว', 50]]);
    cart().setDeliveryFeeLine(fee, 0);
    expect(cart().items.map((i) => i.name)).toEqual(['น้ำยาล้างจาน', 'กาว']);
  });

  it('substitute at the bill level price; onto a product already on the bill adds the quantity', () => {
    cart().setWalkInLevel(2);
    cart().addItem(dish);
    cart().addItem(tape);
    expect(cart().substituteLine('tape', tape.units[0].id, glue)).toBe(true);
    expect(cart().items.map((i) => [i.name, i.originalPrice])).toEqual([['น้ำยาล้างจาน', 18], ['กาว', 45]]);
    expect(cart().substituteLine('glue', glue.units[0].id, dish)).toBe(true);
    expect(cart().items.map((i) => [i.name, i.quantity])).toEqual([['น้ำยาล้างจาน', 2]]);
  });
});
