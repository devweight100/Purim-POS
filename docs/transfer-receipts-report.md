# Transfers by customer and receiving account; the account on debt receipts (2026-12-30)

Owner: "ทำรายงานรับเงินตามช่องทางชำระให้หน่อย แสดงมาเลยว่าลูกค้าคนไหนโอนเงินเข้าบัญชีไหนบ้าง ในเอกสารรับชำระหนี้ก็ให้ระบุ
เลขบัญชีด้วยว่าโอนเข้าบัญชีไหน".

## Report: รายงาน > ช่องทางชำระ > "รายการเงินโอนเข้าบัญชี"

- Below the per-account summary ("สรุปยอดเงินโอนและ QR แยกตามบัญชีธนาคารที่รับเงิน"): one line per transfer / QR in the
  range: date and time, document (bill number, or debt receipt RC… with its bill, or credit note CN… of a transfer
  refund), customer ("ลูกค้าทั่วไป" for walk-ins), channel and reference, the bank and account number it went into,
  and the amount (refunds negative).
- Filter by account (with the number of lines of each) and search by customer / document; the footer shows the shown
  lines and their total, so one account's lines can be ticked against its bank statement. "Excel" downloads the
  shown lines (with bank, account number, account name).
- The account is resolved as in the summary (stored account → ledger entry → default account), so an account's lines
  add up to its summary row. Cancelled debt receipts and voided / refunded bills are left out. At most 2,000 lines
  (the newest); the footer says when there were more.
- Backend: `transferReceiptsSql` (`reports/report-sql.ts`), returned as `transferReceipts` with `tab=payments`.
  Frontend: `components/reports/TransferReceiptsTable.tsx`.

## Debt receipts

- `debt_payments.bank_account_id` (migration `20270109000000_debt_payment_bank_account`): the receiving account of a
  QR / transfer debt payment, set when it is taken; older payments got it from their ledger entry. Payments come
  back with `bankAccount { bankName, accountNumber, accountName }` (`PAYMENT_INCLUDE`).
- The 80 mm slip prints "บัญชีรับเงิน: ไทยพาณิชย์ 903-123456-7 (ชื่อบัญชี)" also on reprints (it was only shown right after
  paying); the A4 installment receipt shows "• โอนเงิน · เข้าบัญชี …" under รายละเอียดการชำระเงิน, even when the
  shop turned payment details off for other receipts.
- An account a debt payment went into counts as used: deleting it retires it (docs/bank-account-delete.md).

## Tests

- Backend store-flow: "a transfer receipt names the account it went into; the payments report lists who transferred
  into which account" (payment + detail carry the account, report line, lines add up to the summary rows, a
  cancelled receipt leaves the list).
- Playwright `e2e/102-transfer-receipts.spec.ts` (slip + A4 show the account; report row, account filter, search, no
  sideways scroll at 1366 / 1920 / 1093). Vitest `receiving-account.test.ts`.
