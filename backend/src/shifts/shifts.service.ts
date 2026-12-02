import { businessTransaction } from '../prisma/business-transaction';
import { Injectable, BadRequestException, NotFoundException, ForbiddenException, ConflictException, Optional } from '@nestjs/common';
import { createHash } from 'crypto';
import { ApprovalsService } from '../approvals/approvals.service';
import { PrismaService } from '../prisma/prisma.service';
import { CashMovementType, ShiftStatus, PaymentMethod } from '@prisma/client';
import * as ledger from '../finance/ledger';
import { roundSatang as round2 } from '../../../shared/src/money';
import { nextDocNumber } from '../common/doc-number';

const CASH_CATEGORIES = ['GENERAL', 'REFUND', 'DEBT_PAYMENT'];
/**
 * Why cash goes in / out of a drawer (chosen by the cashier):
 *  OUT: EXPENSE (store expense, needs a category) | TO_SAFE (cash drop) | TO_BANK (deposit) | REFUND | OTHER
 *  IN : FROM_SAFE (change float) | FROM_BANK (withdrawal / coin exchange) | OTHER_INCOME | OTHER
 */
const OUT_PURPOSES = ['EXPENSE', 'TO_SAFE', 'TO_BANK', 'REFUND', 'OTHER'];
const IN_PURPOSES = ['FROM_SAFE', 'FROM_BANK', 'OTHER_INCOME', 'OTHER'];

/** Only the shift owner (or ADMIN / MANAGER) may close it or move cash in/out of its drawer. */
function assertShiftActor(shift: { userId: string }, actor?: { id?: string; role?: string }) {
  if (!actor) return;
  if (actor.role === 'ADMIN' || actor.role === 'MANAGER') return;
  if (shift.userId !== actor.id) throw new ForbiddenException('ทำรายการได้เฉพาะกะของตัวเอง (หรือผู้จัดการ)');
}

const SHIFT_ORDER_INCLUDE = {
  payments: true,
  items: { select: { discountAmount: true } },
  returns: { select: { refundAmount: true, refundMethod: true } },
} as const;

/** Kind of a REFUND drawer movement, from the text the system writes on it. */
export function refundKind(reason: string): 'RETURN' | 'VOID' | 'CLAIM' {
  const r = String(reason || '');
  if (r.startsWith('คืนเงินสดคืนสินค้า')) return 'RETURN';
  if (r.includes('ยกเลิกบิล')) return 'VOID';
  return 'CLAIM';
}

/** QR PromptPay and bank transfer: money that lands in a bank account. */
export function isTransferMethod(method: string): boolean {
  return method === PaymentMethod.QR_PROMPTPAY || method === PaymentMethod.TRANSFER;
}

/** One QR / transfer amount and the bank account that received it (null = unknown; `toDefault` = the default bank). */
export interface TransferLine {
  amount: number;
  bankAccountId: string | null;
  toDefault?: boolean;
}

export interface BankForSummary {
  id: string;
  bankName: string;
  bankCode: string | null;
  accountNumber: string;
  accountName: string;
  isDefault: boolean;
}

/** Per receiving bank account on the shift summary. bankAccountId null = "ไม่ระบุบัญชี" (bank deleted / unknown). */
export interface ShiftTransferAccount {
  bankAccountId: string | null;
  bankName: string;
  bankCode: string | null;
  accountNumber: string;
  accountName: string;
  salesAmount: number;
  debtAmount: number;
  total: number;
}

/**
 * Bank of each QR / transfer payment of one bill. Payments carry the chosen bank; a payment saved without one was
 * posted by the ledger to the default bank of that moment, so the bill's live (not reversed) bank ledger rows are used
 * when they add up to the bill's QR / transfer total. Otherwise (no / edited ledger rows) such a payment goes to the
 * current default bank, the same rule the ledger applies (finance/ledger.ts bankMoneyAccount).
 */
export function orderTransferLines(
  payments: { method: string; amount: any; bankAccountId?: string | null }[],
  ledgerRows?: { amount: number; bankAccountId: string | null }[],
): TransferLine[] {
  const transfers = payments.filter((p) => isTransferMethod(p.method));
  if (!transfers.length) return [];
  if (transfers.some((p) => !p.bankAccountId) && ledgerRows?.length) {
    const expected = transfers.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const inLedger = ledgerRows.reduce((s, r) => s + r.amount, 0);
    if (Math.abs(expected - inLedger) < 0.005) return ledgerRows.map((r) => ({ amount: r.amount, bankAccountId: r.bankAccountId }));
  }
  return transfers.map((p) => (p.bankAccountId
    ? { amount: Number(p.amount) || 0, bankAccountId: p.bankAccountId }
    : { amount: Number(p.amount) || 0, bankAccountId: null, toDefault: true }));
}

/**
 * QR / transfer money of a shift per bank account: sales and debt receipts side by side, in the order of the bank
 * account list (default first); money whose bank is unknown (deleted account, no bank at all) is one last line.
 */
