import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PosCountBadge } from '../PosCountBadge';
import { ReceiptA4Document, type ReceiptA4Data } from '../ReceiptA4PdfModal';
import { paginatePoRows } from '../PurchaseOrderPdfModal';
import { paginateBillingBills } from '@/components/debts/BillingNoteA4Modal';
import { DEFAULT_STORE_SETTINGS, type StoreSettings } from '@/lib/store-settings-storage';
import type { DebtRecord } from '@/lib/types';

const SHOP: StoreSettings = {
  ...DEFAULT_STORE_SETTINGS,
  storeName: 'ร้านปุริมวัสดุ',
  branchName: 'สำนักงานใหญ่',
  storeAddress: '123 ถนนสุขุมวิท กรุงเทพฯ',
  storePhone: '02-000-0000',
  vatEnabled: false,
};

const plainText = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

describe('PosCountBadge', () => {
  it('renders nothing when count <= 0 or NaN', () => {
    expect(renderToStaticMarkup(<PosCountBadge count={0} />)).toBe('');
    expect(renderToStaticMarkup(<PosCountBadge count={-2} />)).toBe('');
    expect(renderToStaticMarkup(<PosCountBadge count={Number.NaN} />)).toBe('');
  });

  it('renders exact count up to 99 and 99+ above 99 with aria-hidden', () => {
    const html5 = renderToStaticMarkup(<PosCountBadge count={5} testId="badge-5" />);
    expect(html5).toContain('aria-hidden="true"');
    expect(html5).toContain('data-testid="badge-5"');
    expect(plainText(html5)).toBe('5');

    const html120 = renderToStaticMarkup(<PosCountBadge count={120} />);
    expect(plainText(html120)).toBe('99+');
  });
});

describe('ReceiptA4Document billing_note mode', () => {
  it('renders itemized A4 billing note titles, non-receipt badge, due date, remaining amount, and billing signatures', () => {
    const data: ReceiptA4Data = {
      orderNumber: 'ORD-20261128-0099',
      createdAt: '2026-11-28T03:00:00.000Z',
      dueDate: '2026-12-28T03:00:00.000Z',
      documentKind: 'billing_note',
      isCreditBill: true,
      customerName: 'บจก. ก่อสร้างไทย',
      userName: 'แคชเชียร์ เอ',
      items: [
        { name: 'ปูนซีเมนต์ปอร์ตแลนด์', quantity: 10, unitName: 'ถุง', unitPrice: 150, lineTotal: 1500 },
      ],
      subtotal: 1500,
      billDiscountAmount: 0,
      vatAmount: 0,
      totalAmount: 1500,
      paidAmount: 500,
      remainingDebt: 1000,
      outstandingAmount: 1000,
      paymentMethod: 'ค้างชำระ (เงินเชื่อ)',
    };

    const t = plainText(renderToStaticMarkup(<ReceiptA4Document data={data} settings={SHOP} />));
    expect(t).toContain('ใบวางบิล / ใบแจ้งหนี้');
    expect(t).toContain('BILLING NOTE / INVOICE');
    expect(t).toContain('ไม่ใช่ใบเสร็จรับเงิน');
    expect(t).toContain('ยอดวางบิล / ค้างชำระสุทธิ');
    expect(t).toContain('1,000.00');
    expect(t).toContain('ผู้รับวางบิล');
    expect(t).toContain('ผู้วางบิล');
  });
});

describe('paginatePoRows (A4 Purchase Order pagination)', () => {
  it('keeps short POs (<= 8 items) on a single A4 page including summary', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({
      name: `สินค้า ${i + 1}`,
      sku: `88500000000${i}`,
      quantity: 2,
      unitCost: 100,
    }));
    const pages = paginatePoRows(items, { showSupplierCode: false, showVat: false });
    expect(pages).toHaveLength(1);
    expect(pages[0]).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('splits 15 items across multiple A4 pages so summary + signatures never overflow 297mm', () => {
    const items = Array.from({ length: 15 }, (_, i) => ({
      name: `สินค้าวัสดุก่อสร้างรายการยาวที่ ${i + 1} ขนาดมาตรฐานโรงงาน`,
      docCode: `SUP-CODE-${i + 1}`,
      sku: `88512345678${String(i).padStart(2, '0')}`,
      quantity: 5,
      unitCost: 250,
      vatType: 'EXCLUDED',
      vatRate: 7,
    }));
    const pages = paginatePoRows(items, { showSupplierCode: true, showVat: true, hasNotes: true });
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages.flat()).toEqual(Array.from({ length: 15 }, (_, i) => i));
  });
});

describe('paginateBillingBills (Multi-bill A4 Billing Note pagination)', () => {
  const makeBill = (i: number): DebtRecord => ({
    orderId: `ord-${i}`,
    orderNumber: `ORD-00${i}`,
    orderDate: '2026-11-28T00:00:00.000Z',
    customerId: 'cust-1',
    customerName: 'ลูกค้า A',
    customerType: 'COMPANY',
    totalAmount: 1000,
    paidAmount: 0,
    remainingDebt: 1000,
    progressPercent: 0,
    status: 'UNPAID',
    installments: [],
  });

  it('keeps 5 unpaid bills on 1 page and splits 20 unpaid bills into 2 pages', () => {
    expect(paginateBillingBills(Array.from({ length: 5 }, (_, i) => makeBill(i)))).toHaveLength(1);
    const twoPages = paginateBillingBills(Array.from({ length: 20 }, (_, i) => makeBill(i)));
    expect(twoPages).toHaveLength(2);
    expect(twoPages.flat()).toHaveLength(20);
  });
});
