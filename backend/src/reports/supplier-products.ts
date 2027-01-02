import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** PO statuses whose lines are still to come from the supplier (ordered, not received yet). */
const OPEN_PO = ['PENDING', 'ISSUED', 'ORDERED', 'PARTIALLY_RECEIVED'];
export const SOLD_DAYS = 30;

export interface SupplierProductRow {
  id: string;
  name: string;
  sku: string;
  unit: string;
  /** bound to the supplier on the product (สินค้าของผู้จำหน่าย); false = only bought from it on a PO */
  linked: boolean;
  supplierSku: string | null;
  supplierProductName: string | null;
  stock: number;
  /** low-stock level: the product's own, else the shop's */
  threshold: number;
  low: boolean;
  /** ยังไม่ได้นับ (docs/stock-uncounted.md) */
  uncounted: boolean;
  /** base units sold in the last SOLD_DAYS days (bills not voided / refunded) */
  sold30: number;
  /** base units ordered from this supplier and not received yet (open POs) */
  onOrder: number;
  lastBought: { date: string; poNumber: string; quantity: number; unitName: string; unitCost: number | null } | null;
}

/**
 * Products by supplier (owner 2027-01-02, docs/supplier-products-report.md): every active product bound to the
 * supplier or bought from it on a PO (not cancelled), with stock, the low-stock level, sales of the last 30 days,
 * what is still on order and the last purchase. Low ones first. Used by the report page and the PO "สินค้าผู้จำหน่าย"
 * window, so the owner sees everything the supplier sells, also what is not yet under the low-stock level.
 */
export async function supplierProductsReport(db: Db, opts: { supplierId: string; threshold: number; canSeeCost: boolean; now?: Date }) {
  const supplierId = String(opts.supplierId || '').trim();
  if (!supplierId || supplierId.length > 64) throw new BadRequestException('กรุณาเลือกผู้จำหน่าย');
  const supplier = await db.supplier.findUnique({ where: { id: supplierId }, select: { id: true, name: true, isActive: true } });
  if (!supplier) throw new NotFoundException('ไม่พบผู้จำหน่าย');
  const since = new Date((opts.now ?? new Date()).getTime() - SOLD_DAYS * 86_400_000);
  const rows = await db.$queryRaw<any[]>(Prisma.sql`
    WITH ids AS (
      SELECT x.product_id, TRUE AS linked, x.supplier_sku, x.supplier_product_name FROM product_suppliers x WHERE x.supplier_id = ${supplierId}
      UNION ALL
      SELECT DISTINCT i.product_id, FALSE, NULL::text, NULL::text
        FROM purchase_order_items i JOIN purchase_orders po ON po.id = i.purchase_order_id
       WHERE po.supplier_id = ${supplierId} AND po.status <> 'CANCELLED'),
    prod AS (
      SELECT product_id, bool_or(linked) AS linked, MAX(supplier_sku) AS supplier_sku, MAX(supplier_product_name) AS supplier_product_name
        FROM ids GROUP BY product_id),
    st AS (
      SELECT b.product_id, SUM(b.quantity_remaining)::float8 AS stock FROM stock_batches b
       WHERE b.product_id IN (SELECT product_id FROM prod) GROUP BY b.product_id),
    sold AS (
      SELECT oi.product_id, SUM(COALESCE(oi.base_quantity, oi.quantity))::float8 AS qty
        FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE oi.product_id IN (SELECT product_id FROM prod) AND o.status NOT IN ('VOIDED', 'REFUNDED') AND o.created_at >= ${since}
       GROUP BY oi.product_id),
    onord AS (
      SELECT i.product_id, SUM(GREATEST(i.quantity - i.received_qty, 0) * i.unit_factor)::float8 AS qty
        FROM purchase_order_items i JOIN purchase_orders po ON po.id = i.purchase_order_id
       WHERE po.supplier_id = ${supplierId} AND po.status::text IN (${Prisma.join(OPEN_PO)})
       GROUP BY i.product_id),
    last AS (
      SELECT DISTINCT ON (i.product_id) i.product_id, po.bill_date, po.po_number, i.quantity::float8 AS qty,
             COALESCE(NULLIF(i.unit_name, ''), NULL) AS unit_name, i.unit_cost::float8 AS unit_cost
        FROM purchase_order_items i JOIN purchase_orders po ON po.id = i.purchase_order_id
       WHERE po.supplier_id = ${supplierId} AND po.status <> 'CANCELLED'
       ORDER BY i.product_id, po.bill_date DESC, po.created_at DESC, po.id DESC)
    SELECT p.id, COALESCE(NULLIF(p.name, ''), 'สินค้า') AS name, COALESCE(p.sku, '') AS sku, COALESCE(NULLIF(p.unit, ''), 'ชิ้น') AS unit,
           d.linked, d.supplier_sku, d.supplier_product_name, p.stock_uncounted AS uncounted,
           COALESCE(st.stock, 0) AS stock,
           COALESCE(p.min_stock_alert::float8, ${opts.threshold}::float8) AS threshold,
           COALESCE(sold.qty, 0) AS sold30, COALESCE(onord.qty, 0) AS on_order,
           last.bill_date, last.po_number, last.qty AS last_qty, last.unit_name AS last_unit, last.unit_cost AS last_cost
      FROM prod d
      JOIN products p ON p.id = d.product_id
      LEFT JOIN st ON st.product_id = p.id
      LEFT JOIN sold ON sold.product_id = p.id
      LEFT JOIN onord ON onord.product_id = p.id
      LEFT JOIN last ON last.product_id = p.id
     WHERE p.is_active AND NOT p.is_bundle AND NOT p.is_service`);
  const items: SupplierProductRow[] = rows.map((r) => {
    const stock = Number(r.stock) || 0;
    const threshold = Number(r.threshold) || 0;
    return {
      id: r.id, name: r.name, sku: r.sku, unit: r.unit, linked: !!r.linked,
      supplierSku: r.supplier_sku || null, supplierProductName: r.supplier_product_name || null,
      // ยังไม่ได้นับ: its stock is not a count, so it is never "ถึงจุดสั่งซื้อ" (docs/stock-uncounted.md)
      stock, threshold, low: !r.uncounted && stock <= threshold, uncounted: !!r.uncounted,
      sold30: Number(r.sold30) || 0, onOrder: Number(r.on_order) || 0,
      lastBought: r.po_number
        ? { date: new Date(r.bill_date).toISOString(), poNumber: r.po_number, quantity: Number(r.last_qty) || 0, unitName: r.last_unit || r.unit, unitCost: opts.canSeeCost ? Number(r.last_cost) || 0 : null }
        : null,
    };
  });
  items.sort((a, b) => Number(b.low) - Number(a.low) || a.name.localeCompare(b.name, 'th') || a.id.localeCompare(b.id));
  return {
    supplier,
    threshold: opts.threshold,
    soldDays: SOLD_DAYS,
    counts: { all: items.length, low: items.filter((i) => i.low).length },
    items,
  };
}
