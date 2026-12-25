import { splitSetCost, stockTargets } from './bundle-parts';

const part = (perSet: number, costPrice: number, basePrice = 0) => ({ perSet, costPrice, basePrice });

describe('bundle parts (docs/bundle-stock.md)', () => {
  it('splits the cost of a set by the cost of its parts, the sum stays the set cost', () => {
    expect(splitSetCost([part(1, 30), part(2, 10)], 60)).toEqual([36, 12]);
  });
  it('falls back to the selling price, then to an equal cost per unit', () => {
    expect(splitSetCost([part(1, 0, 80), part(1, 10, 20)], 50)).toEqual([40, 10]);
    expect(splitSetCost([part(1, 0, 0), part(3, 10, 20)], 40)).toEqual([10, 10]);
    expect(splitSetCost([part(1, 5), part(1, 5)], 0)).toEqual([0, 0]);
  });
  const db = (p: any) => ({ product: { findUnique: async () => p } });
  const child = { id: 'a', sku: 'A', name: 'A', unit: null, costPrice: 1, basePrice: 2 };
  it('a bundle acts on its parts, a normal product or an empty bundle on itself', async () => {
    const c = { id: 'c', name: 'C' };
    const r = await stockTargets(db({ isBundle: true, bundleItems: [{ quantity: 1.5, childProduct: child }] }), c, 4, 6);
    expect(r).toMatchObject({ bundle: true, targets: [{ productId: 'a', qty: 6, unitCost: 4, unit: 'ชิ้น' }] });
    for (const p of [{ isBundle: false, bundleItems: [{ quantity: 1, childProduct: child }] }, { isBundle: true, bundleItems: [] }]) {
      expect(await stockTargets(db(p), c, 4, 6)).toMatchObject({ bundle: false, targets: [{ productId: 'c', qty: 4, unitCost: 6 }] });
    }
  });
});
