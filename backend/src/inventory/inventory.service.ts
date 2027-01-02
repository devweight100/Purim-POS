import { businessTransaction } from '../prisma/business-transaction';
import { bundlePartsOf, splitSetCost, type BundlePart } from './bundle-parts';
import { Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DECIMAL_QTY_DISABLED, addQty, decimalQtyAllowed, fromHund, hasMax2Decimals, isWholeQty, mulQty, parseQty, qn, subQty, toHund } from '../common/qty';

/** Largest quantity accepted by a manual stock adjustment. */
export const MAX_ADJUST_QTY = 10_000_000;

/** A bundle with stock of its own (GET /inventory/bundle-leftovers). */
export interface BundleLeftover {
  productId: string;
  name: string;
  sku: string;
  unit: string;
  ownStock: number;
  /** part of ownStock that came from purchase orders */
  fromPo: number;
  suggestedMove: number;
  parts: { productId: string; name: string; unit: string; perSet: number; stock: number }[];
}

@Injectable()
export class InventoryService {
  constructor(private prisma: PrismaService) {}

  /** Add received stock as a new FIFO batch. Goes through adjustStock so it is audited. */
  async addStockBatch(data: any, user?: { id?: string; fullName?: string; username?: string }) {
    const quantity = parseQty(data.quantity ?? data.quantityReceived, { allowDecimal: await decimalQtyAllowed(this.prisma), message: 'จำนวนรับเข้าต้องมากกว่า 0' });
    const unitCost = Number(data.unitCost);
    if (!Number.isFinite(unitCost) || unitCost < 0) throw new BadRequestException('ต้นทุนต่อหน่วยไม่ถูกต้อง');
    return this.adjustStock({
      productId: data.productId,
      type: 'ADD',
      amount: quantity,
      unitCost,
      reason: data.note || 'รับสินค้าเข้า (stock batch)',
      userId: user?.id,
      userName: user?.fullName || user?.username,
    });
  }

  async getStockLevel(productId: string) {
    const batches = await this.prisma.stockBatch.findMany({
      where: { productId }
    });
    return fromHund(batches.reduce((sum, batch) => sum + toHund(batch.quantityRemaining), 0));
  }

  async deductFIFO(productId: string, quantity: number, tx: any = this.prisma) {
    if (tx === this.prisma) return businessTransaction(this.prisma, inner => this.deductFIFO(productId, quantity, inner));
    if (!Number.isFinite(quantity) || quantity <= 0 || !hasMax2Decimals(quantity)) throw new BadRequestException('จำนวนตัดสต็อกต้องมากกว่า 0');

    // 1. Lock the product row first
    const products = await tx.$queryRaw<{ id: string; costPrice: any; basePrice: any }[]>`
      SELECT id, cost_price AS "costPrice", base_price AS "basePrice"
      FROM products
      WHERE id = ${productId}
      FOR UPDATE
    `;
    const product = products[0];
    if (!product) throw new NotFoundException(`ไม่พบสินค้า "${productId}"`);

    // 2. Lock and retrieve all stock batches in FIFO order
    const rawBatches = await tx.$queryRaw<{ id: string; quantityRemaining: any; unitCost: any }[]>`
      SELECT id, quantity_remaining AS "quantityRemaining", unit_cost AS "unitCost"
      FROM stock_batches
      WHERE product_id = ${productId}
      ORDER BY received_at ASC, id ASC
      FOR UPDATE
    `;
    // quantities in whole hundredths: decimal stock (1.25 m) never leaves float residues
    const batches = rawBatches.map((b) => ({ id: b.id, unitCost: b.unitCost, h: toHund(b.quantityRemaining) }));

    let leftH = toHund(quantity);
    let totalCost = 0;
    const deductedBatches: any[] = [];

    // 3. Deduct from available positive batches
    for (const batch of batches) {
      if (leftH <= 0) break;
      if (batch.h <= 0) continue;

      const takeH = Math.min(batch.h, leftH);
      batch.h -= takeH;
      await tx.stockBatch.update({
        where: { id: batch.id },
        data: { quantityRemaining: fromHund(batch.h) }
      });

      const unitCost = Number(batch.unitCost);
      totalCost += fromHund(takeH) * unitCost;
      leftH -= takeH;

      deductedBatches.push({
        batchId: batch.id,
        deducted: fromHund(takeH),
        unitCost: unitCost
      });
    }
    const remainingToDeduct = fromHund(leftH);

    // 4. If remainingToDeduct > 0: the stock goes negative (checkout lets that through only with a manager PIN, an
    //    offline bill or an owner / manager seller: docs/pos-stock-short.md)
    if (leftH > 0) {
      // Cost for units sold beyond stock: product cost, else the latest known purchase cost.
      // Never the selling price (basePrice), which would make the sale look like zero profit.
      const latestCostBatch = batches.slice().reverse().find(b => Number(b.unitCost) > 0);
      const fallbackCost = Number(product.costPrice) > 0
        ? Number(product.costPrice)
        : Number(latestCostBatch?.unitCost || 0);
      const negativeBatch = batches.slice().reverse().find(b => b.h < 0);

      if (negativeBatch) {
        await tx.stockBatch.update({
          where: { id: negativeBatch.id },
          data: { quantityRemaining: fromHund(negativeBatch.h - leftH) }
        });
        const unitCost = Number(negativeBatch.unitCost || fallbackCost);
        totalCost += remainingToDeduct * unitCost;
        deductedBatches.push({
          batchId: negativeBatch.id,
          deducted: remainingToDeduct,
          unitCost: unitCost
        });
      } else {
        const overdraftBatch = await tx.stockBatch.create({
          data: {
            productId,
            quantityReceived: 0,
            quantityRemaining: -remainingToDeduct,
            unitCost: fallbackCost,
            note: 'ขายตอนสต็อกไม่พอ (สต็อกติดลบ)'
          }
        });
        totalCost += remainingToDeduct * fallbackCost;
        deductedBatches.push({
          batchId: overdraftBatch.id,
          deducted: remainingToDeduct,
          unitCost: fallbackCost
        });
      }
    }

    return { totalCost, batches: deductedBatches };
  }

