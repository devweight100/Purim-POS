import { describe, expect, it } from 'vitest';
import { getProductWholesaleSteps, productToApiPayload, productToForm } from '@/components/products/product-helpers';
import {
  DEFAULT_BARCODE_LABEL_CONFIG,
  resolveStickerData,
  type StickerQueueItem,
} from '@/components/barcode-labels/barcode-label-config';
import { formatSlipTransferAccountName } from '@/components/pos/ShiftSummaryPdfModal';
import { useUnknownScanStore } from '@/lib/store/unknown-scan-store';

describe('Round 6 — wholesale steps, per-product minStockAlert, barcode stickers, shift slip & unknown scan store', () => {
  it('pads saved wholesale steps to at least 5 step slots so remaining steps stay editable', () => {
    const steps = getProductWholesaleSteps({
      id: 'p1',
      sku: 'PD001',
      name: 'สินค้า A',
      wholesalePrices: [{ minQuantity: 6, unitPrice: 72 }],
    });
    expect(steps).toHaveLength(5);
    expect(steps[0]).toEqual({ minQuantity: '6', unitPrice: '72' });
    expect(steps.slice(1)).toEqual([
      { minQuantity: '', unitPrice: '' },
      { minQuantity: '', unitPrice: '' },
      { minQuantity: '', unitPrice: '' },
      { minQuantity: '', unitPrice: '' },
    ]);
  });

  it('preserves explicit minStockAlert and maps null to blank form / null payload', () => {
    const withCustom = productToForm({
      id: 'p1',
      sku: 'PD001',
      name: 'สินค้า A',
      minStockAlert: 15,
      priceLevel1: 100,
    });
    expect(withCustom.minStockAlert).toBe('15');

    const withDefault = productToForm({
      id: 'p2',
      sku: 'PD002',
      name: 'สินค้า B',
      minStockAlert: null,
      priceLevel1: 100,
    });
    expect(withDefault.minStockAlert).toBe('');

    expect(
      productToApiPayload({ id: 'p1', sku: 'PD001', name: 'สินค้า A', minStockAlert: 15, priceLevel1: 100 }).minStockAlert,
    ).toBe(15);
    expect(
      productToApiPayload({ id: 'p2', sku: 'PD002', name: 'สินค้า B', minStockAlert: null, priceLevel1: 100 }).minStockAlert,
    ).toBeNull();
  });

  it('resolves barcode sticker data for BARCODE vs SKU and wholesale PRICE_LEVEL / QTY_STEPS / BOTH', () => {
    const baseItem: StickerQueueItem = {
      queueId: 'q1',
      product: {
        id: 'p1',
        name: 'ห่วงยางแฟนซี',
        sku: 'PD68000373',
        unit: 'ชิ้น',
        priceLevel1: 89,
        priceLevel2: 75,
        barcodes: [{ barcode: '8858711813097' }],
        wholesalePrices: [{ minQuantity: 6, unitPrice: 72 }],
      },
      unitKey: 'base',
      codeSource: 'BARCODE',
      selectedBarcode: '8858711813097',
      copies: 2,
    };

    const byBarcode = resolveStickerData(baseItem, { ...DEFAULT_BARCODE_LABEL_CONFIG, wholesaleSource: 'BOTH' }, 'ร้านปุริม');
    expect(byBarcode.codeValue).toBe('8858711813097');
    expect(byBarcode.retailText).toBe('ปลีก ฿89');
    expect(byBarcode.wholesaleTexts).toEqual(['ส่ง ฿75', '6+ ชิ้น ฿72']);

    const bySku = resolveStickerData(
      { ...baseItem, codeSource: 'SKU' },
      { ...DEFAULT_BARCODE_LABEL_CONFIG, wholesaleSource: 'PRICE_LEVEL', wholesalePriceLevel: 2 },
      'ร้านปุริม',
    );
    expect(bySku.codeValue).toBe('PD68000373');
    expect(bySku.wholesaleTexts).toEqual(['ส่ง ฿75']);

    const byQtySteps = resolveStickerData(
      baseItem,
      { ...DEFAULT_BARCODE_LABEL_CONFIG, wholesaleSource: 'QTY_STEPS' },
      'ร้านปุริม',
    );
    expect(byQtySteps.wholesaleTexts).toEqual(['6+ ชิ้น ฿72']);
  });

  it('formats shift slip transfer accounts using accountName without ever exposing accountNumber', () => {
    const accounts = [
      {
        bankAccountId: 'b1',
        bankName: 'กสิกรไทย',
        bankCode: 'KBANK',
        accountNumber: '555-2-11223-3',
        accountName: 'บจก. ร้านปุริม (หลัก)',
        salesAmount: 500,
        debtAmount: 200,
        total: 700,
      },
      {
        bankAccountId: 'b2',
        bankName: 'ไทยพาณิชย์',
        bankCode: 'SCB',
        accountNumber: '888-9-44556-6',
        accountName: 'นายปุริม ใจดี',
        salesAmount: 300,
        debtAmount: 0,
        total: 300,
      },
    ];
    expect(formatSlipTransferAccountName(accounts[0], accounts)).toBe('บจก. ร้านปุริม (หลัก)');
    expect(formatSlipTransferAccountName(accounts[0], accounts)).not.toContain('555-2-11223-3');

    // Duplicate accountName across two banks appends bankName (still never accountNumber)
    const dup = [
      { ...accounts[0], accountName: 'ร้านปุริม' },
      { ...accounts[1], accountName: 'ร้านปุริม' },
    ];
    expect(formatSlipTransferAccountName(dup[0], dup)).toBe('ร้านปุริม (กสิกรไทย)');
    expect(formatSlipTransferAccountName(dup[1], dup)).toBe('ร้านปุริม (ไทยพาณิชย์)');
  });

  it('tracks multiple unknown barcode scans until explicitly dismissed', () => {
    useUnknownScanStore.getState().dismissAll();
    useUnknownScanStore.getState().reportScan('9990001112223');
    useUnknownScanStore.getState().reportScan('9990001112223');
    useUnknownScanStore.getState().reportScan('8880001112224');
    const items = useUnknownScanStore.getState().items;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ code: '8880001112224', count: 1 });
    expect(items[1]).toMatchObject({ code: '9990001112223', count: 2 });
    useUnknownScanStore.getState().dismissAll();
    expect(useUnknownScanStore.getState().items).toHaveLength(0);
  });
});
