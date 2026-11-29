import { PaymentMethod } from '@prisma/client';
import {
  BankForSummary,
  groupTransfersByBank,
  isCountedShiftOrder,
  isTransferMethod,
  orderTransferLines,
} from './shifts.service';

const KBANK: BankForSummary = {
  id: 'bank-kbank',
  bankName: 'ธนาคารกสิกรไทย (KBANK)',
  bankCode: 'KBANK',
  accountNumber: '731-2-58146-9',
  accountName: 'ร้านปุริมวัสดุ',
  isDefault: true,
};

const SCB: BankForSummary = {
  id: 'bank-scb',
  bankName: 'ธนาคารไทยพาณิชย์ (SCB)',
  bankCode: 'SCB',
  accountNumber: '402-7-91357-3',
  accountName: 'นายปุริม ใจดี',
  isDefault: false,
};

describe('shift transfer breakdown helpers', () => {
  it('identifies QR PromptPay and bank transfer methods only', () => {
    expect(isTransferMethod(PaymentMethod.QR_PROMPTPAY)).toBe(true);
    expect(isTransferMethod(PaymentMethod.TRANSFER)).toBe(true);
    expect(isTransferMethod(PaymentMethod.CASH)).toBe(false);
    expect(isTransferMethod(PaymentMethod.CREDIT_CARD)).toBe(false);
    expect(isTransferMethod(PaymentMethod.CREDIT_DEBT)).toBe(false);
  });

  it('keeps explicit bankAccountId on each payment and uses ledger rows when a payment had no bankAccountId', () => {
    const explicit = orderTransferLines([
      { method: PaymentMethod.CASH, amount: 100 },
      { method: PaymentMethod.QR_PROMPTPAY, amount: 450, bankAccountId: KBANK.id },
      { method: PaymentMethod.TRANSFER, amount: 600, bankAccountId: SCB.id },
    ]);
    expect(explicit).toEqual([
      { amount: 450, bankAccountId: KBANK.id },
      { amount: 600, bankAccountId: SCB.id },
    ]);

    const fromLedger = orderTransferLines(
      [{ method: PaymentMethod.QR_PROMPTPAY, amount: 320, bankAccountId: null }],
      [{ amount: 320, bankAccountId: SCB.id }],
    );
    expect(fromLedger).toEqual([{ amount: 320, bankAccountId: SCB.id }]);

    const fallbackToDefault = orderTransferLines(
      [{ method: PaymentMethod.TRANSFER, amount: 250, bankAccountId: null }],
      [],
    );
    expect(fallbackToDefault).toEqual([{ amount: 250, bankAccountId: null, toDefault: true }]);
  });

  it('separates multiple receiving bank accounts and combines sales + shift debt collections per bank', () => {
    const rows = groupTransfersByBank(
      [
        { amount: 450, bankAccountId: KBANK.id },
        { amount: 600, bankAccountId: SCB.id },
        { amount: 150, bankAccountId: SCB.id },
      ],
      [
        { amount: 200, bankAccountId: KBANK.id },
        { amount: 500, bankAccountId: SCB.id },
      ],
      [KBANK, SCB],
    );

    expect(rows).toEqual([
      {
        bankAccountId: KBANK.id,
        bankName: KBANK.bankName,
        bankCode: 'KBANK',
        accountNumber: KBANK.accountNumber,
        accountName: KBANK.accountName,
        salesAmount: 450,
        debtAmount: 200,
        total: 650,
      },
      {
        bankAccountId: SCB.id,
        bankName: SCB.bankName,
        bankCode: 'SCB',
        accountNumber: SCB.accountNumber,
        accountName: SCB.accountName,
        salesAmount: 750,
        debtAmount: 500,
        total: 1250,
      },
    ]);
  });

  it('places unassigned or deleted bank accounts into a trailing ไม่ระบุบัญชี bucket without losing money', () => {
    const rows = groupTransfersByBank(
      [
        { amount: 300, bankAccountId: null, toDefault: true },
        { amount: 125.5, bankAccountId: 'deleted-bank-id' },
      ],
      [{ amount: 74.5, bankAccountId: null }],
      [KBANK, SCB],
    );

    expect(rows).toEqual([
      expect.objectContaining({
        bankAccountId: KBANK.id,
        salesAmount: 300,
        debtAmount: 0,
        total: 300,
      }),
      expect.objectContaining({
        bankAccountId: null,
        bankName: 'ไม่ระบุบัญชี',
        accountNumber: '',
        salesAmount: 125.5,
        debtAmount: 74.5,
        total: 200,
      }),
    ]);
  });

  it('counts completed bills and bills voided after the shift closed, excluding mid-shift voids', () => {
    const openShift = { status: 'OPEN', closedAt: null };
    expect(isCountedShiftOrder(openShift, { status: 'COMPLETED' })).toBe(true);
    expect(isCountedShiftOrder(openShift, { status: 'VOIDED' })).toBe(false);

    const closedShift = { status: 'CLOSED', closedAt: '2026-11-29T10:00:00.000Z' };
    expect(isCountedShiftOrder(closedShift, { status: 'VOIDED', updatedAt: '2026-11-29T09:59:00.000Z' })).toBe(false);
    expect(isCountedShiftOrder(closedShift, { status: 'VOIDED', updatedAt: '2026-11-29T10:05:00.000Z' })).toBe(true);
  });
});
