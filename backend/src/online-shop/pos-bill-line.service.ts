import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LineService, type LineMessage } from './line.service';
import { safeEqual, signValue } from './shop-session';
import { BILL_IMAGE_MAX_PICTURES, billForwardText, billShareText, closedBillDue, isBillShareMethod, type BillQrKind, type BillShareMethod } from '../../../shared/src/bill-share';

/** how long a sent picture stays loadable for LINE (older ones are removed when the next one is sent) */
export const BILL_IMAGE_KEEP_DAYS = 30;
const MAX_IMAGE = 8 * 1024 * 1024; // LINE allows 10 MB
const MAX_PREVIEW = 1024 * 1024; // LINE allows 1 MB
const ID = /^[0-9a-f-]{36}$/i;
const MAX_AMOUNT = 99_999_999;

/** data:image/jpeg|png;base64,... -> bytes of a real JPEG / PNG, or null */
export function imageFromDataUrl(dataUrl: unknown, max: number): Buffer | null {
  const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof dataUrl === 'string' ? dataUrl : '');
  if (!m || m[2].length > Math.ceil((max * 4) / 3) + 4) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > max) return null;
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const png = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return jpeg || png ? buf : null;
}

export const imageType = (b: Buffer) => (b[0] === 0x89 ? 'image/png' : 'image/jpeg');

/**
 * POS "ส่ง LINE" (docs/pos-bill-image.md): the picture of the bill goes to every LINE account linked to the bill's
 * member (ShopVisitor.customerId, linked from the online shop). The picture is drawn by the POS screen (it shows the
 * cart, which the server has not seen yet), stored here, and LINE loads it from the shop's public address through a
 * signed link (/api/public/shop/bill/<id>.jpg?s=...). Nothing is sold, stocked or numbered.
 * "ไลน์ร้าน" sends the same to the shop's own LINE group instead, for any bill.
 */
