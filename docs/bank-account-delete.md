# Delete a shop bank account ("เลิกใช้" when it has history)

Owner 2026-12-29: "ทำให้ลบ บัญชีธนาคารได้ด้วย เพราะมีบัญชีที่เลิกใช้ด้วย".

## Before

- `DELETE /bank-accounts/:id` already existed. It refused an account with any ledger row ("ลบบัญชีนี้ไม่ได้ เพราะมีรายการ
  รับ-จ่ายเงินผูกอยู่"), so almost every real account could not be removed.
- It also did not check bill payments (`payments.bank_account_id`) or return refunds (`order_returns.bank_account_id`).
  Those are plain ids without a foreign key, so an account named only by them could be deleted and leave old bills
  pointing at nothing.

## Now

`DELETE /bank-accounts/:id` (MANAGE_SETTINGS, ADMIN / MANAGER) returns `{ id, deleted, retired }`.

- **Never used** (no ledger row, expense, recurring rule, reconciliation, bill payment, return refund or debt receipt names it — the debt receipt since 2026-12-30, docs/transfer-receipts-report.md):
  the account and its ledger account are deleted (`deleted: true`).
- **Used:** the account is **"เลิกใช้"** (`retired: true`). Nothing is deleted:
  - Its ledger `MoneyAccount` gets `isActive = false`. This is the same "closed account" flag the finance page
    already uses, so no database change is needed. If the account had no ledger account yet, a closed one is made.
  - The ledger balance must be 0, as for any closed account. Otherwise it is refused with "เลิกใช้บัญชีนี้ไม่ได้ ยังมี
    ยอดคงเหลือในระบบ ฿… — ย้ายเงินออก หรือปรับยอดให้ตรงจริงที่หน้าบัญชีการเงินก่อน", and nothing changes.
  - Old bills, shifts, statements and reports keep showing its name and number.
- **The default account:** if the account being deleted or retired was the default, the default moves to the oldest
  active account. A retired account cannot be made the default ("…เลิกใช้แล้ว กด \"กลับมาใช้\" ก่อน…").
- **Calling it again:** a second delete of a retired account changes nothing.
- **`PATCH /bank-accounts/:id/reactivate`** ("กลับมาใช้") opens the ledger account again.

`GET /bank-accounts` returns every account with `isActive`. Retired accounts stay in the list so screens can still
name old payments.

## Where a retired account is hidden

`activeBankAccounts()` (`lib/bank-account-storage.ts`) is used wherever money is received or paid. A retired account
is not offered in:

- the POS payment window;
- bill share / transfer QR;
- debt payment;
- supplier payment;
- claim refund;
- return refund;
- the cash drawer.

The LINE shop's PromptPay QR also skips a retired account (`online-shop.service.ts paymentFor`).

Places that only name or count old money still use the full list: bill payment lists, closing a shift, the shift
summary, and checkout's known-bank check.

## Accounts page

- **⋯ → "ลบบัญชีนี้":** the confirmation explains that a used account is retired, not deleted, and that its balance
  must be 0. The toast then says either "ลบบัญชี … แล้ว" or "เลิกใช้บัญชี … แล้ว (เก็บไว้ในประวัติ)".
- **A retired card:** it is listed last and greyed, with the badge "เลิกใช้แล้ว" (`account-retired`) and the button
  "กลับมาใช้" (`account-reactivate`). It has no ⋯ menu and no "ตั้งเป็นบัญชีหลัก".

## Tests

- **Backend** (store-flow "bank account delete"):
  - an unused account is deleted, and a cashier gets 403;
  - a used account with a balance is refused; once the balance is adjusted to 0 it is retired;
  - after retiring, the default moved, the ledger account is closed, set-default is refused, a second delete is a
    no-op, and reactivate works.
- **Playwright 101:** both cases on the accounts page, then "กลับมาใช้".
- **Playwright 35** (POS transfer choice) now compares against the active accounts. A retired account from 101 stays
  in `GET /bank-accounts`, but the POS correctly does not offer it.
