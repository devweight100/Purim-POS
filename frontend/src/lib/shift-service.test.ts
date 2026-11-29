import { describe, expect, it } from 'vitest';
import { mapServerShiftToSummary } from './shift-service';
import type { ApiShiftLike } from './types';

describe('mapServerShiftToSummary transfer breakdown', () => {
  it('preserves per-bank transferAccounts and computes combined transferGrandTotal', () => {
    const raw: ApiShiftLike = {
      id: 'shift-1',
      shiftNumber: 'SH2611-0009',
      shiftCode: 'SH2611-0009',
      status: 'CLOSED',
      isOpen: false,
      userName: 'พนักงาน A',
      openedAt: '2026-11-29T08:00:00.000Z',
      closedAt: '2026-11-29T17:00:00.000Z',
      startingCash: 1000,
      cashSales: 300,
      qrSales: 1050,
      transferSales: 150,
      cardSales: 0,
      creditSales: 1500,
      totalSales: 3000,
      otherCashIn: 0,
      cashIn: 100,
      cashOut: 0,
      debtCollectionCash: 100,
      debtCollectionQrTransfer: 700,
      debtCollectionCount: 3,
      debtCollectionTotal: 800,
      expectedCash: 1400,
      actualCash: 1400,
      orderCount: 5,
      voidCount: 0,
      transferSalesTotal: 1200,
      transferGrandTotal: 1900,
      transferAccounts: [
        {
          bankAccountId: 'kbank',
          bankName: 'ธนาคารกสิกรไทย (KBANK)',
          bankCode: 'KBANK',
          accountNumber: '731-2-58146-9',
          accountName: 'ร้านปุริมวัสดุ',
          salesAmount: 450,
          debtAmount: 200,
          total: 650,
        },
        {
          bankAccountId: 'scb',
          bankName: 'ธนาคารไทยพาณิชย์ (SCB)',
          bankCode: 'SCB',
          accountNumber: '402-7-91357-3',
          accountName: 'นายปุริม ใจดี',
          salesAmount: 750,
          debtAmount: 500,
          total: 1250,
        },
      ],
    };

    const mapped = mapServerShiftToSummary(raw);
    expect(mapped.cashInExcludesDebt).toBe(true);
    expect(mapped.cashIn).toBe(0);
    expect(mapped.debtCollectionCash).toBe(100);
    expect(mapped.debtCollectionQrTransfer).toBe(700);
    expect(mapped.transferSalesTotal).toBe(1200);
    expect(mapped.transferGrandTotal).toBe(1900);
    expect(mapped.transferAccounts).toHaveLength(2);
    expect(mapped.transferAccounts?.[0]).toMatchObject({
      bankAccountId: 'kbank',
      salesAmount: 450,
      debtAmount: 200,
      total: 650,
    });
    expect(mapped.transferAccounts?.[1]).toMatchObject({
      bankAccountId: 'scb',
      salesAmount: 750,
      debtAmount: 500,
      total: 1250,
    });
  });

  it('derives transferSalesTotal and transferGrandTotal when talking to an older server payload', () => {
    const raw: ApiShiftLike = {
      id: 'shift-old',
      openedAt: '2026-11-29T08:00:00.000Z',
      qrSales: 400,
      transferSales: 250,
      debtCollectionQrTransfer: 350,
    };

    const mapped = mapServerShiftToSummary(raw);
    expect(mapped.transferSalesTotal).toBe(650);
    expect(mapped.transferGrandTotal).toBe(1000);
    expect(mapped.transferAccounts).toBeUndefined();
  });
});