export function groupTransfersByBank(sales: TransferLine[], debts: TransferLine[], banks: BankForSummary[]): ShiftTransferAccount[] {
  const known = new Map(banks.map((b) => [b.id, b]));
  const defaultId = banks.find((b) => b.isDefault)?.id ?? null;
  const sums = new Map<string, { sales: number; debt: number }>();
  const add = (line: TransferLine, kind: 'sales' | 'debt') => {
    const id = line.toDefault ? defaultId : line.bankAccountId;
    const key = id && known.has(id) ? id : '';
    const cur = sums.get(key) || { sales: 0, debt: 0 };
    cur[kind] += line.amount;
    sums.set(key, cur);
  };
  sales.forEach((l) => add(l, 'sales'));
  debts.forEach((l) => add(l, 'debt'));
  const row = (key: string, b: BankForSummary | null): ShiftTransferAccount | null => {
    const s = sums.get(key);
    if (!s) return null;
    const salesAmount = round2(s.sales), debtAmount = round2(s.debt), total = round2(s.sales + s.debt);
    if (Math.abs(total) < 0.005) return null;
    return {
      bankAccountId: b?.id ?? null,
      bankName: b?.bankName ?? 'ไม่ระบุบัญชี',
      bankCode: b?.bankCode ?? null,
      accountNumber: b?.accountNumber ?? '',
      accountName: b?.accountName ?? '',
      salesAmount, debtAmount, total,
    };
  };
  const out = banks.map((b) => row(b.id, b)).filter((r): r is ShiftTransferAccount => !!r);
  const unknown = row('', null);
  if (unknown) out.push(unknown);
  return out;
}

/** A bill whose money belongs to the shift: completed, or voided after the shift closed (counted at closing). */
export function isCountedShiftOrder(shift: any, order: any): boolean {
  if (order.status === 'COMPLETED') return true;
  return !!(
    shift.status === ShiftStatus.CLOSED && shift.closedAt && order.status === 'VOIDED' &&
    order.updatedAt && new Date(order.updatedAt) >= new Date(shift.closedAt)
  );
}

/**
 * Figures of one shift, shared by the live summary and the history list / slip.
 * Sales count completed bills (and bills voided after the shift closed, whose money was counted then).
 * Returns of those bills are subtracted in netSales whatever the refund method; the drawer only
 * moves for cash refunds, which are split into return / void / claim refunds.
 */
export function shiftFigures(shift: any) {
  let cashSales = 0, qrSales = 0, transferSales = 0, cardSales = 0, creditSales = 0, creditNoteSales = 0, otherSales = 0, totalSales = 0;
  let orderCount = 0, itemDiscountTotal = 0, billDiscountTotal = 0;
  let returnsTotal = 0, returnCount = 0, returnsCash = 0, returnsTransfer = 0, returnsDebt = 0;
  for (const order of shift.orders || []) {
    if (!isCountedShiftOrder(shift, order)) continue;
    orderCount += 1;
    billDiscountTotal += Number(order.discountAmount) || 0;
    for (const it of order.items || []) itemDiscountTotal += Number(it.discountAmount) || 0;
    for (const p of order.payments || []) {
      const amt = Number(p.amount) || 0;
      if (p.method === PaymentMethod.CASH) cashSales += amt;
      else if (p.method === PaymentMethod.QR_PROMPTPAY) qrSales += amt;
      else if (p.method === PaymentMethod.TRANSFER) transferSales += amt;
      else if (p.method === PaymentMethod.CREDIT_CARD) cardSales += amt;
      else if (p.method === PaymentMethod.CREDIT_DEBT) creditSales += amt;
      else if (p.method === PaymentMethod.CREDIT_NOTE) creditNoteSales += amt;
      else otherSales += amt;
      totalSales += amt;
    }
    for (const r of order.returns || []) {
      const amt = Number(r.refundAmount) || 0;
      returnsTotal += amt;
      returnCount += 1;
      if (r.refundMethod === 'CASH') returnsCash += amt;
      else if (r.refundMethod === 'TRANSFER') returnsTransfer += amt;
      else returnsDebt += amt;
    }
  }
  const voidCount = (shift.orders || []).filter((o: any) => o.status === 'VOIDED').length;

  let cashIn = 0, cashOut = 0, debtCollections = 0, debtCollectionCount = 0;
  let cashRefunds = 0, returnRefundAmount = 0, returnRefundCount = 0, voidRefundAmount = 0, voidRefundCount = 0, claimRefundAmount = 0, claimRefundCount = 0;
  for (const m of shift.cashMovements || []) {
    const amt = Number(m.amount) || 0;
    if (m.type === CashMovementType.IN) {
      if (m.category === 'DEBT_PAYMENT') { debtCollections += amt; debtCollectionCount += 1; }
      else cashIn += amt;
    } else if (m.type === CashMovementType.OUT) {
      if (m.category === 'REFUND') {
        cashRefunds += amt;
        const kind = refundKind(m.reason);
        if (kind === 'RETURN') { returnRefundAmount += amt; returnRefundCount += 1; }
        else if (kind === 'VOID') { voidRefundAmount += amt; voidRefundCount += 1; }
        else { claimRefundAmount += amt; claimRefundCount += 1; }
      } else cashOut += amt;
    }
  }
  const startingCash = Number(shift.startingCash) || 0;
  const expectedCash = round2(startingCash + cashSales + cashIn + debtCollections - cashOut - cashRefunds);
  const discountTotal = round2(itemDiscountTotal + billDiscountTotal);
  return {
    startingCash,
    cashSales: round2(cashSales), qrSales: round2(qrSales), transferSales: round2(transferSales),
    promptpaySales: round2(qrSales + transferSales), creditCardSales: round2(cardSales), cardSales: round2(cardSales),
    debtSales: round2(creditSales), creditSales: round2(creditSales), creditNoteSales: round2(creditNoteSales), otherSales: round2(otherSales),
    totalSales: round2(totalSales),
    // net of every return of this shift's bills (cash, transfer and debt reduction)
    returnsTotal: round2(returnsTotal), returnCount, returnsCash: round2(returnsCash), returnsTransfer: round2(returnsTransfer), returnsDebt: round2(returnsDebt),
    netSales: round2(totalSales - returnsTotal),
    discountTotal, totalDiscount: discountTotal, itemDiscountTotal: round2(itemDiscountTotal), billDiscountTotal: round2(billDiscountTotal),
    // cashIn = every cash put in the drawer (kept for older screens); otherCashIn excludes debt collections,
    // which are listed on their own (debtCollectionCash / debtCollectionCount)
    cashIn: round2(cashIn + debtCollections), otherCashIn: round2(cashIn), cashOut: round2(cashOut),
    debtCollectionCash: round2(debtCollections), debtCollectionCount, debtCollectionQrTransfer: 0, debtCollectionTotal: round2(debtCollections),
    cashRefunds: round2(cashRefunds),
    returnRefundAmount: round2(returnRefundAmount), returnRefundCount,
    voidRefundAmount: round2(voidRefundAmount), voidRefundCount,
    claimRefundAmount: round2(claimRefundAmount), claimRefundCount,
    expectedCash,
    orderCount, completedOrderCount: orderCount, voidCount,
  };
}

