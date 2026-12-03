import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { businessTransaction } from '../prisma/business-transaction';
import { InventoryService } from '../inventory/inventory.service';
import { nextDocNumber } from '../common/doc-number';
import { assertQtyAllowed, decimalQtyAllowed, hasMax2Decimals, mulQty } from '../common/qty';
import { claimStockAdjust, CLAIM_STOCK_ADJUST_KINDS, type ClaimStockAdjustKind } from '../../../shared/src/claim-stock';
import { ClaimScreensService } from './claim-screens.service';
import { resolveProductSupplier, resolveSuppliers, UNKNOWN_SUPPLIER_ID, UNKNOWN_SUPPLIER_NAME } from './claim-supplier';

export interface StockActor {
  id?: string;
  username?: string;
  fullName?: string | null;
}

const MAX_QTY = 1_000_000;

/**
 * Manual changes of the defective (claim) stock - docs/claim-stock-supplier-and-adjust.md.
 * The defective stock of a product + supplier = its in-stock claims + its adjustments not yet on a return note
 * (ClaimScreensService). An adjustment is a row of claim_stock_adjustments with a signed base-unit quantity:
 *   ADD  (+qty)  optionally moved out of the normal stock (FIFO, same rule as a normal SUB adjustment: refused when
 *                the normal stock is not enough), the movement names the adjustment (referenceType CLAIM_STOCK);
 *   SUB  (-qty)  refused when it would take the product + supplier below 0;
 *   SET  (count) the difference to the counted number (never below 0).
 * Serialized per product (advisory lock) so two adjustments cannot both pass the "not below 0" check.
 */
@Injectable()
export class ClaimStockAdjustService {
  constructor(
    private prisma: PrismaService,
    private screens: ClaimScreensService,
    private inventory: InventoryService,
  ) {}

  private actorName(actor?: StockActor | null) {
    return actor?.fullName || actor?.username || 'ผู้ดูแลระบบ';
  }

