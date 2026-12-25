import { mulQty, qn } from '../common/qty';

/**
 * A bundle (สินค้าจัดชุด, `isBundle` with items) has no stock of its own: its stock is what its parts allow and every
 * stock movement of a set acts on the parts (docs/bundle-stock.md). A bundle flagged without items counts as a
 * normal product, as in the catalogue and at the till.
 */
export interface BundlePart {
  productId: string;
  sku: string;
  name: string;
  unit: string;
  /** units of this part in one set */
  perSet: number;
  costPrice: number;
  basePrice: number;
}

/** Parts of a bundle; null = the product keeps its own stock. */
export async function bundlePartsOf(db: any, productId: string): Promise<BundlePart[] | null> {
  const p = await db.product.findUnique({
    where: { id: productId },
    select: {
      isBundle: true,
      bundleItems: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { quantity: true, childProduct: { select: { id: true, sku: true, name: true, unit: true, costPrice: true, basePrice: true } } },
      },
    },
  });
  if (!p?.isBundle || !p.bundleItems?.length) return null;
  return p.bundleItems.map((bi: any) => ({
    productId: bi.childProduct.id,
    sku: bi.childProduct.sku,
    name: bi.childProduct.name,
    unit: bi.childProduct.unit || 'ชิ้น',
    perSet: qn(bi.quantity) || 1,
    costPrice: Number(bi.childProduct.costPrice) || 0,
    basePrice: Number(bi.childProduct.basePrice) || 0,
  }));
}

/**
 * Cost of one set -> cost per unit of each part, in proportion to the parts' cost price x quantity (their selling
 * price when a cost is missing, else the same cost for every unit). Sum of perSet x cost = the set's cost.
 */
export function splitSetCost(parts: Pick<BundlePart, 'perSet' | 'costPrice' | 'basePrice'>[], setCost: number): number[] {
  const basis = parts.every((p) => p.costPrice > 0)
    ? parts.map((p) => p.costPrice)
    : parts.every((p) => p.basePrice > 0)
      ? parts.map((p) => p.basePrice)
      : parts.map(() => 1);
  const total = parts.reduce((sum, p, i) => sum + basis[i] * p.perSet, 0);
  return basis.map((w) => (total > 0 ? Math.round(((setCost * w) / total) * 10000) / 10000 : 0));
}

export interface StockTarget {
  productId: string;
  sku: string;
  name: string;
  unit: string;
  qty: number;
  unitCost: number;
}

/** Where `qty` units of a product really go in / out of stock: the parts of a bundle, else the product itself. */
export async function stockTargets(
  db: any,
  product: { id: string; sku?: string | null; name?: string | null; unit?: string | null },
  qty: number,
  unitCost = 0,
): Promise<{ bundle: boolean; targets: StockTarget[] }> {
  const parts = await bundlePartsOf(db, product.id);
  if (!parts) {
    return { bundle: false, targets: [{ productId: product.id, sku: product.sku || '-', name: product.name || 'สินค้า', unit: product.unit || 'ชิ้น', qty, unitCost }] };
  }
  const costs = splitSetCost(parts, unitCost);
  return {
    bundle: true,
    targets: parts.map((p, i) => ({ productId: p.productId, sku: p.sku, name: p.name, unit: p.unit, qty: mulQty(p.perSet, qty), unitCost: costs[i] })),
  };
}
