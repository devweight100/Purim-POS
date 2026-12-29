import { apiFetch } from './api';
import type { ApiBankAccount } from './types';

export interface BankAccount {
  id: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  branch?: string | null;
  qrImageUrl?: string | null;
  qrCodeUrl?: string | null;
  /** PromptPay ID: when set, payment screens generate a QR with the amount locked instead of the image. */
  promptpayType?: string | null;
  promptpayId?: string | null;
  /** bank of the account (shared/src/thai-banks.ts); null = older account (the badge infers it from bankName) */
  bankCode?: string | null;
  /** owner's own logo image (data URL); shown instead of the built-in badge */
  logoUrl?: string | null;
  color?: string;
  isDefault?: boolean;
  /** false = "เลิกใช้": kept so old bills / shifts show its name, never offered for a payment (docs/bank-account-delete.md) */
  isActive?: boolean;
}

/**
 * Bank accounts live on the server only. This module keeps the last server response in memory
 * (never in localStorage) so modals can read it synchronously; ClientDbSync refreshes it.
 */
let lastServerAccounts: BankAccount[] = [];
let syncPromise: Promise<BankAccount[]> | null = null;

export function normalizeBankAccount(a: ApiBankAccount | null | undefined, idx = 0): BankAccount {
  const qr = a?.qrImageUrl ?? a?.qrCodeUrl ?? null;
  return {
    id: String(a?.id || `bank_${idx}`),
    bankName: String(a?.bankName || ''),
    accountName: String(a?.accountName || ''),
    accountNumber: String(a?.accountNumber || ''),
    branch: a?.branch ?? null,
    qrImageUrl: qr,
    qrCodeUrl: qr,
    promptpayType: a?.promptpayType ?? null,
    promptpayId: a?.promptpayId ?? null,
    bankCode: a?.bankCode ?? null,
    logoUrl: a?.logoUrl ?? null,
    color: a?.color || '#3b82f6',
    isDefault: Boolean(a?.isDefault),
    isActive: a?.isActive !== false,
  };
}

/** Remember a server response (called by api.bankAccounts.getAll). */
export function rememberServerBankAccounts(rows: ApiBankAccount[] | null | undefined): BankAccount[] {
  lastServerAccounts = Array.isArray(rows) ? rows.map((a, idx) => normalizeBankAccount(a, idx)) : [];
  return lastServerAccounts;
}

/** Bank accounts from the server. Throws when the server cannot be reached. */
export async function fetchBankAccountsFromBackend(): Promise<BankAccount[]> {
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    try {
      return rememberServerBankAccounts(await apiFetch<ApiBankAccount[] | null>('/bank-accounts'));
    } finally {
      syncPromise = null;
    }
  })();
  return syncPromise;
}

/** Accounts a payment / refund may go to (retired ones are only for naming old records). */
export function activeBankAccounts<T extends { isActive?: boolean }>(rows: T[] | null | undefined): T[] {
  return (rows || []).filter((a) => a.isActive !== false);
}

/** Last list the server returned in this session (empty until the first successful fetch). */
export function loadBankAccounts(): BankAccount[] {
  return lastServerAccounts;
}