  /** factor of the chosen packaging unit (1 = base unit); must be one of the product's unit factors */
  private async unitOf(tx: any, product: any, raw: unknown): Promise<{ factor: number; unitName: string }> {
    const factor = raw === undefined || raw === null || raw === '' ? 1 : Number(raw);
    if (!Number.isSafeInteger(factor) || factor <= 0) throw new BadRequestException('หน่วยสินค้าไม่ถูกต้อง');
    const units = await tx.productPackagingUnit.findMany({ where: { productId: product.id }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
    let cumulative = 1;
    const options = [{ factor: 1, unitName: product.unit || 'ชิ้น' }];
    for (const u of units) {
      cumulative *= u.qtyPerPrev;
      options.push({ factor: cumulative, unitName: u.name });
    }
    const hit = options.find((o) => o.factor === factor);
    if (!hit) throw new BadRequestException('หน่วยไม่ตรงกับข้อมูลสินค้า');
    return hit;
  }

  /**
   * The adjust dialog's starting point: the product's resolved supplier and its defective stock per supplier
   * (base units, not yet on a return note). supplierId 'UNKNOWN' = rows without a supplier.
   */
  async current(productId: string) {
    const product = await this.prisma.product.findUnique({ where: { id: productId }, select: { id: true, unit: true } });
    if (!product) throw new NotFoundException('ไม่พบสินค้า');
    const [resolved, map] = await Promise.all([
      resolveProductSupplier(this.prisma, product.id),
      this.screens.inStockBySupplier(this.prisma, product.id),
    ]);
    return {
      productId: product.id,
      baseUnitName: product.unit || 'ชิ้น',
      supplierId: resolved.supplierId,
      supplierName: resolved.supplierName,
      bySupplier: [...map.entries()].map(([supplierId, quantity]) => ({ supplierId, quantity })),
    };
  }

  async adjust(dto: any, actor?: StockActor | null) {
    if (!dto || typeof dto !== 'object' || Array.isArray(dto)) throw new BadRequestException('ข้อมูลการปรับสต๊อกของเสียไม่ถูกต้อง');
    if (typeof dto.productId !== 'string' || !dto.productId.trim() || dto.productId.length > 200) throw new BadRequestException('กรุณาเลือกสินค้า');
    const kind = String(dto.kind ?? dto.type ?? '').toUpperCase() as ClaimStockAdjustKind;
    if (!(CLAIM_STOCK_ADJUST_KINDS as readonly string[]).includes(kind)) throw new BadRequestException('ประเภทการปรับต้องเป็น ปรับเพิ่ม / ปรับลด / ตั้งยอดตามตรวจนับ');
    const qty = typeof dto.quantity === 'number' ? dto.quantity : typeof dto.quantity === 'string' && dto.quantity.trim() !== '' ? Number(dto.quantity) : NaN;
    if (!Number.isFinite(qty) || !hasMax2Decimals(qty) || qty < 0 || qty > MAX_QTY) throw new BadRequestException('จำนวนต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป (ทศนิยมไม่เกิน 2 ตำแหน่ง)');
    if (kind !== 'SET' && qty <= 0) throw new BadRequestException(kind === 'ADD' ? 'จำนวนปรับเพิ่มต้องมากกว่า 0' : 'จำนวนปรับลดต้องมากกว่า 0');
    const reason = typeof dto.reason === 'string' ? dto.reason.trim() : '';
    if (!reason) throw new BadRequestException('กรุณาระบุเหตุผลการปรับสต๊อกของเสีย');
    if (reason.length > 300) throw new BadRequestException('เหตุผลยาวเกิน 300 ตัวอักษร');
    if (dto.supplierId !== undefined && dto.supplierId !== null && typeof dto.supplierId !== 'string') throw new BadRequestException('ผู้จำหน่ายไม่ถูกต้อง');
    const deduct = kind === 'ADD' && dto.deductFromStock === true;
    const userName = this.actorName(actor);

    return businessTransaction(this.prisma, async (tx) => {
      const product = await tx.product.findFirst({ where: { OR: [{ id: dto.productId }, { sku: dto.productId }] } });
      if (!product) throw new NotFoundException('ไม่พบสินค้า');
      assertQtyAllowed(qty, await decimalQtyAllowed(tx));
      const unit = await this.unitOf(tx, product, dto.unitFactor);
      const baseQty = mulQty(qty, unit.factor);
      if (!(baseQty <= 1_000_000_000)) throw new BadRequestException('จำนวนมากเกินไป');

      // supplier: the one chosen (a real supplier), else the product's (claim-supplier.ts); stored NULL when unknown
      let supplier: { id: string; name: string } | null = null;
      const wanted = typeof dto.supplierId === 'string' ? dto.supplierId.trim() : '';
      if (wanted && wanted !== UNKNOWN_SUPPLIER_ID) {
        supplier = await tx.supplier.findUnique({ where: { id: wanted }, select: { id: true, name: true } });
        if (!supplier) throw new BadRequestException('ไม่พบผู้จำหน่ายที่เลือก');
      } else {
        const r = await resolveProductSupplier(tx, product.id);
        supplier = r.known ? { id: r.supplierId, name: r.supplierName } : null;
      }
      const supKey = supplier?.id ?? UNKNOWN_SUPPLIER_ID;

      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${'claim-stock:' + product.id}))`);
      const current = (await this.screens.inStockBySupplier(tx, product.id)).get(supKey) || 0;
      const step = claimStockAdjust(kind, current, baseQty, product.unit || 'ชิ้น');
      if (step.error) throw new BadRequestException(step.error);
      const delta = step.delta;
      const after = step.after;
      const adjustNumber = await nextDocNumber(tx, 'DEFECT_ADJUST', {
        taken: async (n) => !!(await tx.claimStockAdjustment.findUnique({ where: { adjustNumber: n }, select: { id: true } })),
      });

      let unitCost = 0;
      let movedCost: number | undefined;
      if (deduct) {
        // out of the normal stock: the normal SUB adjustment (FIFO, refused when the stock is not enough)
        const moved = await this.inventory.adjustStock({
          productId: product.id, type: 'SUB', amount: baseQty,
          reason: `ย้ายเข้าสต๊อกของเสีย ${adjustNumber}: ${reason}`,
          userId: actor?.id, userName, referenceType: 'CLAIM_STOCK', referenceNo: adjustNumber,
        }, tx);
        movedCost = Math.abs(Number(moved.costValue) || 0);
        unitCost = baseQty > 0 ? Math.round((movedCost / baseQty) * 10000) / 10000 : 0;
      } else {
        const typed = Number(product.costPrice) || 0;
        if (typed > 0) unitCost = typed;
        else {
          const entry = await tx.productSupplier.findFirst({
            where: { productId: product.id, ...(supplier ? { supplierId: supplier.id } : {}), unitCost: { gt: 0 } },
            orderBy: [{ isPreferred: 'desc' }, { createdAt: 'asc' }],
          });
          unitCost = Number(entry?.unitCost) || 0;
        }
      }

      const row = await tx.claimStockAdjustment.create({
        data: {
          adjustNumber, productId: product.id, supplierId: supplier?.id ?? null, kind,
          quantity: delta, previousQuantity: current, newQuantity: after,
          enteredQuantity: qty, unitName: unit.unitName, unitFactor: unit.factor, unitCost,
          reason, deductedFromStock: deduct, userId: actor?.id ?? null, userName,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actor?.id ?? null, action: 'CLAIM_STOCK_ADJUST', entity: 'ClaimStockAdjustment', entityId: row.id,
          details: {
            adjustNumber, productId: product.id, sku: product.sku, productName: product.name, kind,
            quantityChange: delta, previousQuantity: current, newQuantity: after,
            enteredQuantity: qty, unitName: unit.unitName, unitFactor: unit.factor,
            supplierId: supplier?.id ?? null, supplierName: supplier?.name ?? UNKNOWN_SUPPLIER_NAME,
            deductedFromStock: deduct, ...(movedCost !== undefined ? { movedCost } : {}), reason, userName,
          },
        },
      });
      return this.toHistoryRow({ ...row, product, supplierName: supplier?.name ?? UNKNOWN_SUPPLIER_NAME, supplierIdResolved: supKey });
    });
  }

  private toHistoryRow(r: any) {
    return {
      id: r.id,
      adjustNumber: r.adjustNumber,
      createdAt: r.createdAt,
      productId: r.productId,
      productName: r.product?.name,
      sku: r.product?.sku,
      kind: r.kind,
      quantity: Number(r.quantity),
      previousQuantity: Number(r.previousQuantity),
      newQuantity: Number(r.newQuantity),
      enteredQuantity: Number(r.enteredQuantity),
      unitName: r.unitName,
      unitFactor: r.unitFactor,
      baseUnitName: r.product?.unit || 'ชิ้น',
      supplierId: r.supplierIdResolved,
      supplierName: r.supplierName,
      reason: r.reason,
      deductedFromStock: r.deductedFromStock,
      returnDocId: r.returnDocId ?? null,
      userName: r.userName || 'ระบบ',
    };
  }

  /** GET /claims/claim-stock/adjustments: the adjustment history, newest first, paged; ?productId&search. */
  async history(q: { page: number; limit: number; productId?: string; search?: string }) {
    const where: Prisma.ClaimStockAdjustmentWhereInput = {};
    if (q.productId) where.productId = q.productId;
    const s = (q.search || '').trim();
    if (s) {
      where.OR = [
        { adjustNumber: { contains: s, mode: 'insensitive' } },
        { reason: { contains: s, mode: 'insensitive' } },
        { userName: { contains: s, mode: 'insensitive' } },
        { product: { name: { contains: s, mode: 'insensitive' } } },
        { product: { sku: { contains: s, mode: 'insensitive' } } },
      ];
    }
    const [rows, total] = await Promise.all([
      this.prisma.claimStockAdjustment.findMany({
        where, include: { product: { select: { name: true, sku: true, unit: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.limit, take: q.limit,
      }),
      this.prisma.claimStockAdjustment.count({ where }),
    ]);
    const sup = await resolveSuppliers(this.prisma, rows.map((r) => ({ key: r.id, productId: r.productId, ownSupplierId: r.supplierId })));
    return {
      data: rows.map((r) => this.toHistoryRow({ ...r, supplierIdResolved: sup.get(r.id)?.supplierId ?? UNKNOWN_SUPPLIER_ID, supplierName: sup.get(r.id)?.supplierName ?? UNKNOWN_SUPPLIER_NAME })),
      meta: { total, page: q.page, limit: q.limit },
    };
  }

  /**
   * PATCH /claims/claim-stock/supplier: give one product row of the claim-stock page (product + SKU + resolved
   * supplier) another supplier. Every claim / adjustment of the row that is not on a return note moves; a claim
   * gets a CLAIM_META entry (the claim's own supplier from now on), an adjustment its supplier_id. Audited.
   */
  async changeSupplier(dto: any, actor?: StockActor | null) {
    if (!dto || typeof dto !== 'object') throw new BadRequestException('ข้อมูลไม่ถูกต้อง');
    for (const k of ['productId', 'fromSupplierId', 'supplierId']) {
      if (typeof dto[k] !== 'string' || !dto[k] || dto[k].length > 200) throw new BadRequestException(k === 'supplierId' ? 'กรุณาเลือกผู้จำหน่าย' : `${k} ไม่ถูกต้อง`);
    }
    if (dto.sku !== undefined && (typeof dto.sku !== 'string' || dto.sku.length > 200)) throw new BadRequestException('sku ไม่ถูกต้อง');
    return businessTransaction(this.prisma, async (tx) => {
      const target = await tx.supplier.findUnique({ where: { id: dto.supplierId }, select: { id: true, name: true } });
      if (!target) throw new BadRequestException('ไม่พบผู้จำหน่ายที่เลือก');
      const product = await tx.product.findUnique({ where: { id: dto.productId }, select: { id: true, sku: true, name: true } });
      if (!product) throw new NotFoundException('ไม่พบสินค้า');
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${'claim-stock:' + product.id}))`);
      const rows: { claim_id: string; claim_key: string; is_adj: boolean }[] = await tx.$queryRaw(Prisma.sql`
        WITH ${this.screens.stockEnriched(null, Prisma.sql`r.product_id = ${product.id}`)}
        SELECT s.claim_id, s.claim_key, s.is_adj FROM s
         WHERE s.e_sup_id = ${dto.fromSupplierId} AND NOT s.has_return_doc
           AND (${dto.sku === undefined} OR s.sku = ${dto.sku ?? ''})`);
      if (!rows.length) throw new BadRequestException('ไม่พบรายการของเสียที่ยังไม่ส่งคืนของผู้จำหน่ายนี้');
      const claimIds = rows.filter((r) => !r.is_adj).map((r) => r.claim_id);
      const adjIds = rows.filter((r) => r.is_adj).map((r) => r.claim_id);
      if (dto.fromSupplierId !== target.id) {
        // the claim's CLAIM_META (its newest entry, as supplier returns / claim updates write it) names the supplier
        for (const id of claimIds) {
          const meta = await tx.auditLog.findFirst({ where: { entity: 'CustomerClaim', entityId: id, action: 'CLAIM_META' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
          const details = { ...((meta?.details as any) || {}), supplierId: target.id, supplierName: target.name };
          if (meta) await tx.auditLog.update({ where: { id: meta.id }, data: { details } });
          else await tx.auditLog.create({ data: { userId: actor?.id ?? null, action: 'CLAIM_META', entity: 'CustomerClaim', entityId: id, details } });
        }
        if (claimIds.length) await tx.customerClaim.updateMany({ where: { id: { in: claimIds } }, data: { supplierId: target.id } });
        if (adjIds.length) await tx.claimStockAdjustment.updateMany({ where: { id: { in: adjIds } }, data: { supplierId: target.id } });
        await tx.auditLog.create({
          data: {
            userId: actor?.id ?? null, action: 'CLAIM_STOCK_SUPPLIER', entity: 'Product', entityId: product.id,
            details: {
              productId: product.id, sku: product.sku, productName: product.name, fromSupplierId: dto.fromSupplierId,
              supplierId: target.id, supplierName: target.name, claims: rows.filter((r) => !r.is_adj).map((r) => r.claim_key),
              adjustments: rows.filter((r) => r.is_adj).map((r) => r.claim_key), userName: this.actorName(actor),
            },
          },
        });
      }
      return { moved: rows.length, claims: claimIds.length, adjustments: adjIds.length, supplierId: target.id, supplierName: target.name };
    });
  }
}