/** A terminal that sent its heartbeat this recently is a live device (ClientDbSync pings every 15 s). */
export const SHIFT_TERMINAL_LIVE_SECONDS = 60;

@Injectable()
export class ShiftsService {
  constructor(private prisma: PrismaService, @Optional() private approvals?: ApprovalsService) {}

  async getCurrentShift(userId?: string, terminalId?: string, db: any = this.prisma) {
    if (db === this.prisma && terminalId) return businessTransaction(this.prisma, tx => this.getCurrentShift(userId, terminalId, tx));
    let shift = await db.shift.findFirst({
      where: { status: ShiftStatus.OPEN, userId, terminalId: terminalId || null },
      orderBy: { openedAt: 'desc' },
    });
    if (!shift && userId && terminalId) {
      const legacy = await db.shift.findFirst({ where: { status: ShiftStatus.OPEN, userId, terminalId: null }, orderBy: { openedAt: 'desc' } });
      if (legacy) shift = await db.shift.update({ where: { id: legacy.id }, data: { terminalId } });
    }
    return shift ? this.getShiftSummary(shift.id, db) : null;
  }

  /**
   * The user's open shifts on OTHER terminal ids than `terminalId` (BUG-03 v1.5.3: a device whose terminal id was
   * lost - storage not written before the app ended - sees "no open shift" while its shift is still open under the
   * old id). `activeSecondsAgo`: when that terminal last sent its heartbeat (null = not seen since the server
   * started); a terminal seen in the last minute from ANOTHER address is a live device and cannot be taken over
   * (from the caller's own address it is this machine before its restart).
   */
  async openShiftsElsewhere(
    userId: string,
    terminalId: string | undefined,
    lastPing: (terminalId: string) => { at: number; ip: string } | null,
    callerIp: string,
  ) {
    // This device's own id holds another user's open shift: the id was not lost, and switching the device to the
    // caller's other id would hide that user's shift from them (owner bug 2026-11-26, docs/round-shift-today-bundle-replace.md).
    const busy = terminalId ? await this.terminalOccupant(terminalId, userId) : null;
    const rows = await this.prisma.shift.findMany({
      where: { userId, status: ShiftStatus.OPEN, terminalId: { not: null, ...(terminalId ? { notIn: [terminalId] } : {}) } },
      orderBy: { openedAt: 'desc' },
      take: 5,
      select: { id: true, shiftNumber: true, terminalId: true, openedAt: true, startingCash: true },
    });
    const now = Date.now();
    return rows.map((r) => {
      const seen = r.terminalId ? lastPing(r.terminalId) : null;
      const activeSecondsAgo = seen === null ? null : Math.max(0, Math.round((now - seen.at) / 1000));
      const liveElsewhere = seen !== null && activeSecondsAgo! <= SHIFT_TERMINAL_LIVE_SECONDS && seen.ip !== callerIp;
      return {
        ...r,
        startingCash: Number(r.startingCash),
        activeSecondsAgo,
        canContinueHere: !liveElsewhere && !busy,
        ...(busy ? { blockedBy: busy } : {}),
      };
    });
  }

