import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OnlineShopService } from '../online-shop/online-shop.service';
import type { StaffUser } from '../online-shop/online-order-claim';
import { nextDocNumber } from '../common/doc-number';
import { onlineLineDiscount, onlineLineTotal, onlineOrderTotals } from '../../../shared/src/online-shop';
import { bangkokDayStart, DATE_ONLY, DAY_MS } from '../../../shared/src/bangkok-date';
import { round2 } from '../../../shared/src/money';

export type QuotationStatus = 'OPEN' | 'CONVERTED' | 'CANCELLED';
const STATUSES: QuotationStatus[] = ['OPEN', 'CONVERTED', 'CANCELLED'];
const money = (v: unknown) => round2(Number(v) || 0);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const DETAIL = {
  items: { orderBy: { sortOrder: 'asc' as const }, include: { product: { select: { sku: true, isActive: true } } } },
  customer: { select: { id: true, name: true, phone: true, address: true, profile: true } },
  createdBy: { select: { id: true, fullName: true, username: true } },
  order: { select: { id: true, orderNo: true, status: true } },
} satisfies Prisma.QuotationInclude;

/**
 * ใบเสนอราคา (owner 2026-12-11: "เอกสารใบเสนอราคา ที่สามารถเปลี่ยนเป็นบิลสั่งของของลูกค้าได้เลย โดยเอกสารนี้จะทำจาก
 * ระบบหลังบ้าน"). A quotation is priced like a back-office order (OnlineShopService.staffLines: typed price or the
 * unit's price at the customer's level) and never touches stock. "เปลี่ยนเป็นบิลสั่งของ" makes one back-office order
 * (OnlineOrder source BACKOFFICE) at the quoted prices; the quotation is then CONVERTED and read only.
 * docs/quotations-and-picking-check.md
 */
@Injectable()
export class QuotationsService {
  constructor(private readonly prisma: PrismaService, private readonly shop: OnlineShopService) {}

