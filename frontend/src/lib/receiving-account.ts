/**
 * "เข้าบัญชี" text of the bank account a transfer / QR went into (docs/transfer-receipts-report.md):
 * "กสิกรไทย 123-4-56789-0 (ร้านปุริม)". The full number: the customer checks it against their own slip.
 */
export function receivingAccountLabel(b: { bankName?: string | null; accountNumber?: string | null; accountName?: string | null } | null | undefined): string | undefined {
  if (!b || (!b.bankName && !b.accountNumber)) return undefined;
  const head = [b.bankName, b.accountNumber].filter(Boolean).join(' ');
  return b.accountName ? `${head} (${b.accountName})` : head;
}
