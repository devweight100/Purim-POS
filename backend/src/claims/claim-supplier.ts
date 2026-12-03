import { Prisma } from '@prisma/client';

/**
 * The supplier of a claim / defective-stock row - ONE rule, used by every server path that names it
 * (claim creation, GET /claims rows, claims list, claim-stock page, supplier-return eligibility, purchases report).
 * docs/claim-stock-supplier-and-adjust.md
 *
 *   1. the row's own supplier, only when it is a real supplier id (any supplier row, active or not);
 *      'UNKNOWN', '', a deleted or made-up id do not count (the POS used to send 'UNKNOWN' / the first supplier);
 *   2. else the product's supplier entries (product_suppliers; their per-supplier barcodes live on the same rows):
 *      active suppliers first, then the preferred entry, then an entry with supplier barcodes, then the oldest;
 *   3. else the supplier of the newest purchase order (not cancelled) with the product, active suppliers first;
 *   4. else none: id 'UNKNOWN', name 'ไม่ระบุผู้จำหน่าย'. There is NO "first supplier" fallback.
 * Resolved when read (no data rewrite), so old claims stored with 'UNKNOWN' show the product's supplier at once.
 */
export const UNKNOWN_SUPPLIER_ID = 'UNKNOWN';
export const UNKNOWN_SUPPLIER_NAME = 'ไม่ระบุผู้จำหน่าย';

type Db = { $queryRaw: <T = unknown>(query: Prisma.Sql) => Prisma.PrismaPromise<T> } | any;

/**
 * CTE `<name>(product_id, sup_id, sup_name)`: steps 2-3 for each product of `productIds` (a SELECT of one column
 * product_id); sup_id / sup_name NULL when the product has none.
 */
export function productSupplierCte(name: string, productIds: Prisma.Sql) {
  return Prisma.sql`${Prisma.raw(name)} AS (
    SELECT d.product_id, COALESCE(es.id, ps.id) AS sup_id, COALESCE(es.name, ps.name) AS sup_name
      FROM (${productIds}) d
      LEFT JOIN LATERAL (
        SELECT s.id, s.name FROM product_suppliers x JOIN suppliers s ON s.id = x.supplier_id
         WHERE x.product_id = d.product_id
         ORDER BY s.is_active DESC, x.is_preferred DESC, (cardinality(x.barcodes) > 0) DESC, x.created_at ASC, x.id ASC
         LIMIT 1
      ) es ON true
      LEFT JOIN LATERAL (
        SELECT s.id, s.name FROM purchase_order_items i
          JOIN purchase_orders po ON po.id = i.purchase_order_id
          JOIN suppliers s ON s.id = po.supplier_id
         WHERE es.id IS NULL AND i.product_id = d.product_id AND po.status <> 'CANCELLED'
         ORDER BY s.is_active DESC, po.created_at DESC, po.id DESC
         LIMIT 1
      ) ps ON true
  )`;
}

/** SQL of the resolved supplier id / name from the row's own supplier (joined as `own`) and the product rule (`pr`). */
export const RESOLVED_SUPPLIER_ID = Prisma.sql`COALESCE(own.id, pr.sup_id, ${UNKNOWN_SUPPLIER_ID})`;
export const RESOLVED_SUPPLIER_NAME = Prisma.sql`COALESCE(own.name, pr.sup_name, ${UNKNOWN_SUPPLIER_NAME})`;

export interface ResolvedSupplier {
  supplierId: string;
  supplierName: string;
  /** false = UNKNOWN */
  known: boolean;
}

/**
 * Batch: the resolved supplier of each (key, productId, ownSupplierId). One statement whatever the count.
 */
export async function resolveSuppliers(
  db: Db,
  rows: { key: string; productId: string | null | undefined; ownSupplierId?: unknown }[],
): Promise<Map<string, ResolvedSupplier>> {
  const out = new Map<string, ResolvedSupplier>();
  if (!rows.length) return out;
  const keys = rows.map((r) => r.key);
  const pids = rows.map((r) => (typeof r.productId === 'string' ? r.productId : ''));
  const owns = rows.map((r) => (typeof r.ownSupplierId === 'string' && r.ownSupplierId ? r.ownSupplierId : null));
  const res: { k: string; id: string; name: string }[] = await db.$queryRaw(Prisma.sql`
    WITH x AS (SELECT * FROM unnest(${keys}::text[], ${pids}::text[], ${owns}::text[]) AS t(k, product_id, own_id)),
    ${productSupplierCte('pr', Prisma.sql`SELECT DISTINCT product_id FROM x`)}
    SELECT x.k, ${RESOLVED_SUPPLIER_ID} AS id, ${RESOLVED_SUPPLIER_NAME} AS name
      FROM x LEFT JOIN suppliers own ON own.id = x.own_id LEFT JOIN pr ON pr.product_id = x.product_id`);
  for (const r of res) out.set(r.k, { supplierId: r.id, supplierName: r.name, known: r.id !== UNKNOWN_SUPPLIER_ID });
  return out;
}

/** The supplier of a product (steps 2-4): what a new claim / adjustment of the product is stored with. */
export async function resolveProductSupplier(db: Db, productId: string): Promise<ResolvedSupplier> {
  const m = await resolveSuppliers(db, [{ key: 'p', productId }]);
  return m.get('p') || { supplierId: UNKNOWN_SUPPLIER_ID, supplierName: UNKNOWN_SUPPLIER_NAME, known: false };
}