  async list(q: any) {
    const page = Math.max(1, Math.floor(Number(q?.page) || 1));
    const limit = Math.max(1, Math.min(100, Math.floor(Number(q?.limit) || 30)));
    const where: Prisma.QuotationWhereInput = {};
    const status = String(q?.status || 'OPEN');
    if (status !== 'all') {
      if (!STATUSES.includes(status as QuotationStatus)) throw new BadRequestException('สถานะไม่ถูกต้อง');
      where.status = status;
    }
    const search = text(q?.search, 60);
    if (search) {
      where.OR = [
        { quotationNo: { contains: search, mode: 'insensitive' } },
        { contactName: { contains: search, mode: 'insensitive' } },
        { contactPhone: { contains: search.replace(/\D/g, '') || search } },
        { customer: { name: { contains: search, mode: 'insensitive' } } },
      ];
    }
    const [rows, total] = await Promise.all([
      this.prisma.quotation.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit,
        include: { customer: { select: { id: true, name: true } }, order: { select: { id: true, orderNo: true, status: true } }, _count: { select: { items: true } } },
      }),
      this.prisma.quotation.count({ where }),
    ]);
    return {
      data: rows.map((r) => ({
        id: r.id, quotationNo: r.quotationNo, status: r.status, contactName: r.contactName, contactPhone: r.contactPhone, customer: r.customer,
        itemCount: r._count.items, totalAmount: money(r.totalAmount), validUntil: r.validUntil, createdAt: r.createdAt, order: r.order,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async detail(id: string) {
    const r = await this.prisma.quotation.findUnique({ where: { id }, include: DETAIL });
    if (!r) throw new NotFoundException('ไม่พบใบเสนอราคา');
    const p: any = r.customer?.profile || {};
    return {
      id: r.id, quotationNo: r.quotationNo, status: r.status as QuotationStatus, priceLevel: r.priceLevel, fulfillment: r.fulfillment,
      contactName: r.contactName, contactPhone: r.contactPhone, address: r.address, note: r.note, validUntil: r.validUntil,
      subtotal: money(r.subtotal), deliveryFee: money(r.deliveryFee), totalAmount: money(r.totalAmount),
      createdAt: r.createdAt, updatedAt: r.updatedAt, convertedAt: r.convertedAt, cancelledAt: r.cancelledAt,
      createdBy: r.createdBy ? { id: r.createdBy.id, name: r.createdBy.fullName || r.createdBy.username } : null,
      customer: r.customer ? { id: r.customer.id, name: r.customer.name, phone: r.customer.phone, address: r.customer.address, priceLevel: Number(p.priceLevel) || 1, taxId: p.taxId || null } : null,
      order: r.order,
      items: r.items.map((i) => ({
        id: i.id, productId: i.productId, sku: i.product?.sku || i.sku, name: i.productName, unitId: i.unitId, unitName: i.unitName, factor: i.factor,
        quantity: Number(i.quantity), unitPrice: money(i.unitPrice), discountType: i.discountType, discountValue: i.discountValue === null ? null : money(i.discountValue), discount: onlineLineDiscount({ quantity: Number(i.quantity), unitPrice: Number(i.unitPrice), discountType: i.discountType, discountValue: i.discountValue === null ? null : Number(i.discountValue) }), total: money(i.total), active: i.product ? i.product.isActive : false,
      })),
    };
  }

  /** body: customerId?, priceLevel?, contactName, contactPhone?, address?, fulfillment, deliveryFee, note?, validUntil (YYYY-MM-DD | null), items */
  private async values(db: Prisma.TransactionClient, body: any) {
    const input = await this.shop.backofficeInput(db, body);
    const lines = await this.shop.staffLines(db, body?.items, input.level);
    const skus = new Map((await db.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } }, select: { id: true, sku: true } })).map((p) => [p.id, p.sku]));
    const totals = onlineOrderTotals(lines, input.fee);
    let validUntil: Date | null = null;
    if (body?.validUntil) {
      const v = String(body.validUntil);
      if (!DATE_ONLY.test(v)) throw new BadRequestException('วันที่ยืนราคาไม่ถูกต้อง');
      validUntil = new Date(bangkokDayStart(v) + DAY_MS - 1); // the end of that Bangkok day
    }
    return {
      data: {
        customerId: input.customerId, priceLevel: input.level, fulfillment: input.fulfillment, contactName: input.contactName,
        contactPhone: input.contactPhone, address: input.address, note: input.note, validUntil,
        subtotal: totals.subtotal, deliveryFee: totals.deliveryFee ?? 0, totalAmount: totals.total,
      },
      // quotation lines keep no colour / pattern picks (docs/product-variant-options.md)
      items: lines.map(({ variantPicks: _picks, note: _note, ...l }, i) => ({ ...l, sku: skus.get(l.productId) || '', total: onlineLineTotal(l), sortOrder: i })),
    };
  }

  async create(body: any, user: StaffUser) {
    const id = await this.prisma.$transaction(async (tx) => {
      const v = await this.values(tx, body);
      const quotationNo = await nextDocNumber(tx, 'QUOTATION');
      const q = await tx.quotation.create({ data: { ...v.data, quotationNo, createdById: user?.id || null, items: { create: v.items } }, select: { id: true } });
      return q.id;
    }, { timeout: 15000 });
    return this.detail(id);
  }

  private async openOne(tx: Prisma.TransactionClient, id: string) {
    const rows = await tx.$queryRaw<{ status: string; quotation_no: string }[]>`SELECT status, quotation_no FROM quotations WHERE id = ${id} FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('ไม่พบใบเสนอราคา');
    if (rows[0].status === 'CONVERTED') throw new BadRequestException(`ใบเสนอราคา ${rows[0].quotation_no} เปลี่ยนเป็นบิลสั่งของแล้ว แก้ไขไม่ได้`);
    if (rows[0].status === 'CANCELLED') throw new BadRequestException(`ใบเสนอราคา ${rows[0].quotation_no} ยกเลิกแล้ว`);
  }

  async update(id: string, body: any) {
    await this.prisma.$transaction(async (tx) => {
      await this.openOne(tx, id);
      const v = await this.values(tx, body);
      await tx.quotationItem.deleteMany({ where: { quotationId: id } });
      await tx.quotation.update({ where: { id }, data: { ...v.data, items: { create: v.items } } });
    }, { timeout: 15000 });
    return this.detail(id);
  }

  async cancel(id: string, user: StaffUser) {
    await this.prisma.$transaction(async (tx) => {
      await this.openOne(tx, id);
      const q = await tx.quotation.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date() }, select: { quotationNo: true } });
      await tx.auditLog.create({ data: { userId: user?.id || null, action: 'QUOTATION_CANCEL', entity: 'Quotation', entityId: id, details: { quotationNo: q.quotationNo } } });
    });
    return this.detail(id);
  }

  /**
   * "เปลี่ยนเป็นบิลสั่งของ": one back-office order with the quotation's customer, delivery and lines at the quoted
   * prices (the quotation is the agreed price). A line whose product was deleted or closed stops it with a message.
   */
  async convert(id: string, user: StaffUser) {
    const orderId = await this.prisma.$transaction(async (tx) => {
      await this.openOne(tx, id);
      const q = await tx.quotation.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { sortOrder: 'asc' }, include: { product: { select: { isActive: true } } } } } });
      const gone = q.items.find((i) => !i.productId || !i.product?.isActive);
      if (gone) throw new BadRequestException(`"${gone.productName}" ปิดขายหรือถูกลบแล้ว กรุณาแก้ไขใบเสนอราคาก่อน`);
      if (!q.items.length) throw new BadRequestException('ใบเสนอราคาไม่มีสินค้า');
      const order = await this.shop.createBackofficeOrder(tx, {
        customerId: q.customerId, priceLevel: q.priceLevel, contactName: q.contactName, contactPhone: q.contactPhone, address: q.address,
        fulfillment: q.fulfillment, deliveryFee: money(q.deliveryFee), note: [q.note, `จากใบเสนอราคา ${q.quotationNo}`].filter(Boolean).join(' · '),
        items: q.items.map((i) => ({ productId: i.productId, unitId: i.unitId, quantity: Number(i.quantity), unitPrice: money(i.unitPrice), discountType: i.discountType, discountValue: i.discountValue === null ? null : money(i.discountValue) })),
      }, user, { quotationId: id });
      await tx.quotation.update({ where: { id }, data: { status: 'CONVERTED', convertedAt: new Date() } });
      await tx.auditLog.create({ data: { userId: user?.id || null, action: 'QUOTATION_CONVERT', entity: 'Quotation', entityId: id, details: { quotationNo: q.quotationNo, orderNo: order.orderNo, orderId: order.id } } });
      return order.id;
    }, { timeout: 15000 });
    return { quotation: await this.detail(id), order: await this.shop.detail(orderId) };
  }
}
