import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import * as ledger from '../finance/ledger';
import { normalizePromptPayId, type PromptPayIdType } from '../../../shared/src/promptpay';
import { bankLogoError, isThaiBankCode } from '../../../shared/src/thai-banks';

type BankInput = {
  bankName?: string;
  accountName?: string;
  accountNumber?: string;
  branch?: string | null;
  qrCodeUrl?: string | null;
  promptpayType?: PromptPayIdType | null;
  promptpayId?: string | null;
  bankCode?: string | null;
  logoUrl?: string | null;
  isDefault?: boolean;
};

/** Validate a bank account body. `partial` = PATCH (only the given fields, but at least one). */
export function cleanBankInput(body: any, partial: boolean): BankInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('ข้อมูลบัญชีธนาคารไม่ถูกต้อง');
  const out: BankInput = {};
  const required: [keyof BankInput, string][] = [
    ['bankName', 'กรุณาระบุชื่อธนาคาร'],
    ['accountName', 'กรุณาระบุชื่อบัญชี'],
    ['accountNumber', 'กรุณาระบุเลขที่บัญชี'],
  ];
  for (const [key, message] of required) {
    if (partial && body[key] === undefined) continue;
    const v = typeof body[key] === 'string' ? body[key].trim() : '';
    if (!v) throw new BadRequestException(message);
    (out as any)[key] = v;
  }
  if (out.accountNumber !== undefined && !/^[0-9\- ]{4,30}$/.test(out.accountNumber)) {
    throw new BadRequestException('เลขที่บัญชีต้องเป็นตัวเลข (ใส่ - หรือช่องว่างได้)');
  }
  for (const key of ['branch', 'qrCodeUrl'] as const) {
    if (body[key] === undefined) continue;
    if (body[key] !== null && typeof body[key] !== 'string') throw new BadRequestException('ข้อมูลบัญชีธนาคารไม่ถูกต้อง');
    out[key] = body[key] === null ? null : body[key].trim() || null;
  }
  // PromptPay ID (optional): sent as a pair; an empty / null ID (or type) removes it.
  if (body.promptpayType !== undefined || body.promptpayId !== undefined) {
    const rawId = body.promptpayId;
    const rawType = body.promptpayType;
    if ((rawId !== undefined && rawId !== null && typeof rawId !== 'string') || (rawType !== undefined && rawType !== null && typeof rawType !== 'string')) {
      throw new BadRequestException('ข้อมูลพร้อมเพย์ไม่ถูกต้อง');
    }
    if (rawId === null || rawType === null || (typeof rawId === 'string' && rawId.trim() === '')) {
      out.promptpayType = null;
      out.promptpayId = null;
    } else {
      if (rawId === undefined || rawType === undefined) throw new BadRequestException('กรุณาระบุทั้งประเภทและหมายเลขพร้อมเพย์');
      const n = normalizePromptPayId(rawType, rawId);
      if (!n.ok) throw new BadRequestException(n.error);
      out.promptpayType = rawType as PromptPayIdType;
      out.promptpayId = n.id;
    }
  }
  // bank (badge) and the owner's own logo (docs/product-form-bank-logos.md); null / '' clears them
  if (body.bankCode !== undefined) {
    if (body.bankCode === null || body.bankCode === '') out.bankCode = null;
    else if (!isThaiBankCode(body.bankCode)) throw new BadRequestException('ธนาคารไม่ถูกต้อง');
    else out.bankCode = body.bankCode;
  }
  if (body.logoUrl !== undefined) {
    if (body.logoUrl === null || body.logoUrl === '') out.logoUrl = null;
    else {
      const err = typeof body.logoUrl === 'string' ? bankLogoError(body.logoUrl) : 'โลโก้ไม่ถูกต้อง';
      if (err) throw new BadRequestException(err);
      out.logoUrl = body.logoUrl;
    }
  }
  if (body.isDefault !== undefined) {
    if (typeof body.isDefault !== 'boolean') throw new BadRequestException('ค่าบัญชีหลักไม่ถูกต้อง');
    out.isDefault = body.isDefault;
  }
  if (partial && Object.keys(out).length === 0) throw new BadRequestException('ไม่มีข้อมูลที่ต้องการแก้ไข');
  return out;
}

function rethrow(e: any): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === 'P2002') throw new ConflictException('เลขที่บัญชีนี้มีอยู่ในระบบแล้ว');
    if (e.code === 'P2025') throw new NotFoundException('ไม่พบบัญชีธนาคารนี้');
    if (e.code === 'P2003') throw new ConflictException('ลบบัญชีนี้ไม่ได้ เพราะมีรายการเงินผูกอยู่');
  }
  throw e;
}

@Injectable()
export class BankAccountsService {
  constructor(private prisma: PrismaService) {}

  /**
   * Every account, with `isActive` (false = "เลิกใช้": its ledger account is closed). Old bills / shifts still name a
   * retired account, so it stays in the list; payment screens offer only active ones (docs/bank-account-delete.md).
   */
  async getAll() {
    const rows = await this.prisma.bankAccount.findMany({
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      include: { moneyAccount: { select: { isActive: true } } },
    });
    return rows.map(({ moneyAccount, ...b }) => ({ ...b, isActive: moneyAccount?.isActive !== false }));
  }

