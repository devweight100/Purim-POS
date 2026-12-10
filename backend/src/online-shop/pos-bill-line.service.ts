import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LineService } from './line.service';
import { safeEqual, signValue } from './shop-session';
import { billShareText, closedBillDue, isBillShareMethod, type BillQrKind, type BillShareMethod } from '../../../shared/src/bill-share';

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

  /**
   * body { customerId, image, preview, orderId?, payment?: { method, bankAccountId?, amount? }, qr?, qrPreview? }
   * - the current cart: the amount is the POS's (the server has not seen the cart);
   * - a closed bill (orderId): the bill must be the member's; the amount is what is still owed on it (credit), or
   *   nothing: then it is sent as paid, whatever was asked;
   * - TRANSFER: the shop's bank account; its QR picture (drawn by the POS) is sent after the bill picture.
   * The text is written here from the stored account and the amount, never by the POS.
   */
  async send(
    body: { customerId?: unknown; image?: unknown; preview?: unknown; orderId?: unknown; payment?: unknown; qr?: unknown; qrPreview?: unknown },
    user: { id?: string } | undefined,
  ) {
    const customerId = typeof body?.customerId === 'string' ? body.customerId : '';
    if (!ID.test(customerId)) throw new BadRequestException('เลือกลูกค้าสมาชิกก่อนส่ง LINE');
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true } });
    if (!customer) throw new NotFoundException('ไม่พบลูกค้า');
    const image = imageFromDataUrl(body?.image, MAX_IMAGE);
    const preview = imageFromDataUrl(body?.preview, MAX_PREVIEW);
    if (!image || !preview) throw new BadRequestException('รูปบิลไม่ถูกต้อง กรุณาลองใหม่');

    const pay = await this.payment(body, customerId);
    let qr: { image: Buffer; preview: Buffer } | null = null;
    if (body?.qr !== undefined && body?.qr !== null) {
      if (pay.method !== 'TRANSFER') throw new BadRequestException('ส่งรูป QR ได้เฉพาะการโอนเงิน');
      const qi = imageFromDataUrl(body.qr, MAX_IMAGE);
      const qp = imageFromDataUrl(body.qrPreview, MAX_PREVIEW);
      if (!qi || !qp) throw new BadRequestException('รูป QR ไม่ถูกต้อง กรุณาลองใหม่');
      qr = { image: qi, preview: qp };
    }

    const c = await this.line.config();
    if (!c.messagingToken) throw new BadRequestException('ยังไม่ได้ตั้งค่า LINE Messaging API (ตั้งค่า > ร้านออนไลน์)');
    const base = /^https:\/\//.test(c.publicBaseUrl || '') ? c.publicBaseUrl!.replace(/\/+$/, '') : null;
    if (!base) throw new BadRequestException('ยังไม่ได้ตั้งค่าที่อยู่เว็บร้านออนไลน์ (https) LINE จึงโหลดรูปบิลไม่ได้ (ตั้งค่า > ร้านออนไลน์)');
    const to = await this.recipients(customerId);
    if (!to.length) throw new BadRequestException(`${customer.name} ยังไม่ได้เชื่อม LINE กับร้าน (ให้ลูกค้าเปิดร้านออนไลน์ใน LINE แล้วผูกเบอร์สมาชิกก่อน)`);

    await this.prisma.posBillImage.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - BILL_IMAGE_KEEP_DAYS * 86400_000) } } });
    const store = async (pic: { image: Buffer; preview: Buffer }) => {
      const row = await this.prisma.posBillImage.create({
        data: { customerId, image: new Uint8Array(pic.image), preview: new Uint8Array(pic.preview), createdById: user?.id || null },
        select: { id: true },
      });
      const sig = signValue(`bill|${row.id}`);
      return {
        id: row.id,
        message: { type: 'image' as const, originalContentUrl: `${base}/api/public/shop/bill/${row.id}.jpg?s=${sig}`, previewImageUrl: `${base}/api/public/shop/bill/${row.id}-p.jpg?s=${sig}` },
      };
    };
    const bill = await store({ image, preview });
    const qrPic = qr ? await store(qr) : null;
    const storeName = (await this.prisma.storeSettings.findFirst({ select: { storeName: true } }))?.storeName || 'ร้าน';
    const text = billShareText({
      customerName: customer.name,
      storeName,
      orderNumber: pay.orderNumber,
      method: pay.method,
      amount: pay.amount,
      paidSoFar: pay.paidSoFar,
      closed: !!pay.orderNumber,
      bank: pay.bank,
      qr: qrPic ? pay.qrKind : 'none',
    });
    const messages = [{ type: 'text' as const, text }, bill.message, ...(qrPic ? [qrPic.message] : [])];
    const results: { ok: boolean; text: string }[] = [];
    for (const lineUserId of to) results.push(await this.line.pushResult(lineUserId, messages));
    const sent = results.filter((r) => r.ok).length;
    await this.prisma.auditLog.create({
      data: {
        userId: user?.id || null,
        action: 'LINE_SEND_BILL_IMAGE',
        entity: 'Customer',
        entityId: customerId,
        details: {
          imageId: bill.id,
          qrImageId: qrPic?.id ?? null,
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
  private async payment(body: { orderId?: unknown; payment?: unknown }, customerId: string) {
    const p = (body?.payment && typeof body.payment === 'object' ? body.payment : null) as { method?: unknown; bankAccountId?: unknown; amount?: unknown } | null;
    if (p && !isBillShareMethod(p.method)) throw new BadRequestException('วิธีชำระเงินไม่ถูกต้อง');
    let method: BillShareMethod | null = p ? (p.method as BillShareMethod) : null;
    let amount: number | undefined;
    let paidSoFar: number | undefined;
    let orderNumber: string | null = null;

    if (body?.orderId !== undefined && body?.orderId !== null) {
      const orderId = typeof body.orderId === 'string' ? body.orderId : '';
      if (!ID.test(orderId)) throw new BadRequestException('ไม่พบบิล');
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: { orderNumber: true, customerId: true, status: true, totalAmount: true, debt: { select: { remainingAmount: true } } },
      });
      if (!order) throw new NotFoundException('ไม่พบบิล');
      if (order.customerId !== customerId) throw new BadRequestException('บิลนี้ไม่ใช่ของลูกค้าคนนี้');
      if (order.status !== 'COMPLETED') throw new BadRequestException('บิลนี้ถูกยกเลิก / คืนเงินแล้ว ส่ง LINE ไม่ได้');
      orderNumber = order.orderNumber;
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
    return { method, amount, paidSoFar, orderNumber, bank, bankAccountId, qrKind };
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
