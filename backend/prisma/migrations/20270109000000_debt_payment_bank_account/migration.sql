-- The bank account a QR / transfer debt payment went into, on the payment itself (docs/transfer-receipts-report.md):
-- the debt receipt prints it and the transfer report lists it. Older payments get it from their ledger entry.
ALTER TABLE "debt_payments" ADD COLUMN "bank_account_id" TEXT;

CREATE INDEX "debt_payments_bank_account_id_idx" ON "debt_payments"("bank_account_id");

UPDATE "debt_payments" d
SET "bank_account_id" = led."bank_account_id"
FROM (
  SELECT DISTINCT ON (mt."ref_id") mt."ref_id", ma."bank_account_id"
  FROM "money_transactions" mt
  JOIN "money_accounts" ma ON ma."id" = mt."account_id"
  WHERE mt."ref_type" = 'DEBT_PAYMENT' AND mt."type"::text = 'DEBT_RECEIPT' AND mt."direction"::text = 'IN'
    AND ma."type"::text = 'BANK' AND ma."bank_account_id" IS NOT NULL
  ORDER BY mt."ref_id", mt."created_at" ASC
) led
WHERE led."ref_id" = d."id" AND d."payment_method"::text <> 'CASH' AND d."bank_account_id" IS NULL;

ALTER TABLE "debt_payments" ADD CONSTRAINT "debt_payments_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