@Injectable()
export class PosBillLineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly line: LineService,
  ) {}

  /** who would receive it: the member's linked LINE accounts (test profiles never) */
  private async recipients(customerId: string) {
    const rows = await this.prisma.shopVisitor.findMany({ where: { customerId }, select: { lineUserId: true } });
    return rows.map((r) => r.lineUserId).filter((id) => !id.startsWith('dev-'));
  }

  /** for the POS button: is the member linked to LINE, and can the shop send pictures at all */
  async status(customerId: string) {
    if (!ID.test(customerId)) throw new BadRequestException('ไม่พบลูกค้า');
    const [to, c] = await Promise.all([this.recipients(customerId), this.line.config()]);
    return { linked: to.length, ready: !!c.messagingToken && /^https:\/\//.test(c.publicBaseUrl || '') };
  }

  /** for the "ไลน์ร้าน" button: the LINE group of the shop (ตั้งค่า > ร้านออนไลน์), or why it cannot be used */
  async shopStatus(): Promise<{ ready: boolean; groupName: string | null; reason: string | null }> {
    const g = await this.shopGroup();
    return 'reason' in g ? { ready: false, groupName: null, reason: g.reason } : { ready: true, groupName: g.name, reason: null };
  }

  private async shopGroup(): Promise<{ groupId: string; name: string | null } | { reason: string }> {
    const c = await this.line.config();
    if (!c.messagingToken) return { reason: 'ยังไม่ได้ตั้งค่า LINE Messaging API (ตั้งค่า > ร้านออนไลน์)' };
    if (!/^https:\/\//.test(c.publicBaseUrl || '')) return { reason: 'ยังไม่ได้ตั้งค่าที่อยู่เว็บร้านออนไลน์ (https) LINE จึงโหลดรูปบิลไม่ได้ (ตั้งค่า > ร้านออนไลน์)' };
    if (!c.staffGroupId) return { reason: 'ยังไม่ได้เลือกกลุ่ม LINE ของร้าน: เชิญบอทของร้านเข้ากลุ่ม แล้วเลือกกลุ่มที่ ตั้งค่า > ร้านออนไลน์' };
    const g = await this.prisma.lineGroup.findUnique({ where: { groupId: c.staffGroupId }, select: { name: true, leftAt: true } });
    if (g?.leftAt) return { reason: 'บอทของร้านออกจากกลุ่ม LINE แล้ว: เชิญเข้ากลุ่มใหม่ หรือเลือกกลุ่มอื่นที่ ตั้งค่า > ร้านออนไลน์' };
    return { groupId: c.staffGroupId, name: g?.name ?? null };
  }

  /**
   * body { target?: 'customer' | 'shop', customerId?, pictures: { image, preview }[], orderId?, payment?: { method, bankAccountId?, amount? } }
   * - customer (default): every LINE account linked to the member;
   * - shop: the shop's own LINE group, for any bill (walk-in, member without LINE); staff forward it to the customer;
   * - pictures: the lines (12 each), then the total with how to pay and its QR;
   * - the current cart: the amount is the POS's (the server has not seen the cart);
   * - a closed bill (orderId): the member must be the bill's; the amount is what is still owed on it (credit), or
   *   nothing: then it is sent as paid, whatever was asked.
   * The texts are written here from the stored account and the amount, never by the POS.
   */
  async send(
    body: { target?: unknown; customerId?: unknown; pictures?: unknown; orderId?: unknown; payment?: unknown },
    user: { id?: string } | undefined,
  ) {
    if (body?.target !== undefined && body.target !== 'customer' && body.target !== 'shop') throw new BadRequestException('ปลายทางไม่ถูกต้อง');
    const toShop = body?.target === 'shop';
    const asked = typeof body?.customerId === 'string' ? body.customerId : '';
    if (asked ? !ID.test(asked) : !toShop) throw new BadRequestException('เลือกลูกค้าสมาชิกก่อนส่ง LINE');
    const pics = Array.isArray(body?.pictures) ? body.pictures : [];
    if (!pics.length) throw new BadRequestException('รูปบิลไม่ถูกต้อง กรุณารีเฟรชหน้าจอ (F5) แล้วลองใหม่');
    if (pics.length > BILL_IMAGE_MAX_PICTURES) throw new BadRequestException('บิลนี้มีรายการมากเกินไป ส่งเป็นรูปไม่ได้');
    const pictures = pics.map((p: { image?: unknown; preview?: unknown } | null) => ({ image: imageFromDataUrl(p?.image, MAX_IMAGE), preview: imageFromDataUrl(p?.preview, MAX_PREVIEW) }));
    if (pictures.some((p) => !p.image || !p.preview)) throw new BadRequestException('รูปบิลไม่ถูกต้อง กรุณาลองใหม่');

    const pay = await this.payment(body, asked || null, toShop);
    const customerId = pay.orderNumber ? pay.customerId : asked || null;
    const customer = customerId ? await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true, phone: true } }) : null;
    if (customerId && !customer) throw new NotFoundException('ไม่พบลูกค้า');

    const c = await this.line.config();
    let to: string[];
    if (toShop) {
      const g = await this.shopGroup();
      if ('reason' in g) throw new BadRequestException(g.reason);
      to = [g.groupId];
    } else {
      if (!c.messagingToken) throw new BadRequestException('ยังไม่ได้ตั้งค่า LINE Messaging API (ตั้งค่า > ร้านออนไลน์)');
      if (!/^https:\/\//.test(c.publicBaseUrl || '')) throw new BadRequestException('ยังไม่ได้ตั้งค่าที่อยู่เว็บร้านออนไลน์ (https) LINE จึงโหลดรูปบิลไม่ได้ (ตั้งค่า > ร้านออนไลน์)');
      to = await this.recipients(customerId!);
      if (!to.length) throw new BadRequestException(`${customer!.name} ยังไม่ได้เชื่อม LINE กับร้าน (ให้ลูกค้าเปิดร้านออนไลน์ใน LINE แล้วผูกเบอร์สมาชิกก่อน)`);
    }
    const base = c.publicBaseUrl!.replace(/\/+$/, '');

    await this.prisma.posBillImage.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - BILL_IMAGE_KEEP_DAYS * 86400_000) } } });
    const imageIds: string[] = [];
    const images: LineMessage[] = [];
    for (const p of pictures) {
      const row = await this.prisma.posBillImage.create({
        data: { customerId, image: new Uint8Array(p.image!), preview: new Uint8Array(p.preview!), createdById: user?.id || null },
        select: { id: true },
      });
      const sig = signValue(`bill|${row.id}`);
      imageIds.push(row.id);
      images.push({ type: 'image', originalContentUrl: `${base}/api/public/shop/bill/${row.id}.jpg?s=${sig}`, previewImageUrl: `${base}/api/public/shop/bill/${row.id}-p.jpg?s=${sig}` });
    }
    const storeName = (await this.prisma.storeSettings.findFirst({ select: { storeName: true } }))?.storeName || 'ร้าน';
    const text = billShareText({
      customerName: customer?.name,
      storeName,
      orderNumber: pay.orderNumber,
      method: pay.method,
      amount: pay.amount,
      paidSoFar: pay.paidSoFar,
      closed: !!pay.orderNumber,
      bank: pay.bank,
      qr: pay.qrKind,
    });
    const messages: LineMessage[] = [{ type: 'text', text }, ...images];
    if (toShop) {
      const by = user?.id ? await this.prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true, username: true } }) : null;
      messages.unshift({ type: 'text', text: billForwardText({ customerName: customer?.name, phone: customer?.phone, orderNumber: pay.orderNumber, sentBy: by?.fullName || by?.username }) });
    }
    const results: { ok: boolean; text: string }[] = [];
    for (const id of to) results.push(await this.line.pushAll(id, messages));
    const sent = results.filter((r) => r.ok).length;
    await this.prisma.auditLog.create({
      data: {
        userId: user?.id || null,
        action: 'LINE_SEND_BILL_IMAGE',
        entity: customerId ? 'Customer' : 'PosBillImage',
        entityId: customerId ?? imageIds[0],
        details: {
          target: toShop ? 'shop' : 'customer',
          imageIds,
          orderNumber: pay.orderNumber,
          method: pay.method,
          amount: pay.amount ?? null,
          bankAccountId: pay.bankAccountId,
          recipients: to.length,
          sent,
        },
      },
    });
    return { sent, recipients: to.length, message: sent ? null : results[0]?.text || 'ส่ง LINE ไม่สำเร็จ' };
  }

  /** the payment asked for (see send) */
  private async payment(body: { orderId?: unknown; payment?: unknown }, customerId: string | null, toShop: boolean) {
    const p = (body?.payment && typeof body.payment === 'object' ? body.payment : null) as { method?: unknown; bankAccountId?: unknown; amount?: unknown } | null;
    if (p && !isBillShareMethod(p.method)) throw new BadRequestException('วิธีชำระเงินไม่ถูกต้อง');
    let method: BillShareMethod | null = p ? (p.method as BillShareMethod) : null;
    let amount: number | undefined;
    let paidSoFar: number | undefined;
    let orderNumber: string | null = null;
    let orderCustomerId: string | null = null;

    if (body?.orderId !== undefined && body?.orderId !== null) {
      const orderId = typeof body.orderId === 'string' ? body.orderId : '';
      if (!ID.test(orderId)) throw new BadRequestException('ไม่พบบิล');
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: { orderNumber: true, customerId: true, status: true, totalAmount: true, debt: { select: { remainingAmount: true } } },
      });
      if (!order) throw new NotFoundException('ไม่พบบิล');
      if (toShop ? customerId && order.customerId !== customerId : order.customerId !== customerId) throw new BadRequestException('บิลนี้ไม่ใช่ของลูกค้าคนนี้');
      if (order.status !== 'COMPLETED') throw new BadRequestException('บิลนี้ถูกยกเลิก / คืนเงินแล้ว ส่ง LINE ไม่ได้');
      orderNumber = order.orderNumber;
      orderCustomerId = order.customerId;
      const owed = closedBillDue(order);
      if (owed.due > 0) {
        if (method === 'PAID') throw new BadRequestException('บิลนี้ยังมียอดค้างชำระ เลือกวิธีชำระก่อนส่ง');
        amount = owed.due;
        paidSoFar = owed.paid;
      } else {
        method = 'PAID'; // nothing left to pay: the picture goes as paid
      }
    } else if (method) {
      if (method === 'PAID') throw new BadRequestException('บิลที่ยังไม่ปิดต้องเลือกเก็บเงินปลายทางหรือโอนเงิน');
      const n = Number(p?.amount);
      if (!Number.isFinite(n) || n <= 0 || n > MAX_AMOUNT) throw new BadRequestException('ยอดเงินไม่ถูกต้อง');
      amount = Math.round(n * 100) / 100;
    }

    let bank: { bankName: string; accountNumber: string; accountName: string; promptpayType: string | null; promptpayId: string | null; qrCodeUrl: string | null } | null = null;
    let bankAccountId: string | null = null;
    if (method === 'TRANSFER') {
      bankAccountId = typeof p?.bankAccountId === 'string' && ID.test(p.bankAccountId) ? p.bankAccountId : null;
      bank = bankAccountId
        ? await this.prisma.bankAccount.findUnique({
            where: { id: bankAccountId },
            select: { bankName: true, accountNumber: true, accountName: true, promptpayType: true, promptpayId: true, qrCodeUrl: true },
          })
        : null;
      if (!bank) throw new BadRequestException('เลือกบัญชีที่จะให้ลูกค้าโอนเข้า');
    }
    const qrKind: BillQrKind = bank && bank.promptpayType && bank.promptpayId ? 'promptpay' : bank?.qrCodeUrl ? 'image' : 'none';
    return { method, amount, paidSoFar, orderNumber, customerId: orderCustomerId, bank, bankAccountId, qrKind };
  }

  /** public: the picture for LINE (signed link only) */
  async picture(file: string, sig: string): Promise<{ contentType: string; body: Buffer } | null> {
    const m = /^([0-9a-f-]{36})(-p)?\.jpg$/i.exec(String(file || ''));
    if (!m || typeof sig !== 'string' || !sig || !safeEqual(sig, signValue(`bill|${m[1]}`))) return null;
    const row = await this.prisma.posBillImage.findUnique({ where: { id: m[1] }, select: { image: true, preview: true } });
    const body = row ? Buffer.from(m[2] ? row.preview : row.image) : null;
    return body ? { contentType: imageType(body), body } : null;
  }
}