  /**
   * The open shift of ANOTHER user on this terminal (null when there is none). A terminal (one PC, one cash drawer)
   * holds at most one open shift; the next user waits until its owner closes it.
   */
  async terminalOccupant(terminalId: string, userId: string, db: any = this.prisma) {
    if (!terminalId) return null;
    const s = await db.shift.findFirst({
      where: { terminalId, status: ShiftStatus.OPEN, userId: { not: userId } },
      orderBy: { openedAt: 'desc' },
      select: { id: true, shiftNumber: true, userId: true, openedAt: true, user: { select: { fullName: true, username: true } } },
    });
    if (!s) return null;
    return { shiftId: s.id, shiftNumber: s.shiftNumber, userId: s.userId, userName: s.user?.fullName || s.user?.username || '', openedAt: s.openedAt };
  }

  async openShift(userId: string, startingCash: number, note?: string, terminalId?: string) {
    if (!terminalId || terminalId.length > 100) throw new BadRequestException('ไม่พบรหัสเครื่องขาย');
    if (!Number.isFinite(startingCash) || startingCash < 0) throw new BadRequestException('เงินตั้งต้นไม่ถูกต้อง');
    return businessTransaction(this.prisma, async tx => {
    const other = await this.terminalOccupant(terminalId, userId, tx);
    if (other) {
      throw new BadRequestException(
        `เครื่องนี้มีกะ ${other.shiftNumber} ของ ${other.userName || 'พนักงานอื่น'} เปิดอยู่ ต้องให้เจ้าของกะเข้าสู่ระบบแล้วปิดกะก่อน จึงจะเปิดกะใหม่ที่เครื่องนี้ได้`,
      );
    }

    // 1. Check if there is an active open shift
    const current = await this.getCurrentShift(userId, terminalId, tx);
    if (current && current.shift && current.shift.status === ShiftStatus.OPEN) {
      // Shift is already open today! Update startingCash if needed and return
      if (startingCash > 0 && Number(current.startingCash) === 0) {
        await tx.shift.update({
          where: { id: current.shift.id },
          data: { startingCash, expectedCash: startingCash },
        });
        await this.moveFloatIntoDrawer(tx, current.shift.id, current.shift.terminalId, startingCash, userId);
        return this.getShiftSummary(current.shift.id, tx);
      }
      return current;
    }

    // 2. Shift number
    // SH<YYMM>-<NNNN> (docs/document-numbers.md)
    const shiftNumber = await nextDocNumber(tx, 'SHIFT');

    const shift = await tx.shift.create({
      data: {
        shiftNumber,
        userId,
        terminalId,
        startingCash,
        expectedCash: startingCash,
        status: ShiftStatus.OPEN,
        note,
      },
      include: {
        user: { select: { id: true, fullName: true, role: true } },
      },
    });

    await this.moveFloatIntoDrawer(tx, shift.id, terminalId, startingCash, userId);
    return this.getShiftSummary(shift.id, tx);
    });
  }

  /** Starting cash (float) comes out of the safe into this terminal's drawer. */
  private async moveFloatIntoDrawer(tx: any, shiftId: string, terminalId: string | null, amount: number, userId?: string) {
    if (!(amount > 0)) return;
    const safe = await ledger.safeAccount(tx);
    const drawer = await ledger.drawerAccount(tx, terminalId);
    await ledger.transfer(tx, {
      fromAccountId: safe.id, toAccountId: drawer.id, amount,
      note: 'เงินทอนตั้งต้นเปิดกะ', userId, refType: 'SHIFT', refId: shiftId,
    });
  }