  async adjustStock(dto: {
    productId: string;
    type?: string;
    adjustmentType?: string;
    amount?: number;
    deltaQuantity?: number;
    newQuantity?: number;
    reason?: string;
    unitCost?: number;
    userName?: string;
    userId?: string;
    /** set by server callers only (the controller does not pass them): what caused this movement */
    referenceType?: string;
    referenceNo?: string;
  }, db: any = this.prisma) {
    if (db === this.prisma) return businessTransaction(this.prisma, tx => this.adjustStock(dto, tx));
    // 1. Find product by id or sku
    const product = await db.product.findFirst({
      where: {
        OR: [
          { id: dto.productId },
          { sku: dto.productId },
        ]
      },
      include: {
        stockBatches: true,
      }
    });

    if (!product) {
      throw new NotFoundException(`ไม่พบสินค้า "${dto.productId}"`);
    }

    // quantities are handled in whole hundredths (decimal stock without float residues)
    const batchesH = product.stockBatches.map((b: any) => ({ ...b, h: toHund(b.quantityRemaining) }));
    const previousStockH = batchesH.reduce((sum: number, b: any) => sum + b.h, 0);
    const previousStock = fromHund(previousStockH);
    const rawType = String(dto.adjustmentType || dto.type || '').trim().toUpperCase();
    const normalizedType = rawType === 'SUBTRACT' || rawType === 'SUB' ? 'SUB' : rawType === 'ADD' || rawType === 'SET' ? rawType : null;
    if (!normalizedType) throw new BadRequestException('ประเภทการปรับสต็อกต้องเป็น ADD, SUB หรือ SET');

    const amountInput = dto.amount ?? dto.deltaQuantity ?? dto.newQuantity;
    if (amountInput === undefined || amountInput === null || String(amountInput).trim() === '') {
      throw new BadRequestException('กรุณาระบุจำนวน');
    }
    const rawAmount = Number(amountInput);
    const allowDecimal = await decimalQtyAllowed(db);
    if (!Number.isFinite(rawAmount)) throw new BadRequestException('จำนวนไม่ถูกต้อง');
    if (!hasMax2Decimals(rawAmount)) throw new BadRequestException(allowDecimal ? 'จำนวนมีทศนิยมได้ไม่เกิน 2 ตำแหน่ง' : DECIMAL_QTY_DISABLED);
    if (!allowDecimal && !isWholeQty(rawAmount)) throw new BadRequestException(DECIMAL_QTY_DISABLED);
    if (Math.abs(rawAmount) > MAX_ADJUST_QTY) throw new BadRequestException(`จำนวนต้องไม่เกิน ${MAX_ADJUST_QTY.toLocaleString('en-US')}`);
    if (normalizedType !== 'SET' && rawAmount <= 0) {
      throw new BadRequestException(normalizedType === 'ADD' ? 'จำนวนปรับเพิ่มต้องมากกว่า 0' : 'จำนวนปรับลดต้องมากกว่า 0');
    }
    const amountH = toHund(rawAmount);
    const fallbackCost = dto.unitCost !== undefined && dto.unitCost !== null ? Number(dto.unitCost) : (Number(product.costPrice) || 0);
    if (!Number.isFinite(fallbackCost) || fallbackCost < 0 || fallbackCost > 10_000_000) throw new BadRequestException('ต้นทุนต่อหน่วยไม่ถูกต้อง');

    // Positive batches in FIFO order (oldest first)
    const fifo = batchesH
      .filter((b: any) => b.h > 0)
      .sort((x: any, y: any) => new Date(x.receivedAt).getTime() - new Date(y.receivedAt).getTime() || String(x.id).localeCompare(String(y.id)));
    const onHandH = fifo.reduce((sum: number, b: any) => sum + b.h, 0);
    // Oversold (negative) batches, oldest first: stock coming in settles these before a new batch is opened
    const overdraft = batchesH
      .filter((b: any) => b.h < 0)
      .sort((x: any, y: any) => new Date(x.receivedAt).getTime() - new Date(y.receivedAt).getTime() || String(x.id).localeCompare(String(y.id)));

    const addBatch = async (qtyH: number, note: string) => {
      let left = qtyH;
      for (const batch of overdraft) {
        if (left <= 0) break;
        const fill = Math.min(-batch.h, left);
        if (fill <= 0) continue;
        batch.h += fill;
        await db.stockBatch.update({ where: { id: batch.id }, data: { quantityRemaining: fromHund(batch.h) } });
        left -= fill;
      }
      if (left > 0) {
        await db.stockBatch.create({
          data: { productId: product.id, quantityReceived: fromHund(left), quantityRemaining: fromHund(left), unitCost: fallbackCost, note },
        });
      }
      return fromHund(qtyH) * fallbackCost;
    };
    const deductFifo = async (qtyH: number) => {
      const availableH = Math.min(onHandH, Math.max(0, previousStockH)); // net of oversold (negative) batches
      if (qtyH > availableH) throw new BadRequestException(`สต็อกคงเหลือไม่พอให้ปรับลด (มี ${fromHund(availableH)} ต้องการลด ${fromHund(qtyH)})`);
      let left = qtyH;
      let cost = 0;
      for (const batch of fifo) {
        if (left <= 0) break;
        const take = Math.min(batch.h, left);
        batch.h -= take;
        await db.stockBatch.update({ where: { id: batch.id }, data: { quantityRemaining: fromHund(batch.h) } });
        cost += fromHund(take) * Number(batch.unitCost);
        left -= take;
      }
      return cost;
    };

    const parts = product.isBundle ? await bundlePartsOf(db, product.id) : null;
    if (parts) return this.adjustBundle(dto, product, parts, normalizedType, fromHund(amountH), db);

    let deltaH = 0;
    let movementType = 'ADJUST_SET';
    let costValue = 0; // cost of units added (+) or written off (-)

    if (normalizedType === 'ADD') {
      deltaH = amountH;
      movementType = 'ADJUST_ADD';
      costValue = await addBatch(amountH, dto.reason || 'ปรับเพิ่มสต็อก');
    } else if (normalizedType === 'SUB') {
      deltaH = -amountH;
      movementType = 'ADJUST_SUB';
      costValue = -(await deductFifo(amountH));
    } else {
      if (rawAmount < 0) throw new BadRequestException('ยอดตรวจนับต้องไม่ติดลบ');
      deltaH = amountH - previousStockH;
      // ยังไม่ได้นับ: the first count is the opening stock (docs/stock-uncounted.md), not a gain / write-off in the P&L
      movementType = product.stockUncounted ? 'OPENING' : deltaH >= 0 ? 'ADJUST_ADD' : 'ADJUST_SUB';
      if (product.stockUncounted) await db.product.update({ where: { id: product.id }, data: { stockUncounted: false } });
      if (deltaH > 0) costValue = await addBatch(deltaH, dto.reason || 'ปรับยอดคงเหลือตามตรวจนับจริง');
      else if (deltaH < 0) costValue = -(await deductFifo(-deltaH));
    }
    const delta = fromHund(deltaH);
    const newStock = fromHund(previousStockH + deltaH);

    // Record AuditLog
    await db.auditLog.create({
      data: {
        userId: dto.userId || null,
        action: `STOCK_${movementType}`,
        entity: 'Product',
        entityId: product.id,
        details: {
          productId: product.id,
          sku: product.sku,
          productName: product.name,
          unitName: product.unit || 'ชิ้น',
          type: movementType,
          quantityChange: delta,
          previousStock,
          currentStock: newStock,
          costValue: Math.round(costValue * 100) / 100,
          reason: dto.reason || 'ปรับสต็อก',
          userName: dto.userName || 'ผู้ดูแลระบบ',
          ...(dto.referenceType ? { referenceType: dto.referenceType, referenceNo: dto.referenceNo } : {}),
        }
      }
    });

    return {
      success: true,
      productId: product.id,
      sku: product.sku,
      productName: product.name,
      previousStock,
      newStock,
      delta,
      costValue: Math.round(costValue * 100) / 100,
    };
  }