  async create(body: any) {
    const data = cleanBankInput(body, false);
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (await tx.bankAccount.findUnique({ where: { accountNumber: data.accountNumber! } })) throw new ConflictException('เลขที่บัญชีนี้มีอยู่ในระบบแล้ว');
        if (data.isDefault) await tx.bankAccount.updateMany({ data: { isDefault: false } });
        return tx.bankAccount.create({ data: data as Prisma.BankAccountCreateInput });
      });
    } catch (e) {
      rethrow(e);
    }
  }

  async update(id: string, body: any) {
    const data = cleanBankInput(body, true);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const current = await tx.bankAccount.findUnique({ where: { id }, include: { moneyAccount: { select: { isActive: true } } } });
        if (!current) throw new NotFoundException('ไม่พบบัญชีธนาคารนี้');
        if (data.isDefault && current.moneyAccount?.isActive === false) throw new BadRequestException('บัญชีนี้เลิกใช้แล้ว กด "กลับมาใช้" ก่อนตั้งเป็นบัญชีหลัก');
        if (data.accountNumber && (await tx.bankAccount.findFirst({ where: { accountNumber: data.accountNumber, id: { not: id } } }))) {
          throw new ConflictException('เลขที่บัญชีนี้มีอยู่ในระบบแล้ว');
        }
        if (data.isDefault) await tx.bankAccount.updateMany({ where: { id: { not: id } }, data: { isDefault: false } });
        return tx.bankAccount.update({ where: { id }, data });
      });
    } catch (e) {
      rethrow(e);
    }
  }

  async setDefault(id: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const bank = await tx.bankAccount.findUnique({ where: { id }, include: { moneyAccount: { select: { isActive: true } } } });
        if (!bank) throw new NotFoundException('ไม่พบบัญชีธนาคารนี้');
        if (bank.moneyAccount?.isActive === false) throw new BadRequestException('บัญชีนี้เลิกใช้แล้ว กด "กลับมาใช้" ก่อนตั้งเป็นบัญชีหลัก');
        await tx.bankAccount.updateMany({ where: { id: { not: id } }, data: { isDefault: false } });
        return tx.bankAccount.update({ where: { id }, data: { isDefault: true } });
      });
    } catch (e) {
      rethrow(e);
    }
  }

  /**
   * "ลบบัญชี" (owner 2026-12-29, docs/bank-account-delete.md). Never used (no ledger row, expense, recurring rule,
   * reconciliation, bill payment or return refund names it): deleted. Used: "เลิกใช้" instead, so old bills,
   * shifts and statements keep its name: its ledger account is closed (balance must be 0, as for any closed
   * account), it is no longer offered for payments, and the default moves to another active account.
   */
  async remove(id: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const bank = await tx.bankAccount.findUnique({ where: { id }, include: { moneyAccount: { include: { _count: { select: { transactions: true, expenses: true, recurring: true, reconciliations: true } } } } } });
        if (!bank) throw new NotFoundException('ไม่พบบัญชีธนาคารนี้');
        const c = bank.moneyAccount?._count;
        const [payments, refunds, debtPayments] = await Promise.all([
          tx.payment.count({ where: { bankAccountId: id } }),
          tx.orderReturn.count({ where: { bankAccountId: id } }),
          tx.debtPayment.count({ where: { bankAccountId: id } }), // printed on its receipt (docs/transfer-receipts-report.md)
        ]);
        const used = payments > 0 || refunds > 0 || debtPayments > 0 || !!(c && (c.transactions > 0 || c.expenses > 0 || c.recurring > 0 || c.reconciliations > 0));
        const moveDefault = async () => {
          if (!bank.isDefault) return;
          const next = (await tx.bankAccount.findMany({ where: { id: { not: id } }, include: { moneyAccount: { select: { isActive: true } } }, orderBy: { createdAt: 'asc' } }))
            .find((b) => b.moneyAccount?.isActive !== false);
          await tx.bankAccount.update({ where: { id }, data: { isDefault: false } });
          if (next) await tx.bankAccount.update({ where: { id: next.id }, data: { isDefault: true } });
        };
        if (!used) {
          await moveDefault();
          if (bank.moneyAccount) await tx.moneyAccount.delete({ where: { id: bank.moneyAccount.id } });
          await tx.bankAccount.delete({ where: { id } });
          return { id, deleted: true, retired: false };
        }
        if (bank.moneyAccount) {
          if (!bank.moneyAccount.isActive) return { id, deleted: false, retired: true };
          const bal = await ledger.balanceOf(tx, bank.moneyAccount.id);
          if (Math.abs(bal) >= 0.01) {
            throw new BadRequestException(`เลิกใช้บัญชีนี้ไม่ได้ ยังมียอดคงเหลือในระบบ ฿${bal.toFixed(2)} — ย้ายเงินออก หรือปรับยอดให้ตรงจริงที่หน้าบัญชีการเงินก่อน`);
          }
          await tx.moneyAccount.update({ where: { id: bank.moneyAccount.id }, data: { isActive: false } });
        } else {
          await tx.moneyAccount.create({ data: { name: `${bank.bankName} ${bank.accountNumber}`, type: 'BANK', bankAccountId: id, sortOrder: 20, isActive: false } });
        }
        await moveDefault();
        return { id, deleted: false, retired: true };
      });
    } catch (e) {
      rethrow(e);
    }
  }

  /** "กลับมาใช้": a retired account is offered for payments again. */
  async reactivate(id: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const bank = await tx.bankAccount.findUnique({ where: { id }, include: { moneyAccount: true } });
        if (!bank) throw new NotFoundException('ไม่พบบัญชีธนาคารนี้');
        if (bank.moneyAccount && !bank.moneyAccount.isActive) await tx.moneyAccount.update({ where: { id: bank.moneyAccount.id }, data: { isActive: true } });
        return { ...bank, moneyAccount: undefined, isActive: true };
      });
    } catch (e) {
      rethrow(e);
    }
  }
}