  private formatShiftCashMovements(shift: any) {
    return [...(shift.cashMovements || [])]
      .sort((a: any, b: any) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .map((m: any) => ({
        id: m.id,
        type: String(m.type || 'IN'),
        category: String(m.category || 'GENERAL'),
        amount: round2(Number(m.amount) || 0),
        reason: String(m.reason || ''),
        createdAt: m.createdAt instanceof Date ? m.createdAt.toISOString() : String(m.createdAt || ''),
      }));
  }

  async getShiftSummary(shiftId: string, db: any = this.prisma) {
    const shift = await db.shift.findUnique({
      where: { id: shiftId },
      include: {
        user: { select: { id: true, fullName: true } },
        orders: { include: SHIFT_ORDER_INCLUDE },
        cashMovements: true,
      },
    });

    if (!shift) throw new NotFoundException('ไม่พบข้อมูลกะนี้');

    const base = shiftFigures(shift);
    const f = { ...base, ...(await this.nonCashExtras(db, [shift])).get(shift.id)!(base) };
    return {
      shift,
      shiftCode: shift.shiftNumber,
      terminalId: shift.terminalId || null,
      cashMovements: this.formatShiftCashMovements(shift),
      ...f,
    };
  }

  /**
   * For each shift: QR / transfer debt receipts that went into it (debt_payments.shift_id: the POS's current shift or
   * the shift chosen in the back office, not cancelled; cash receipts are counted through their drawer movement) and
   * the QR / transfer money of the shift per receiving bank account (sales + those debt receipts).
   * A few queries for any number of shifts (the history list asks for up to 100).
   */
  private async nonCashExtras(db: any, shifts: any[]) {
    const shiftIds = shifts.map((s) => s.id);
    const debtRows: { id: string; shiftId: string; amount: any }[] = shiftIds.length
      ? await db.debtPayment.findMany({
          where: { shiftId: { in: shiftIds }, paymentMethod: { not: PaymentMethod.CASH }, cancelledAt: null },
          select: { id: true, shiftId: true, amount: true },
        })
      : [];

    // QR / transfer sales saved without a bank (older POS, or no bank chosen): the ledger knows where the money went
    const noBankOrderIds = new Set<string>();
    for (const shift of shifts) {
      for (const order of shift.orders || []) {
        if (!isCountedShiftOrder(shift, order)) continue;
        if ((order.payments || []).some((p: any) => isTransferMethod(p.method) && !p.bankAccountId)) noBankOrderIds.add(order.id);
      }
    }
    const saleLedger: { id: string; refId: string; amount: any; account: { bankAccountId: string | null } }[] = noBankOrderIds.size
      ? await db.moneyTransaction.findMany({
          where: { refType: 'ORDER', refId: { in: [...noBankOrderIds] }, type: 'SALE', direction: 'IN', account: { type: 'BANK' } },
          select: { id: true, refId: true, amount: true, account: { select: { bankAccountId: true } } },
        })
      : [];
    const reversed = new Set<string>(
      saleLedger.length
        ? (await db.moneyTransaction.findMany({ where: { reversalOfId: { in: saleLedger.map((r) => r.id) } }, select: { reversalOfId: true } }))
            .map((r: { reversalOfId: string }) => r.reversalOfId)
        : [],
    );
    const debtLedger: { refId: string; account: { bankAccountId: string | null } }[] = debtRows.length
      ? await db.moneyTransaction.findMany({
          where: { refType: 'DEBT_PAYMENT', refId: { in: debtRows.map((r) => r.id) }, type: 'DEBT_RECEIPT', direction: 'IN' },
          select: { refId: true, account: { select: { bankAccountId: true } } },
        })
      : [];
    const banks: BankForSummary[] = await db.bankAccount.findMany({
      select: { id: true, bankName: true, bankCode: true, accountNumber: true, accountName: true, isDefault: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });

    const ledgerByOrder = new Map<string, { amount: number; bankAccountId: string | null }[]>();
    for (const r of saleLedger) {
      if (reversed.has(r.id)) continue;
      const list = ledgerByOrder.get(r.refId) || [];
      list.push({ amount: Number(r.amount) || 0, bankAccountId: r.account?.bankAccountId ?? null });
      ledgerByOrder.set(r.refId, list);
    }
    const debtBank = new Map<string, string | null>(debtLedger.map((r) => [r.refId, r.account?.bankAccountId ?? null]));

    const out = new Map<string, (f: { debtCollectionCash: number; debtCollectionCount: number; qrSales: number; transferSales: number }) => any>();
    for (const shift of shifts) {
      const sales: TransferLine[] = [];
      for (const order of shift.orders || []) {
        if (!isCountedShiftOrder(shift, order)) continue;
        sales.push(...orderTransferLines(order.payments || [], ledgerByOrder.get(order.id)));
      }
      const debts: TransferLine[] = debtRows
        .filter((r) => r.shiftId === shift.id)
        .map((r) => ({ amount: Number(r.amount) || 0, bankAccountId: debtBank.has(r.id) ? debtBank.get(r.id)! : null }));
      out.set(shift.id, (f) => {
        const qr = round2(debts.reduce((s, d) => s + d.amount, 0));
        const transferSalesTotal = round2(f.qrSales + f.transferSales);
        return {
          debtCollectionQrTransfer: qr,
          debtCollectionCount: f.debtCollectionCount + debts.length,
          debtCollectionTotal: round2(f.debtCollectionCash + qr),
          // money into bank accounts during the shift: QR / transfer sales + QR / transfer debt receipts
          transferAccounts: groupTransfersByBank(sales, debts, banks),
          transferSalesTotal,
          transferGrandTotal: round2(transferSalesTotal + qr),
        };
      });
    }
    return out;
  }


  async closeShift(shiftId: string, actualCash: number, note?: string, actor?: { id?: string; role?: string }) {
    if (!Number.isFinite(actualCash) || actualCash < 0) throw new BadRequestException('ยอดนับเงินไม่ถูกต้อง');
    return businessTransaction(this.prisma, async tx => {

    const summary = await this.getShiftSummary(shiftId, tx);
    assertShiftActor(summary.shift, actor);
    if (summary.shift.status === ShiftStatus.CLOSED) {
      return summary.shift;
    }

    const expectedCash = summary.expectedCash;
    const cashDifference = actualCash - expectedCash;

    // Money ledger: record shortage / overage, then hand the counted cash over to the safe
    const drawer = await ledger.drawerAccount(tx, summary.shift.terminalId);
    if (Math.abs(cashDifference) >= 0.01) {
      await ledger.post(tx, {
        accountId: drawer.id, direction: cashDifference > 0 ? 'IN' : 'OUT', amount: Math.abs(cashDifference),
        type: 'SHIFT_OVER_SHORT', refType: 'SHIFT', refId: shiftId,
        note: (cashDifference > 0 ? 'เงินเกินตอนปิดกะ ' : 'เงินขาดตอนปิดกะ ') + summary.shift.shiftNumber, userId: actor?.id,
      });
    }
    if (actualCash > 0) {
      const safe = await ledger.safeAccount(tx);
      await ledger.transfer(tx, {
        fromAccountId: drawer.id, toAccountId: safe.id, amount: actualCash,
        note: 'ส่งเงินสดปิดกะ ' + summary.shift.shiftNumber, userId: actor?.id, refType: 'SHIFT', refId: shiftId,
      });
    }

    const closed = await tx.shift.update({
      where: { id: shiftId },
      data: {
        closedAt: new Date(),
        status: ShiftStatus.CLOSED,
        cashSales: summary.cashSales,
        promptpaySales: summary.promptpaySales,
        creditCardSales: summary.creditCardSales,
        debtSales: summary.debtSales,
        totalSales: summary.totalSales,
        expectedCash,
        actualCash,
        cashDifference,
        note: note || summary.shift.note,
      },
      include: {
        user: { select: { id: true, fullName: true } },
      },
    });

    return closed;
    });
  }

  async addCashMovement(
    shiftId: string, type: 'in' | 'out', amount: number, reason: string, clientMovementId?: string,
    actor?: { id?: string; role?: string }, category = 'GENERAL',
    purposeInput?: { purpose?: string; expenseCategoryId?: string; bankAccountId?: string; approvalId?: string },
  ) {
    if (!clientMovementId || typeof clientMovementId !== 'string' || clientMovementId.length > 100) throw new BadRequestException('ต้องระบุรหัสรายการเงินสด');
    if (!['in', 'out'].includes(type)) throw new BadRequestException('ประเภทรายการเงินสดต้องเป็น in หรือ out');
    amount = Math.round(Number(amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount < 0.01) throw new BadRequestException('จำนวนเงินต้องไม่น้อยกว่า 0.01 บาท');
    if (amount > 1_000_000_000) throw new BadRequestException('จำนวนเงินสูงเกินกว่าที่ระบบรองรับ');
    if (reason !== undefined && reason !== null && typeof reason !== 'string') throw new BadRequestException('เหตุผลไม่ถูกต้อง');
    const cat = String(category || 'GENERAL').toUpperCase();
    if (!CASH_CATEGORIES.includes(cat) || (cat === 'REFUND' && type !== 'out') || cat === 'DEBT_PAYMENT') throw new BadRequestException('ประเภทรายการเงินสดไม่ถูกต้อง');
    return businessTransaction(this.prisma, async tx => {
      const existing = await tx.cashMovement.findUnique({ where: { id: clientMovementId } });
      if (existing) {
        // a replay returns the movement only to the person who recorded it
        const log = await tx.auditLog.findFirst({ where: { action: 'CASH_MOVEMENT', entityId: existing.id }, select: { userId: true } });
        const ledgerRow = log ? null : await tx.moneyTransaction.findFirst({ where: { refType: 'CASH_MOVEMENT', refId: existing.id }, select: { userId: true } });
        const creator = log?.userId ?? ledgerRow?.userId ?? null;
        if (creator ? creator !== actor?.id : !!actor && (await tx.shift.findUnique({ where: { id: existing.shiftId } }))?.userId !== actor.id) {
          throw new ForbiddenException('รหัสรายการเงินสดนี้เป็นของผู้ใช้อื่น');
        }
        if (existing.shiftId !== shiftId || Number(existing.amount) !== amount || existing.type !== (type === 'in' ? CashMovementType.IN : CashMovementType.OUT)) throw new BadRequestException('รายการนี้ถูกบันทึกแล้วด้วยข้อมูลต่างกัน กรุณาตรวจประวัติก่อนทำรายการใหม่');
        return existing;
      }
      const shift = await tx.shift.findUnique({ where: { id: shiftId } });
      if (!shift || shift.status !== ShiftStatus.OPEN) throw new BadRequestException('ไม่พบกะที่เปิดอยู่');
      assertShiftActor(shift, actor);
      if (type === 'out' && amount > (await this.getShiftSummary(shiftId, tx)).expectedCash) throw new BadRequestException('ยอดนำออกมากกว่าเงินสดคงเหลือในฐานข้อมูล');
      const purpose = String(purposeInput?.purpose || (cat === 'REFUND' ? 'REFUND' : 'OTHER')).toUpperCase();
      if (!(type === 'in' ? IN_PURPOSES : OUT_PURPOSES).includes(purpose)) throw new BadRequestException('วัตถุประสงค์ของรายการเงินสดไม่ถูกต้อง');
      if (purpose === 'EXPENSE' && !purposeInput?.expenseCategoryId) throw new BadRequestException('กรุณาเลือกหมวดค่าใช้จ่าย');
      const baseReason = reason?.trim() || (type === 'in' ? 'เติมเงินสด' : 'นำเงินสดออก');
      const expenseCategory = purpose === 'EXPENSE'
        ? await tx.expenseCategory.findUnique({ where: { id: purposeInput!.expenseCategoryId! } })
        : null;
      if (purpose === 'EXPENSE' && (!expenseCategory || !expenseCategory.isActive)) throw new BadRequestException('กรุณาเลือกหมวดค่าใช้จ่าย');
      // shift record shows the category; the expense itself keeps the plain description
      const movementReason = expenseCategory ? `${expenseCategory.name}: ${baseReason}` : baseReason;

      // Manager approval (PIN) for drawer cash in / out above the store limit (0 = every movement)
      const approval = await this.cashApprovalCheck(tx, { shiftId, type, amount, purpose, reason: movementReason, clientMovementId, terminalId: shift.terminalId, actor, approvalId: purposeInput?.approvalId });

      const movement = await tx.cashMovement.create({ data: { id: clientMovementId, shiftId, type: type === 'in' ? CashMovementType.IN : CashMovementType.OUT, amount, category: purpose === 'REFUND' ? 'REFUND' : cat, reason: movementReason } });
      if (approval) await this.approvals!.consume(tx, approval.approvalId, approval.hash, actor!.id!, movement.id);
      await tx.auditLog.create({
        data: { userId: actor?.id ?? null, action: 'CASH_MOVEMENT', entity: 'CashMovement', entityId: movement.id, details: { shiftId, type, amount, purpose, reason: movementReason, approvalId: approval?.approvalId ?? null } },
      });
      const drawer = await ledger.drawerAccount(tx, shift.terminalId);
      const ref = { refType: 'CASH_MOVEMENT', refId: movement.id, userId: actor?.id };
      switch (purpose) {
        case 'EXPENSE':
          await ledger.recordExpense(tx, { categoryId: expenseCategory!.id, accountId: drawer.id, amount, description: baseReason, userId: actor?.id });
          break;
        case 'TO_SAFE':
        case 'FROM_SAFE': {
          const safe = await ledger.safeAccount(tx);
          await ledger.transfer(tx, purpose === 'TO_SAFE'
            ? { fromAccountId: drawer.id, toAccountId: safe.id, amount, note: 'นำเงินจากลิ้นชักเก็บเข้าเซฟ: ' + movement.reason, ...ref }
            : { fromAccountId: safe.id, toAccountId: drawer.id, amount, note: 'นำเงินทอนจากเซฟเข้าลิ้นชัก: ' + movement.reason, ...ref });
          break;
        }
        case 'TO_BANK':
        case 'FROM_BANK': {
          const bank = await ledger.bankMoneyAccount(tx, purposeInput?.bankAccountId);
          await ledger.transfer(tx, purpose === 'TO_BANK'
            ? { fromAccountId: drawer.id, toAccountId: bank.id, amount, note: 'นำเงินจากลิ้นชักฝากธนาคาร: ' + movement.reason, ...ref }
            : { fromAccountId: bank.id, toAccountId: drawer.id, amount, note: 'ถอน/แลกเงินจากธนาคารเข้าลิ้นชัก: ' + movement.reason, ...ref });
          break;
        }
        default:
          await ledger.post(tx, {
            accountId: drawer.id, direction: type === 'in' ? 'IN' : 'OUT', amount,
            type: purpose === 'REFUND' ? 'CLAIM_REFUND' : purpose === 'OTHER_INCOME' ? 'OTHER_INCOME' : type === 'in' ? 'DRAWER_IN' : 'DRAWER_OUT',
            note: movement.reason, ...ref,
          });
      }
      return movement;
    });
  }

  /**
   * Returns null when no approval is needed (or the actor may approve themselves: ADMIN / MANAGER).
   * Without an approvalId it throws 409 APPROVAL_REQUIRED with a signed ticket for the PIN dialog;
   * with one, it returns what must be consumed together with the movement.
   */
  private async cashApprovalCheck(tx: any, p: { shiftId: string; type: string; amount: number; purpose: string; reason: string; clientMovementId: string; terminalId: string | null; actor?: { id?: string; role?: string }; approvalId?: string }) {
    if (!this.approvals || !p.actor?.id) return null;
    if (p.actor.role === 'ADMIN' || p.actor.role === 'MANAGER') return null;
    const settings = await tx.storeSettings.findFirst({ select: { cashMovementApprovalLimit: true } });
    const limit = settings ? Number(settings.cashMovementApprovalLimit) : 1000;
    if (limit > 0 && p.amount <= limit) return null;
    const hash = createHash('sha256').update(JSON.stringify({ k: 'CASH', u: p.actor.id, s: p.shiftId, t: p.type, a: p.amount, p: p.purpose, m: p.clientMovementId })).digest('hex');
    if (p.approvalId && typeof p.approvalId === 'string') return { approvalId: p.approvalId, hash };
    const label = p.type === 'in' ? 'นำเงินเข้าลิ้นชัก' : 'นำเงินออกจากลิ้นชัก';
    const message = limit > 0
      ? `${label} ฿${p.amount.toFixed(2)} เกินวงเงิน ฿${limit.toFixed(2)} ต้องให้ผู้จัดการอนุมัติ`
      : `${label} ต้องให้ผู้จัดการอนุมัติทุกครั้ง`;
    const reasons = [{ code: 'CASH_MOVEMENT_LIMIT', message }];
    const ticket = this.approvals.issueTicket({
      t: 'CASH_MOVEMENT', h: hash, r: reasons, a: p.amount, u: p.actor.id, term: p.terminalId,
      s: { total: p.amount, type: p.type, purpose: p.purpose, reason: p.reason, items: [{ name: `${label}: ${p.reason}`, qty: 1, unitPrice: p.amount, discount: 0 }] },
    });
    throw new ConflictException({ statusCode: 409, code: 'APPROVAL_REQUIRED', message: 'รายการนี้ต้องให้ผู้จัดการอนุมัติ: ' + message, reasons, ticket });
  }

  /** `closedIn`: only shifts closed in the range, or still open and opened in it (reports). */
  async getShiftHistory(page = 1, limit = 20, search?: string, closedIn?: { gte?: Date; lt?: Date }) {
    const skip = (page - 1) * limit;

    const where: any = {};
    if (search && search.trim()) {
      where.OR = [
        { shiftNumber: { contains: search.trim(), mode: 'insensitive' } },
        { user: { fullName: { contains: search.trim(), mode: 'insensitive' } } },
      ];
    }
    if (closedIn) {
      where.AND = [{ OR: [{ closedAt: closedIn }, { closedAt: null, openedAt: closedIn }] }];
    }

    const [shifts, total] = await Promise.all([
      this.prisma.shift.findMany({
        where,
        skip,
        take: limit,
        orderBy: { openedAt: 'desc' },
        include: {
          user: { select: { id: true, fullName: true, role: true } },
          orders: { include: SHIFT_ORDER_INCLUDE },
          cashMovements: true,
        },
      }),
      this.prisma.shift.count({ where }),
    ]);

    const extras = await this.nonCashExtras(this.prisma, shifts);
    const formatted = shifts.map((shift) => {
      const base = shiftFigures(shift);
      const f = { ...base, ...extras.get(shift.id)!(base) };
      const isOpen = shift.status === ShiftStatus.OPEN;
      // an open shift has not been counted yet: no closing time, no counted cash, no difference
      const actualCash = !isOpen && shift.actualCash !== null ? Number(shift.actualCash) : null;
      const difference = actualCash === null ? null : round2(actualCash - f.expectedCash);
      return {
        id: shift.id,
        shiftNumber: shift.shiftNumber,
        shiftCode: shift.shiftNumber,
        shiftId: shift.shiftNumber || shift.id,
        userId: shift.userId,
        terminalId: shift.terminalId || null,
        openedAt: shift.openedAt.toISOString(),
        closedAt: shift.closedAt ? shift.closedAt.toISOString() : null,
        isOpen,
        shiftStatus: shift.status,
        userName: shift.user?.fullName || (shift.user as any)?.username || 'พนักงาน',
        openingCash: f.startingCash,
        ...f,
        actualCash,
        difference,
        ordersCount: f.orderCount,
        creditCardSales: f.cardSales,
        debtSales: f.creditSales,
        cashInAmount: f.cashIn,
        cashOutAmount: f.cashOut,
        cashRefundAmount: f.cashRefunds,
        cashMovements: this.formatShiftCashMovements(shift),
        status: isOpen ? 'OPEN' : difference === 0 || difference === null ? 'BALANCED' : difference < 0 ? 'SHORT' : 'OVER',
        note: shift.note || '',
      };
    });

    return {
      data: formatted,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }
}