  /** +/- n sets of a bundle = the adjustment of each part (docs/bundle-stock.md). A count belongs to the parts. */
  private async adjustBundle(dto: Parameters<InventoryService['adjustStock']>[0], product: any, parts: BundlePart[], type: string, sets: number, db: any) {
    if (type === 'SET') throw new BadRequestException(`"${product.name}" เป็นสินค้าจัดชุด ไม่มีสต็อกของตัวเอง กรุณาตรวจนับที่สินค้าในชุด: ${parts.map((p) => p.name).join(', ')}`);
    // a given cost is the set's cost; without one each part keeps its own cost price
    const costs = dto.unitCost !== undefined && dto.unitCost !== null ? splitSetCost(parts, Number(dto.unitCost)) : null;
    const reason = `${dto.reason || 'ปรับสต็อก'} (จากชุด ${product.name} ${sets} ${product.unit || 'ชุด'})`;
    let previousStock = Infinity;
    let newStock = Infinity;
    let costValue = 0;
    for (const [i, p] of parts.entries()) {
      const r: any = await this.adjustStock({ ...dto, productId: p.productId, type, adjustmentType: type, amount: mulQty(p.perSet, sets), unitCost: type === 'ADD' ? costs?.[i] : undefined, reason }, db);
      previousStock = Math.min(previousStock, Math.floor(r.previousStock / p.perSet + 1e-9));
      newStock = Math.min(newStock, Math.floor(r.newStock / p.perSet + 1e-9));
      costValue += r.costValue;
    }
    return { success: true, productId: product.id, sku: product.sku, productName: product.name, previousStock, newStock, delta: subQty(newStock, previousStock), costValue: Math.round(costValue * 100) / 100 };
  }

