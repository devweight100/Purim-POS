'use client';

import { apiFetch } from './api';
import { ensureCustomer } from './customer-service';
import { orderToA4Data, paymentMethodLabel } from './receipt-mapper';
import type { ReceiptA4Data } from '@/components/pos/ReceiptA4PdfModal';
import type { ApiOrderLike, DebtPaymentInstallment, DebtRecord } from './types';

interface DebtDetailResponse {
  id: string;
  orderId: string;
  dueDate?: string | null;
  totalDebt?: number | string;
  paidAmount?: number | string;
  remainingAmount?: number | string;
  customer?: {
    id?: string;
    name?: string;
    phone?: string | null;
    address?: string | null;
    profile?: {
      companyName?: string;
      taxId?: string;
      taxAddress?: string;
      branchName?: string;
    } | null;
  } | null;
  order?: ApiOrderLike | null;
}

function customerFromDebt(debtRecord: DebtRecord | null | undefined, apiCust?: DebtDetailResponse['customer']) {
  const prof = apiCust?.profile && typeof apiCust.profile === 'object' ? apiCust.profile : {};
  return {
    name: apiCust?.name || debtRecord?.customerName || undefined,
    phone: apiCust?.phone || debtRecord?.customerPhone || undefined,
    address: prof?.taxAddress || apiCust?.address || debtRecord?.taxAddress || undefined,
    taxId: prof?.taxId || debtRecord?.taxId || undefined,
    companyName: prof?.companyName || debtRecord?.companyName || undefined,
    branchName: prof?.branchName || undefined,
  };
}

/**
 * Fetch an order for A4 rendering. Tries `GET /orders/:id` first, falling back to `GET /debts/:orderId`
 * so users who only hold `MANAGE_DEBTS` on `/debts` can still print A4 receipts and billing notes.
 */
export async function fetchOrderForA4(
  orderId: string,
  debtRecord?: DebtRecord | null,
): Promise<{ order: ApiOrderLike; dueDate?: string; paidAmount?: number; remainingAmount?: number; customer?: ReturnType<typeof customerFromDebt> }> {
  try {
    const detail = await apiFetch<DebtDetailResponse>(`/debts/${encodeURIComponent(orderId)}`);
    if (detail?.order) {
      return {
        order: detail.order,
        dueDate: detail.dueDate || debtRecord?.dueDate,
        paidAmount: detail.paidAmount !== undefined ? Number(detail.paidAmount) : debtRecord?.paidAmount,
        remainingAmount: detail.remainingAmount !== undefined ? Number(detail.remainingAmount) : debtRecord?.remainingDebt,
        customer: customerFromDebt(debtRecord, detail.customer),
      };
    }
  } catch {
    // Not a credit debt order or unreachable via /debts: fall back to /orders/:id
  }

  const order = await apiFetch<ApiOrderLike>(`/orders/${encodeURIComponent(orderId)}`);
  const cust = await ensureCustomer(typeof order?.customerId === 'string' ? order.customerId : debtRecord?.customerId).catch(() => null);
  return {
    order,
    dueDate: debtRecord?.dueDate,
    paidAmount: debtRecord?.paidAmount,
    remainingAmount: debtRecord?.remainingDebt,
    customer: cust
      ? {
          name: cust.name,
          phone: cust.phone,
          address: cust.taxAddress || cust.address,
          taxId: cust.taxId,
          companyName: cust.companyName,
          branchName: cust.branchNumber,
        }
      : debtRecord
      ? customerFromDebt(debtRecord)
      : undefined,
  };
}

/** Build A4 Receipt (or itemized Billing Note when unpaid credit) from an order ID. */
export async function buildOrderA4ById(
  orderId: string,
  opts: { isReprint?: boolean; asBillingNote?: boolean; debtRecord?: DebtRecord | null } = {},
): Promise<ReceiptA4Data> {
  const { order, dueDate, paidAmount, remainingAmount, customer } = await fetchOrderForA4(orderId, opts.debtRecord);
  const base = orderToA4Data(order, {
    isReprint: opts.isReprint ?? true,
    customer,
  });
  if (opts.asBillingNote) {
    const total = base.totalAmount;
    const paid = paidAmount ?? Math.max(0, total - (base.outstandingAmount ?? total));
    const rem = remainingAmount ?? Math.max(0, total - paid);
    return {
      ...base,
      documentKind: 'billing_note',
      isCreditBill: true,
      isCopy: false,
      dueDate,
      paidAmount: paid,
      remainingDebt: rem,
      outstandingAmount: rem,
    };
  }
  return base;
}

/** Build A4 Installment Receipt (`ใบเสร็จรับเงินค่างวด ขนาด A4`) for a specific debt payment installment. */
export async function buildDebtInstallmentA4(
  debtRecord: DebtRecord,
  inst: DebtPaymentInstallment,
): Promise<ReceiptA4Data> {
  const { order, customer } = await fetchOrderForA4(debtRecord.orderId, debtRecord);
  const base = orderToA4Data(order, {
    isReprint: false,
    customer,
  });
  return {
    ...base,
    documentKind: 'receipt',
    isCreditBill: true,
    isInstallmentReceipt: true,
    installmentNo: inst.installmentNo,
    installmentAmount: inst.amountPaid,
    totalOrderAmount: debtRecord.totalAmount,
    accumulatedPaid: inst.previousPaid + inst.amountPaid,
    remainingDebt: inst.remainingAfter,
    installmentDate: inst.paymentDate,
    isCopy: false,
    outstandingAmount: undefined,
    cashReceived: undefined,
    changeAmount: undefined,
    userName: inst.cashierName || base.userName,
    paymentMethod: paymentMethodLabel(inst.paymentMethod),
    payments: [
      {
        method: inst.paymentMethod,
        amount: inst.amountPaid,
        referenceNo: inst.referenceNo,
        accountLabel: inst.accountLabel,
      },
    ],
  };
}

/** Build Full Paid Credit Receipt (`ใบเสร็จรับเงินยอดครบทั้งหมด ขนาด A4`) once a credit bill is 100% settled. */
export async function buildDebtFullPaidA4(debtRecord: DebtRecord): Promise<ReceiptA4Data> {
  const { order, customer } = await fetchOrderForA4(debtRecord.orderId, debtRecord);
  const base = orderToA4Data(order, {
    isReprint: false,
    customer,
  });
  return {
    ...base,
    documentKind: 'receipt',
    isCreditBill: false,
    outstandingAmount: 0,
    paymentMethod:
      debtRecord.installments && debtRecord.installments.length > 0
        ? `ชำระเงินเชื่อครบ (${debtRecord.installments.length} งวด)`
        : base.paymentMethod,
  };
}
