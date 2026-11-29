# Shift Summary Multi-Bank Transfer Breakdown & Combined Debt-Collection Transfer Total

Owner request (2026-11-29):
> "รับเงินโอนในกะมาหลายบัญชี แต่พอใบสรุปกะออกมา ออกมารวมเป็นบัญชีเดียว แถมไม่มียอดรวมที่รับเงินโอนทั้งจากการชำระเงินเชื่อของลูกค้าที่ลงมาให้เข้ากะนี้รวมมาให้ดูด้วยต้องมาบวกเอง ทำให้สับสน"

## Root Causes

1. **Client-side single-bank overwrite in `CloseShiftModal.tsx`**:
   - When closing a shift on POS, `CloseShiftModal` built a local `bankAccountBreakdown` containing a single item `[ { accountLabel: availableBanks[0], amount: qrSales + transferSales } ]` and then overwrote the server reply with `dataForReport = { ...fromServer, bankAccountBreakdown: dataForReport.bankAccountBreakdown }`.
   - Even when multiple bank accounts received transfers (`payments.bank_account_id`), the closed-shift slip always lumped the entire `qrSales + transferSales` amount under `availableBanks[0]`.
2. **Backend `ShiftsService` did not return per-bank transfer figures or a combined transfer total**:
   - `GET /shifts/:id/summary`, `GET /shifts/current`, `POST /shifts/open`, and `GET /shifts/history` returned aggregate `qrSales`, `transferSales`, and `debtCollectionQrTransfer`, without grouping transfers by receiving bank account (`bank_account_id` / `MoneyAccount.bankAccountId`) or returning `transferGrandTotal` (`qrSales + transferSales + debtCollectionQrTransfer`).
   - On `/shifts` (`ShiftsHistoryPage`), raw `/shifts/history` rows were passed directly into `ShiftSummaryPdfModal` without `mapServerShiftToSummary`, so mid-shift / reprinted slips showed no per-bank lines at all (and also missed `cashInExcludesDebt`, showing cash debt receipts as generic `+ นำเงินเข้า`).
3. **No combined transfer reconciliation block on `ShiftSummaryPdfModal` or `CloseShiftModal`**:
   - Cashiers and managers reconciling bank statements at shift close had to manually add `QR พร้อมเพย์` + `โอนเงิน` (from POS sales) + `QR / โอน` (from `รับชำระหนี้` assigned to this shift), with no per-account combined breakdown.

## Design & Implementation

### 1. Backend (`backend/src/shifts/shifts.service.ts`)
- Added pure, unit-tested helpers (`isTransferMethod`, `isCountedShiftOrder`, `orderTransferLines`, `groupTransfersByBank`) and batched `nonCashExtras(db, shifts)` (used by both `getShiftSummary` and `getShiftHistory` in a fixed number of queries, avoiding N+1 queries on 100-row history pages):
  - **POS sales transfers (`QR_PROMPTPAY` | `TRANSFER`)**: uses `payments.bank_account_id` recorded on each payment line of counted shift orders (`COMPLETED`, or `VOIDED` after `shift.closedAt`). For older/unassigned payments where `bank_account_id` is `null`, inspects live (unreversed) `SALE` bank `money_transactions` for that order; if none exist, falls back to the store's default bank account (matching `finance/ledger.ts` `bankMoneyAccount`).
  - **Shift debt-collection transfers**: reads non-cancelled, non-cash `debt_payments` with `shift_id = shift.id` (covering both POS debt collections and back-office debt settlements assigned to this shift; excluding `shiftChoice: 'NONE'` and cancelled receipts) and resolves each payment's receiving bank from its `DEBT_RECEIPT` `money_transactions` row (`account.bankAccountId`).
  - **Per-bank grouping (`transferAccounts`)**: returns `{ bankAccountId, bankName, bankCode, accountNumber, accountName, salesAmount, debtAmount, total }[]` ordered by default bank first, then creation order, with any deleted/unknown bank preserved in a trailing `ไม่ระบุบัญชี` bucket so totals always reconcile to the satang.
  - **Totals**: returns `transferSalesTotal` (`qrSales + transferSales`) and `transferGrandTotal` (`transferSalesTotal + debtCollectionQrTransfer`). `expectedCash` in the cash drawer remains untouched by transfers.
- **No database migration needed**: `payments.bank_account_id`, `debt_payments.shift_id`, and `money_transactions` (`ref_type = 'DEBT_PAYMENT'` / `'ORDER'` -> `money_accounts.bank_account_id`) already store the exact receiving bank for both new and historical rows.

### 2. Frontend (`ShiftSummaryPdfModal.tsx`, `CloseShiftModal.tsx`, `shifts/page.tsx`, `UniversalDocumentSearchModal.tsx`, `shift-service.ts`, `shift-store.ts`)
- **`ShiftSummaryPdfModal` (80mm slip & PDF)**:
  - Under **ยอดขายตามช่องทาง**, lists each bank account that received sales transfers (`salesAmount > 0`) separately (`- ธนาคาร... (เลขบัญชี) ยอด`).
  - Under **รับชำระหนี้**, lists each bank account that received shift debt transfers (`debtAmount > 0`) separately under `QR / โอน`.
  - Added **สรุปเงินโอนเข้าบัญชีในกะนี้** whenever the shift has any transfer activity:
    - `โอนจากการขายหน้าร้าน` (`transferSalesTotal`)
    - `โอนรับชำระลูกหนี้เข้ากะนี้` (`debtCollectionQrTransfer`, when `> 0`)
    - Per-bank combined total (`total`), plus `(ขาย X + รับหนี้ Y)` sub-line when a bank account received both sales and debt transfers in the same shift
    - Bold **`รวมเงินโอนเข้ากะนี้ทั้งหมด`** (`transferGrandTotal`)
  - Added `pr-12` on `DialogHeader` so the `#SHxxxx-xxxx` badge never touches the dialog close (`X`) button, and `gap-2` (`8px`) on toolbar buttons.
- **`CloseShiftModal`**:
  - Removed the `bankAccountBreakdown` overwrite when `api.shifts.getSummary` succeeds (`offlineBreakdown` is used strictly when offline and `transferAccounts` is unavailable).
  - Added a live **`เงินโอนเข้าบัญชีในกะนี้ (ไม่เกี่ยวกับเงินสดลิ้นชัก)`** summary card showing `transferGrandTotal`, `ขายโอน/QR`, `รับชำระลูกหนี้โอนเข้ากะนี้`, and per-bank totals before the cashier closes the shift, while keeping the counted-cash input and primary buttons pinned outside the scroll area so `1093x614` requires zero scrolling to type and press `Enter`.
- **`/shifts` (`ShiftsHistoryPage`) & `UniversalDocumentSearchModal`**:
  - Mapped `/shifts/history` rows through `mapServerShiftToSummary` and hydrated `api.shifts.getSummary(sh.id)` on document search so every entry point renders the exact same per-bank breakdown and cash-drawer lines.

## What Was Not Changed
- `desktop/` (Electron client) was not touched — client PCs do **not** need a desktop reinstall; updating the server delivers the fix to every terminal automatically.
- Database schema was not modified (no new Prisma migration required).