  /**
   * Bundles that still hold stock of their own: from before the product became a bundle, or from a PO received by a
   * version that put sets on the bundle itself (until 2026-12-25). That stock counts nowhere; the user decides how
   * many sets are real goods (moved to the parts), the rest is cleared (docs/bundle-stock.md).
   */
  async bundleLeftovers(productId?: string, db: any = this.prisma) {
    const rows: { id: string; own: string; po: string }[] = await db.$queryRaw`
      SELECT p.id, SUM(b.quantity_remaining)::text AS own,
             COALESCE(SUM(b.quantity_remaining) FILTER (WHERE b.purchase_order_id IS NOT NULL), 0)::text AS po
      FROM products p JOIN stock_batches b ON b.product_id = p.id
      WHERE p.is_bundle AND EXISTS (SELECT 1 FROM product_bundle_items bi WHERE bi.bundle_product_id = p.id)
        AND (${productId ?? null}::text IS NULL OR p.id = ${productId ?? null}::text)
      GROUP BY p.id HAVING SUM(b.quantity_remaining) <> 0 ORDER BY p.name, p.id`;
    const out: BundleLeftover[] = [];
    for (const row of rows) {
      const [product, parts] = await Promise.all([db.product.findUnique({ where: { id: row.id }, select: { name: true, sku: true, unit: true } }), bundlePartsOf(db, row.id)]);
      if (!product || !parts) continue;
      const sums = await db.stockBatch.groupBy({ by: ['productId'], where: { productId: { in: parts.map((p) => p.productId) } }, _sum: { quantityRemaining: true } });
      const ownStock = Number(row.own);
      const fromPo = Number(row.po);
      out.push({
        productId: row.id, name: product.name, sku: product.sku, unit: product.unit || 'ชุด', ownStock, fromPo,
        suggestedMove: Math.max(0, Math.min(fromPo, ownStock)),
        parts: parts.map((p) => ({ productId: p.productId, name: p.name, unit: p.unit, perSet: p.perSet, stock: qn(sums.find((s: any) => s.productId === p.productId)?._sum.quantityRemaining) })),
      });
    }
    return out;
  }

  /** Move `moveSets` of a bundle's own stock to its parts and clear the rest (all or nothing, logged on each product). */
  async resolveBundleLeftover(productId: string, dto: { moveSets?: unknown; expectedStock?: unknown }, user?: { id?: string; fullName?: string; username?: string }) {
    return businessTransaction(this.prisma, async (tx) => {
      const moveSets = parseQty(dto?.moveSets, { allowDecimal: await decimalQtyAllowed(tx), min: 'nonneg', message: 'จำนวนชุดที่โอนเข้าสินค้าในชุดไม่ถูกต้อง' });
      const [left] = await this.bundleLeftovers(productId, tx);
      // the amount the user saw: a second click or another PC can never add the goods twice
      if (!left || left.ownStock !== Number(dto?.expectedStock)) throw new ConflictException('สต็อกค้างของชุดนี้เปลี่ยนไปแล้ว กรุณาเปิดรายการใหม่');
      if (moveSets > Math.max(0, left.ownStock)) throw new BadRequestException(`โอนได้ไม่เกิน ${Math.max(0, left.ownStock)} ${left.unit}`);
      const parts = (await bundlePartsOf(tx, productId))!;
      const userName = user?.fullName || user?.username || 'ผู้ดูแลระบบ';
      const own = await tx.stockBatch.findMany({ where: { productId, quantityRemaining: { not: 0 } }, orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }] });
      // goods received from a PO first: they carry the real cost
      const source = [...own.filter((x) => x.purchaseOrderId), ...own.filter((x) => !x.purchaseOrderId)];
      const reason = `โอนสต็อกค้างของชุด ${left.name} ${moveSets} ${left.unit} เข้าสินค้าในชุด`;
      const before = new Map(left.parts.map((p) => [p.productId, p.stock]));
      let leftH = toHund(moveSets);
      for (const batch of source) {
        const takeH = Math.min(Math.max(0, toHund(batch.quantityRemaining)), leftH);
        if (takeH <= 0) continue;
        leftH -= takeH;
        const costs = splitSetCost(parts, Number(batch.unitCost));
        for (const [i, p] of parts.entries()) {
          const qty = mulQty(p.perSet, fromHund(takeH));
          await tx.stockBatch.create({ data: { productId: p.productId, quantityReceived: qty, quantityRemaining: qty, unitCost: costs[i], receivedAt: batch.receivedAt, supplierId: batch.supplierId, purchaseOrderId: batch.purchaseOrderId, note: reason } });
        }
      }
      await tx.stockBatch.updateMany({ where: { productId, quantityRemaining: { not: 0 } }, data: { quantityRemaining: 0 } });
      const log = (target: { productId: string; sku: string; name: string; unit: string }, previousStock: number, change: number, why: string) => {
        const type = change >= 0 ? 'ADJUST_ADD' : 'ADJUST_SUB';
        return tx.auditLog.create({
          data: {
            userId: user?.id || null, action: `STOCK_${type}`, entity: 'Product', entityId: target.productId,
            details: { productId: target.productId, sku: target.sku, productName: target.name, unitName: target.unit, type, quantityChange: change, previousStock, currentStock: addQty(previousStock, change), reason: why, userName },
          },
        });
      };
      if (moveSets > 0) for (const p of parts) await log(p, before.get(p.productId) || 0, mulQty(p.perSet, moveSets), reason);
      await log(left, left.ownStock, -left.ownStock, `ล้างสต็อกค้างในตัวชุด (สินค้าจัดชุดใช้สต็อกของสินค้าในชุด)${moveSets > 0 ? ` โอนเข้าสินค้าในชุดแล้ว ${moveSets} ${left.unit}` : ''}`);
      return { success: true, productId, moved: moveSets, cleared: subQty(left.ownStock, moveSets) };
    });
  }

  async getMovements(productId?: string, limit = 100) {
    const where: any = {
      action: { startsWith: 'STOCK_' }
    };
    if (productId) {
      where.entityId = productId;
    }

    const logs = await this.prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });

    return logs.map(toMovement);
  }

  /**
   * One page of stock movements (newest first) with the number that match the filters (`meta.total`) and the number
   * of all movements (`meta.allCount`: the same as total when unfiltered; when filtered only with `withAllCount`, else
   * null - a second count over every stock row, no longer shown on the page, owner 2026-12-24).
   * Filters: `type` (IN_PO, OUT_POS, ... = action without STOCK_), `from` (ISO time, inclusive), `productId`,
   * `q` (product name / SKU / reference / reason / user, case-insensitive).
   */
  async getMovementsPage(opts: { page: number; limit: number; q?: string; type?: string; from?: Date; productId?: string; withAllCount?: boolean }) {
    const base: Prisma.Sql[] = [Prisma.sql`left(a.action, 6) = 'STOCK_'`];
    if (opts.productId) base.push(Prisma.sql`a.entity_id = ${opts.productId}`);
    const conds = [...base];
    if (opts.type) conds.push(Prisma.sql`a.action = ${'STOCK_' + opts.type}`);
    if (opts.from && !Number.isNaN(opts.from.getTime())) conds.push(Prisma.sql`a.created_at >= ${opts.from}`);
    const q = opts.q?.trim();
    if (q) {
      const pat = '%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
      conds.push(Prisma.sql`(a.details->>'productName' ILIKE ${pat} OR a.details->>'sku' ILIKE ${pat}
        OR a.details->>'referenceNo' ILIKE ${pat} OR a.details->>'reason' ILIKE ${pat} OR a.details->>'userName' ILIKE ${pat})`);
    }
    const where = Prisma.join(conds, ' AND ');
    const filtered = conds.length > base.length;
    const offset = (opts.page - 1) * opts.limit;
    const [rows, total, all] = await Promise.all([
      this.prisma.$queryRaw<{ id: string; action: string; entity_id: string | null; details: any; created_at: Date }[]>`
        SELECT a.id, a.action, a.entity_id, a.details, a.created_at FROM audit_logs a WHERE ${where}
        ORDER BY a.created_at DESC, a.id DESC LIMIT ${opts.limit} OFFSET ${offset}`,
      this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM audit_logs a WHERE ${where}`,
      // the second count of every movement only when asked (owner 2026-12-24: the tab no longer shows it)
      filtered && opts.withAllCount
        ? this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM audit_logs a WHERE ${Prisma.join(base, ' AND ')}`
        : Promise.resolve(null),
    ]);
    const totalN = Number(total[0]?.n ?? 0);
    return {
      data: rows.map((r) => toMovement({ id: r.id, action: r.action, entityId: r.entity_id, details: r.details, createdAt: r.created_at })),
      meta: { page: opts.page, limit: opts.limit, total: totalN, allCount: all ? Number(all[0]?.n ?? 0) : filtered ? null : totalN },
    };
  }
}

/** Audit log row (action STOCK_*) -> the stock movement the inventory screens show. */
function toMovement(log: { id: string; action: string; entityId: string | null; details: any; createdAt: Date }) {
  const details = (log.details as any) || {};
  return {
    id: log.id,
    productId: log.entityId,
    sku: details.sku || '-',
    productName: details.productName || 'สินค้า',
    unitName: details.unitName || 'ชิ้น',
    type: details.type || log.action.replace('STOCK_', ''),
    quantityChange: details.quantityChange || 0,
    previousStock: details.previousStock || 0,
    currentStock: details.currentStock || 0,
    referenceType: details.referenceType || 'ADJUST',
    referenceNo: details.referenceNo || '-',
    reason: details.reason || '-',
    userName: details.userName || 'ระบบ',
    createdAt: log.createdAt.toISOString(),
  };
}
