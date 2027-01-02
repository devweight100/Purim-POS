# Purim POS Project Status

Last updated: 2026-11-29

## Goal

Make the POS production-ready by using PostgreSQL/backend APIs as the source of truth for business data. Browser storage should be limited to UI preferences, auth/session state, and explicit offline cache only.

## Current Architecture

- Frontend: Next.js app in `frontend/`
- Backend: NestJS API in `backend/`
- Database: PostgreSQL through Prisma (`backend/prisma/schema.prisma`)
- Offline cache: IndexedDB in `frontend/src/lib/offline-db.ts` for product lookup and offline order queue
- Real-time multi-terminal sync: `frontend/src/components/common/ClientDbSync.tsx` polls and synchronizes shared business state across all terminals every 15 seconds and on window focus/online events.

## Completed In This Session

- Product CSV import now keeps product code/SKU separate from barcode.
- Scientific notation identifiers such as `8.85871E+12` are normalized before import.
- Duplicate import logic now primarily matches by SKU. Barcode matching is only used when an imported row has no SKU.
- Conflicting duplicate barcodes inside the same import file are skipped so PostgreSQL unique barcode constraints do not merge unrelated SKUs or fail the import.
- Product list barcode display now reads barcodes from multiple supported shapes (`barcodes`, `units`, direct `barcode`, etc.).
- Bulk product delete was added to the product list.
- Admin Panel now has a guarded "clear all products" action.
- Product list now avoids overriding backend-formatted products with `custom_products` after successful backend imports.
- Added PostgreSQL-backed persistence for product packaging units, product images, product wholesale price steps, and supplier-specific cost entries (`ProductSupplier`).
- Product create/update/list APIs now persist and return `packagingUnits`, `images`, `wholesalePrices`, `suppliers`, and `supplierEntries`.
- Product create/edit UI now saves product packaging units, images, and wholesale prices to backend first. Browser storage is only used as an emergency fallback when backend save fails.
- Admin "clear all products" now calls a backend `DELETE /api/products` endpoint guarded by `@Roles('ADMIN')` before clearing browser product caches.
- Store settings are now backend-first. The settings page loads/saves through `/api/settings` (mutation endpoints guarded by `@Roles('ADMIN', 'MANAGER')`), while localStorage remains a mirror for synchronous receipt/PDF rendering.
- Added database fields for settings used by the UI: `branch_name`, `receipt_header`, and `vat_rate`.
- Added PostgreSQL-backed cash movement tracking for shifts through `cash_movements` and `POST /api/shifts/:id/cash-movements`.
- Shift summaries now separate `qrSales` (`QR_PROMPTPAY`), `transferSales` (`TRANSFER`), `cashOut` (general drawer outs), and `cashRefunds` (claim/void cash refunds) with zero double-deduction, and preserve closed shifts' historical cash counts.
- Order checkout, order void, PO receiving, and claim exchanges now record `STOCK_OUT_POS`, `STOCK_IN_VOID`, `STOCK_IN_PO`, and `STOCK_OUT_CLAIM` entries in PostgreSQL `audit_logs` so `/api/inventory/movements` is complete across all terminals.
- Blocked payment method edits on orders belonging to already-closed shifts, and required an active open shift when voiding a cash order from a previously closed shift (recording the cash refund on the current open shift).
- Expanded `ClaimsService` and `SupplierReturnsService` to persist full claim resolution metadata, replacement warranty records (`/api/claims/warranties`), claim inventory metadata (`/api/claims/inventory`), and supplier return note items/deductions (`/api/supplier-returns`) in PostgreSQL.
- Enforced server-side RBAC (`RolesGuard`, `@Roles`, `@RequirePermissions`) and live user active/permission verification in `JwtStrategy`.
- Upgraded `ReportsService` (`GET /api/reports/analytics`), `ReportsView.tsx`, and `reports-service.ts` to query full PostgreSQL records without 1,000-order truncation, calculate FIFO batch inventory valuation, and never substitute `basePrice` (selling price) for `costPrice`.
- Added PostgreSQL database backup endpoints (`GET /api/server-control/backups`, `POST /api/server-control/backup`) in `ServerControlService`.

## 2026-11-05 Review Fixes (security, migrations, payables, stock/cost)

- **Auth**: `POST /auth/register` and `PATCH /auth/users/*` now require `ADMIN` (`GET /auth/users` allows ADMIN/MANAGER). The last active ADMIN cannot be demoted or disabled. PINs must be 4-6 digits and unique.
- **JWT secret**: no more `fallback_secret`. `JWT_SECRET` (>= 32 chars) is used if set; otherwise a random secret is generated once into `backend/.jwt-secret` (git-ignored). Existing tokens become invalid after upgrade (users log in again). `JwtStrategy` no longer maps unknown ADMIN tokens to another admin and no longer trusts token claims when the DB is unreachable.
- **Login throttling**: 5 failed password attempts per IP+username, or 5 failed PIN attempts per IP, lock that key for 15 minutes (HTTP 429). In-memory, single backend instance.
- **Migrations**: added `20260901000000_baseline` so `prisma migrate deploy` can build a new database from scratch, and `20261105000000_fix_thai_defaults` (repairs mojibake defaults/rows for `products.unit` and `store_settings.store_name`). Schema comments/defaults re-encoded as UTF-8.
  - **Existing databases must run once:** `npx prisma migrate resolve --applied 20260901000000_baseline` (and `--applied` for any older migration not yet recorded), then `npx prisma migrate deploy`.
- **Payables**: a PO becomes payable only when goods are received (`PARTIALLY_RECEIVED`/`RECEIVED`/`COMPLETED`); payable amount is capped at received value minus paid. `POST /payables/settle-multiple` requires `clientVoucherId` (idempotent). Frontend no longer falls back to local-only vouchers. Credit notes are applied only via payment vouchers: `DeductReturnNoteModal`, the auto-deduct on return-note creation and `POST /supplier-returns/:id/deduct` were removed.
- **Sales/stock**: `CREDIT_DEBT` lines must be > 0 and the debt equals the sum of all credit lines. Units sold beyond stock are costed at `costPrice` or the latest purchase cost, never `basePrice`. Inventory valuation and dashboard low-stock now net negative (oversold) batches.
- Verified on 2026-11-05: backend + frontend build; fresh DB `migrate deploy` matches schema (empty diff); upgrade path of an old DB repairs Thai defaults; API checks (security 10/10, data 12/12) and an Electron desktop run (login lock, open shift, cash sale, duplicate PIN, payables, inventory value, cashier blocked) all passed.
- Follow-up (same day): login page and the "no access" page no longer show or pre-fill default credentials; clicking a PO row now opens the (previously unreachable) PO detail dialog with received value / paid / outstanding and a PDF button; payables show the received value as the bill amount ("จาก PO ฿…" when it differs); fixed React error #310 in `PurchaseOrderPdfModal` (hook after early return) that made the PO PDF crash from every entry point. Verified in the Electron desktop app (5/5 checks).

## 2026-11-06 Review Round 3 (high + medium priority items)

- **Forced password change**: logging in with a known default password/PIN (e.g. `admin123`, `cashier123`, `1234`, `0000`) sets `users.must_change_password`; `JwtAuthGuard` then rejects every API except `/auth/me`, `/auth/change-password`, `/auth/default-pin` with `403 MUST_CHANGE_PASSWORD`. New page `/change-password`; `AuthGuard` redirects there. Default PINs can no longer be assigned.
- **Permissions**: only the shift owner (or ADMIN/MANAGER) can close a shift or add cash movements. `POST /inventory/stock-batch` needs `MANAGE_INVENTORY` and goes through the audited adjustment path. `/claims` needs `MANAGE_CLAIMS` or `POS_SELL` (claim-inventory writes need `MANAGE_CLAIMS`/`MANAGE_INVENTORY`); `/supplier-returns` needs `MANAGE_CLAIMS` or `MANAGE_PURCHASES`.
- **Price floor**: checkout rejects a unit price below the lowest configured price (price levels, packaging-unit prices, applicable wholesale steps) unless the user is ADMIN/MANAGER or has `POS_DISCOUNT`/`ALL`.
- **Claims in profit**: exchange claims record the FIFO cost of the replacement and cash/transfer refunds in `customer_claims.metadata.accounting`; `/reports/analytics` returns `claimAccounting` (plus supplier recoveries from DEFECTIVE return-note items). Sales report shows net profit after claims.
- **VAT**: `orders.vat_rate` / `orders.vat_amount` stored per bill (rate from store settings, VAT-inclusive). Cart uses the settings rate instead of a hard-coded 7%. Sales report shows output VAT.
- **localStorage**: PO create/edit/issue/status are API-first (status change limited to DRAFT→ISSUED and cancel). Supplier return-note create/update/cancel/restore/status wait for the backend and roll the local cache back on failure. Debts are never derived from browser-cached bills. Removed unused `components/claims/*SupplierReturn*` modals.
- **Stock adjustments**: FIFO order, cannot reduce below net on-hand stock, audit log records `costValue`.
- **Shift summary**: `cash_movements.category` (`GENERAL` / `REFUND` / `DEBT_PAYMENT`, backfilled) replaces reason-text matching; `CREDIT_NOTE` payments reported separately from credit sales.
- **Payables**: a bill paid up to the received value but still awaiting goods shows "จ่ายครบตามที่รับ (รอรับของ)" instead of PAID.
- **Debts**: due date defaults to the customer's credit terms (30 days); past-due debts become `OVERDUE`; list totals follow the active filters.
- Migration: `20261106000000_password_cash_category_vat`.
- Verified: backend + frontend build; API checks 25/25; headless browser check of the forced password change flow 3/3.

## 2026-11-07 Finance Phase 1 (money accounts, ledger, expenses, transfers)

- New tables (migration `20261107000000_finance_ledger`): `money_accounts` (CASH_DRAWER per terminal, CASH_SAFE, BANK per `bank_accounts` row, CARD_CLEARING), append-only `money_transactions` ledger (reversal rows, never edits), `expense_categories` (10 defaults seeded), `expenses`; `payments.bank_account_id`.
- Automatic postings (same DB transaction as the business action, `backend/src/finance/ledger.ts`):
  - sale: cash → terminal drawer, QR/transfer → selected bank (default bank if none), card → card clearing; void / payment edit → reversal (cross-shift cash refund comes from today's drawer)
  - shift open: float safe → drawer; shift close: over/short row, then counted cash drawer → safe
  - POS cash in/out (`/shifts/:id/cash-movements`) → drawer; debt receipts → drawer or bank; supplier vouchers → chosen account (safe/default bank), cancel → reversal; transfer claim refunds → bank
- `/api/finance/*` (permission `MANAGE_FINANCE`; ADMIN/MANAGER always): accounts + balances, opening balance (once per account), adjust-to-actual with reason, transfers (deposit cash, withdraw cash, exchange, card payout) with cancel, owner capital/draw, expense categories, expenses (receipt image, cancel = reversal), ledger listing, summary (balances + in/out by kind + expenses by category; transfers/openings excluded, reversals netted).
- Moving money into/out of a drawer outside the POS also writes a cash movement on that drawer's open shift, so shift expected cash stays correct; drawers can only be used while a shift is open.
- Frontend: `/finance` page (menu "การเงิน"), POS sends `bankAccountId` for QR payments, debt payment sends the selected bank, supplier payment modal can choose the paying account.
- **Go-live:** set an opening balance for the safe and every bank account on the first day; existing open shifts have no float posted (close and reopen them after upgrading).
- Verified: backend + frontend build; finance API scenario 19/19; headless /finance page check 4/4.

## 2026-11-07 Finance Phase 2 + cashier cash purposes

- POS cash drawer modal: every cash in/out now has a purpose that is posted to the ledger.
  - OUT: store expense (category required → `expenses` row paid from the drawer), cash drop to safe (transfer), deposit to bank (transfer), other
  - IN: change float from safe (transfer), withdrawal / coin exchange from a bank (transfer), other income (`OTHER_INCOME`), other
  - API: `POST /shifts/:id/cash-movements` accepts `purpose`, `expenseCategoryId`, `bankAccountId`; cashiers (`POS_SELL`) can read expense categories.
- `GET /finance/overview`: supplier bills still to pay (received value, by due date: overdue / today / 7 / 30 days / later; due date = PO due date or bill date + supplier credit terms), receivables (debtor count, total, overdue, aging buckets, top debtors), 30-day cash position.
- `GET /finance/summary` adds a `daily` in/out series. `/finance` page shows the overview sections and a daily chart.
- Verified: phase 2 API checks (13, incl. totals matching the debts and payables pages), headless POS drawer + finance page checks 5/5.

## 2026-11-07 Finance Phase 3 (recurring expenses, forecast, P&L, bank reconciliation)

- Migration `20261108000000_finance_phase3`: `recurring_expenses`, `bank_reconciliations`, `money_transactions.reconciled_at / reconciliation_id`.
- Recurring expenses (`/finance/recurring`): monthly / weekly / yearly rules (day 29-31 clamps to month end), reminder days, pay (creates a normal expense from safe/bank, idempotent `clientId`, advances to next occurrence), skip with reason, enable/disable. Overdue + due-soon shown on the finance overview and subtracted from the 30-day position.
- Cash forecast (`/finance/forecast?days=30|60|90`): balances now + customer debts on their due dates − received supplier bills and recurring expenses on their due dates; overdue bills/expenses assumed paid today, overdue receivables excluded (shown separately); daily series, lowest balance, first negative day. Future sales are not projected.
- Profit & loss (`/finance/profit-loss?from&to`): sales incl. VAT − output VAT = revenue; − FIFO COGS = gross profit; − claims (replacement cost + refunds − supplier recovery), − stock write-offs (`STOCK_ADJUST_SUB` cost value), − expenses by category = operating profit; ± other income, shift over/short, account adjustments = net profit. CSV export + print.
- Bank reconciliation (`/finance/reconcile/:accountId`): tick ledger rows found on the statement (or upload the bank CSV for automatic matching by amount ± 3 days), compare cleared balance with the statement balance, optionally book the difference (fees / interest) as a reconciled adjustment. Ticked rows cannot be reconciled twice.
- `/finance` page has tabs: overview, recurring expenses, cash forecast, P&L, bank reconciliation.
- Verified: phase 3 API checks 14/14, headless tab checks 5/5.

## 2026-11-06 Returns, debt receipt cancel, supplier returns from PO, offsite backup, tests

- Migration `20261109000000_returns_debt_cancel_backup`: `order_returns`, `order_return_items`, `orders.returned_amount`, `debt_payments.cancelled_at/cancel_reason/cancelled_by`, `store_settings.backup_offsite_dir`.
- Partial returns (`POST /orders/:id/returns`, same rights as void): choose items/quantities, restock or not (damaged), refund by cash (from the open shift drawer), transfer (bank) or by reducing the bill's debt; refund includes the bill-discount share; points earned are taken back pro rata. Partially returned bills cannot be voided or have payments edited. P&L and the sales report subtract returns (VAT and restocked COGS too). UI: "รับคืนสินค้า" on the orders page.
- Debt receipt cancel (`POST /debts/payments/:id/cancel`, ADMIN/MANAGER): debt goes back up; money leaves the drawer (shift still open) or the safe (shift closed) / bank. Cancelled receipts are excluded from installments. UI: "ยกเลิก" in the debt payment history.
- Return received goods to the supplier: "คืนสินค้าให้บริษัท" on the PO detail opens the supplier return note form linked to that PO (stock is deducted, the credit note is deducted when paying the supplier).
- Offsite backup: every backup is also copied to `store_settings.backup_offsite_dir` (or `BACKUP_OFFSITE_DIR`), keeping the newest 30 (`BACKUP_OFFSITE_KEEP`). Settings page: folder + write test, status, download button. Added the missing `GET /server-control/backup-status` and `POST /server-control/backup-verify` routes. JSON fallback snapshot now includes finance/returns tables.
- Tests: unit (`npx jest`: recurring dates, payable cap, login throttle, price floor) and e2e (`npm run test:e2e` against a NEW empty database whose name contains "test": security, sale, partial return, credit + receipt cancel, shift close, PO/return note/payment, finance totals). `.github/workflows/ci.yml` runs build + unit + e2e with a Postgres service, and frontend type check + build.
- Verified: unit 18/18, e2e 15/15, API backup checks 7/7, headless UI checks 9/9.

## 2026-11-06 Manager approval with PIN (mode 1) + remote-request structure (mode 2)

- Migration `20261110000000_approvals`: `approval_requests`, `orders.approval_id`, `store_settings.approval_rules`.
- Rules (`/approvals/rules/current`, edit ADMIN): max discount % per role (default CASHIER 10%, WAREHOUSE 0%), below-cost needs approval, below-price-floor needs approval. ADMIN and MANAGER never need approval. Discount % = line discounts + bill discount (excluding points and claim discounts) / gross; claim replacement lines are ignored.
- Checkout: when a rule is hit the server answers `409 APPROVAL_REQUIRED` with the reasons and a server-signed ticket (HMAC, 10 min) bound to the exact bill (seller, customer, items, prices, discounts, total). This replaces the old hard block for prices below the floor.
- Mode 1: `POST /approvals/pin { ticket, pin }` — a different user with ADMIN/MANAGER role or `APPROVE_OVERRIDES` permission types their PIN on the till; PIN attempts are throttled. Returns a single-use approval id; the bill is resubmitted with `approvalId`, consumed inside the sale transaction (rejected if the bill changed, expired or already used). The order stores `approvalId`.
- Mode 2 (backend ready, no UI yet): `POST /approvals/requests` (PENDING), `GET /approvals/:id` (poll), `POST /approvals/:id/decide` (approver), realtime event `approval`; consumed the same way.
- UI: PIN pad dialog in the payment screen; `/approvals` page (history + rules); permission `APPROVE_OVERRIDES`.
- Verified: e2e 23/23 (8 approval cases), headless POS approval flow 3/3.

## 2026-11-26 Round: shift hand-over, today by default, bundle picker, delete with replacement, member points (docs/round-shift-today-bundle-replace.md)

- **Shift hand-over bug**: root cause = B's "ใช้กะนี้ต่อที่เครื่องนี้" (BUG-03 recovery for B's shift left on another terminal id) re-keyed the whole PC to B's old terminal id while the PC's own id still held A's open shift; when A logged back in `/shifts/current` found nothing (A's shift looked gone). Now `GET /shifts/terminal-status` + `mine-elsewhere.blockedBy` (continue refused while another user's shift is open on this PC), the open-shift dialog tells B whose shift holds the PC (no counting, logout button), open refusal names the shift / owner; the shift cache is bound to the logged-in user and any sign-out path forgets it; stale `/shifts/current` replies are dropped. Model kept: one open shift per terminal (drawer), shift = user + terminal. Offline outbox sales go to their owner's shift only.
- **Today by default** (Bangkok): dashboard, all report tabs, bills list (+ presets วันนี้/เมื่อวาน/7 วัน/เดือนนี้/ทุกวันที่), shift history, stock card, P&L, mobile bills. `GET /orders?startDate=YYYY-MM-DD` now uses whole Bangkok days (was UTC midnight; one day showed nothing).
- **Bundle items**: type-to-search server picker (`ProductSearchPicker`, keyboard, focuses the quantity); nested bundles / disabled children refused by the server (existing rows kept).
- **Delete a used product with a replacement**: `GET /products/:id/replace-check`, `POST /products/:id/replace` (ADMIN/MANAGER + MANAGE_INVENTORY); stock must be 0; lines keep original name/code (`snapshot_name`/`snapshot_sku`), history repointed in one transaction (sales, returns, online orders, POs, supplier returns, claims, claim stock, warranties, batches, stock-card movements, bundles, suppliers, barcodes optional); `product_replacements` maps late sales (held bills / outbox / online carts). Migration `20261210000000_product_replace`.
- **Member points**: shop-wide rate is the single source (`shared/src/loyalty.ts`), member field used only when > 0, min points per use; POS preview now follows the shop rate (it used hard-coded 500/10/100/1). Migration `20261211000000_shop_point_rates` (data only). **Member Excel import** with preview, all-or-nothing commit, points history `CUSTOMER_POINTS_ADJUST` "นำเข้าคะแนน".

## 2026-11-26 Online orders: full-screen window + step flow (docs/online-orders-flow.md)

- Owner: the order detail made the page scroll long; too many status buttons, unclear what comes after รับงาน; show the steps one at a time, payment any time.
- `frontend/src/lib/online-order-steps.ts` (pure, vitest): steps ใหม่ → รับงาน → จัดของ → จัดเสร็จ → (กำลังส่ง) → เสร็จ, ONE next action, hint, list text, รับเงิน slot state; used by the list, the order window and the POS held-bills sheet.
- Order window is full screen (header, step indicator + "ตอนนี้: ...", items scroll on their own, right panel with total + the รับเงิน slot (disabled "รับงานก่อนจึงรับเงินได้" / open as POS bill / "ชำระแล้ว · บิล ..."), footer: next-step button (focused, Enter), พิมพ์ใบจัดของ from รับแล้ว; far right "แก้ไขรายการ" + "อื่นๆ" menu (claim, ปล่อยงาน, ปลดล็อก/โอน, ปิดออเดอร์เลย, ยกเลิกออเดอร์)). List rows show "→ รอรับงาน / รอจัดของ / รอส่ง / รอรับเงิน ...", ↑/↓ + Enter, Esc returns to the focused row. UI only: server rules, status machine and claim lock unchanged.
- e2e 37 (POS pack arrows) failed on d584aa1 too: the POS catalogue / products page order was the physical row order (`ORDER BY p.ctid`), which changes after updates / vacuum, so the POS search's first result depended on the database's history. Now `created_at, id` (oldest first) in both (`ProductsService.catalogRows` + page query). The spec also typed at 30 ms/key, on the 35 ms scanner-burst edge; now a person's pace. Backend e2e: the LINE link push expectation follows d584aa1 (LIFF link).
- Verified: frontend tsc + eslint 0 errors + vitest 370 + next build; backend tsc + jest 201 + e2e 151/151 on a fresh DB; Playwright full suite 148/148 on a fresh DB (new `43-online-orders-flow` 2; 15 / 16 / 18 / 37 updated); 15+16+18+37+43 run 4x in a row green; 37 alone 3x green after the order fix (failed 2/2 before). After screenshots retaken (rare actions moved to the header). Screenshots before / after (list, detail NEW / ACCEPTED / READY delivery / paid at 1366x768, 1920x1080, 1093x614) in the session scratchpad `online-orders-flow/`.

## 2026-11-27 POS member picker, history name, held-bill delivery note (docs/pos-member-picker.md)

- **POS history showed walk-in for member bills**: orders have no name column (`customer: { name }` from `GET /orders`); the POS history read `customerName` only, which came from the local orders it merged before it became server-only (f979cd8). `lib/order-customer.ts` `orderCustomerName` (member name, else a kept name) used by the history (list, breakdown, search, repeat), the bills page, the detail dialog and the dashboard.
- **Setting `posPickMemberAfterSale`** ("เปิดหน้าเลือกสมาชิกรอไว้หลังรับชำระเงิน", shop-wide like the other POS behaviour settings, default off; migration `20261212000000_pos_member_after_sale`): after a completed sale the member picker opens and waits; typed / scanned member code or phone picks the member, a product scan closes it and goes to the cart, Esc = no member. Off: standby on the scan box as before.
- **Member picker**: larger (920 px, list fills the height), address line per member (ellipsis + tooltip), code / phone, search also by address; ↑/↓/Enter kept; the search keeps the focus against a late scan-box focus.
- **บิลส่งของ** (delivery note): held bills (sheet), held online orders and the cart (Shift+F8) print a "บิลส่งของ (ไม่ใช่ใบเสร็จรับเงิน)" slip (default) or A4 with prices, discounts, fee, total and "ยังไม่ได้ชำระเงิน"; no sale, stock, document number or held-bill change. Online orders: `GET /online-shop/orders/:id/delivery-note`, `POST .../delivery-note/print` (audit `PRINT_DELIVERY_NOTE`, print count). Held-bills sheet total now uses the shared pricing.
- Verified: backend tsc + jest 201 + e2e 153 (fresh DB), migrate diff empty; frontend tsc + eslint 0 errors + vitest 385 + next build; Playwright full suite 154/154 on a fresh DB (new 44, 45). Screenshots before / after in the session scratchpad `pos-member/`.

## 2026-11-27 PO entry grid, pack units on PO lines, category combobox (docs/po-grid-entry.md)

- **PO create / edit = spreadsheet grid**: ลำดับ · รหัส/บาร์โค้ด · ชื่อ · จำนวน · หน่วย · ราคาต่อหน่วย · ส่วนลดต่อหน่วย · ราคารวม, always an empty row at the bottom; Enter in code: exact SKU / barcode / pack barcode picks directly (pack barcode = that unit), else a search popup (server `GET /products/page`) with the typed text, like Enter in the name cell; Enter / Shift+Enter walk the cells; Ctrl+Delete deletes a row; Enter never saves (button / Ctrl+S / Ctrl+Enter). Bill header in two compact rows (dates, supplier bill no., folding notes now saved), slim one-row footer; VAT column only on demand.
- **Pack units on PO lines** (migration `20261213000000_po_item_units`, additive: `unit_id`, `unit_name`, `unit_factor` default 1): quantity / price / received qty in the line's unit, unit decided by the server from the product's packs; receiving adds qty x factor base units at cost per base unit; money figures (payables, finance, item-total trigger) unchanged because they use the line's own unit; purchases report receipts and the supplier-return PO list convert to base units; PDF / detail show "2 ลัง". Old lines = base unit.
- **Per-unit discount** `discountType: 'unit'` in shared po-calc ("5" = 5 baht per unit, "5%" = percent); server validates. **Default price** `GET /purchase-orders/last-prices` + shared `defaultPoUnitPrice` (same unit from this supplier -> other unit converted -> cost x factor). `GET /products/page?exact=1`.
- Product form category = searchable combobox (`components/common/SearchableSelect.tsx`).
- No desktop change (no new client needed).

## 2026-11-28 Product supplier barcodes unified + Supplier Excel import/export (docs/product-supplier-excel.md)

- **Unified supplier, barcode, and cost rows in `ProductFormDialog`**: removed the separate "บาร์โค้ดทั้งหมด" (`BarcodesSection`) section so suppliers are no longer chosen in two places. Each row in "ผู้จำหน่าย บาร์โค้ด และต้นทุน" (`SupplierCostSection`) now holds supplier, barcode(s), unit cost, and supplier invoice name/code; the top "บาร์โค้ด" field stays for fast single-barcode scanning (Enter from a scanner moves to SKU or unit cost instead of submitting).
- **Existing unassigned multi-barcodes preserved**: when a product has multiple base-unit barcodes and no linked suppliers yet, `productToForm` displays each barcode on its own row in "ผู้จำหน่าย บาร์โค้ด และต้นทุน" with blank supplier & cost (`รอระบุผู้จำหน่าย`) ready to be filled in; saving while supplier is still blank keeps all barcodes in `product_barcodes`.
- **Additive migration `20261214000000_product_supplier_barcodes`**: added `barcodes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]` on `product_suppliers`. Supplier barcodes sync into `product_barcodes` so POS scanning, PO exact lookup, mobile lookup, and cross-product/pack uniqueness checks work unchanged while allowing multiple suppliers of the same product to list a shared factory barcode.
- **Supplier, cost & barcode Excel workflow (`SupplierExcelDialog`, `shared/src/product-supplier-import.ts`, `backend/src/products/product-supplier-import.ts`)**: separate button "ผู้จำหน่าย & ต้นทุน (Excel)" on `/products` with template download, manager-PIN guarded export (`POST /exports/product-suppliers`, kind `product-suppliers`, `DATA_EXPORT` audit, cost stripped without `VIEW_COST`) carrying permanent `รหัสระบบ (ห้ามแก้ไข)` (`products.id`) so SKU renames never break matching, preview dialog (`POST /products/supplier-import/preview`) with yellow new-supplier warning banner, reference cost mode (`zero_only` default / `average` / `none`), `ลบ` command to unlink a supplier, and all-or-nothing commit (`POST /products/supplier-import`, `PRODUCT_SUPPLIER_IMPORT` audit).
- No desktop change (no new client needed).
- Verified: shared tsc + backend tsc + jest 209/209 + backend e2e 162/162 (fresh DB) + `prisma migrate diff` empty + populated-DB migration check; frontend tsc + eslint 0 errors + vitest 411/411 + next build + Playwright full suite 159/159 (new `47-product-supplier-excel`); desktop tests 13/13. Before/after screenshots at 1366x768, 1920x1080, 1093x614 in session artifact `walkthrough.md`.

## 2026-11-28 POS `Ctrl+M` fix, Debtor & Held-Bill badges, A4 Receipts / Billing Notes, and PO A4 pagination (docs/pos-debt-a4-po-preview.md)

- **POS `Ctrl+M` member picker fix (`PosListLayout.tsx`, `use-pos-keyboard.ts`, `use-pos-dialogs.ts`)**: removed the duplicate `window` `keydown` listener in `PosListLayout` (which lacked `dialogs.keyboardBlocked` and `e.repeat` guards and immediately closed the member picker after `usePosKeyboard` opened it), added `!e.repeat` guards on POS toggle shortcuts, and updated `setShowCustomerSelect` to use functional state updates.
- **POS `ลูกหนี้` button + Facebook-style notification badges (`PosCountBadge.tsx`, `debtor-counts.ts`, `ClassicProductPanel.tsx`, `ClassicCartPanel.tsx`, `PosListLayout.tsx`, `HeldBillsSheet.tsx`, `sonner.tsx`)**: added a dedicated `ลูกหนี้` button on both POS Touch Screen and List View modes with a red corner badge showing `customerCount` from `GET /debts/credit-summary` (hidden when 0, active only while `/pos` is mounted via offline-safe quiet fetch), added a red corner badge on `บิลพัก / ดูบิลพัก` showing `cart.heldBills.length` (keeping online orders separate), returned `HeldBillsSheet` close `finalFocus` to `currentScanBox()`, and made passive Sonner toasts click-through so bottom-right scan toasts never block `ชำระเงิน`. Also guarded `DebtsService.markOverdueDebts()` with `count(where) > 0` before `updateMany` so read endpoints never emit false `debt` SSE events.
- **A4 Receipt & dual-format A4 Billing Notes (`BillingNoteA4Modal.tsx`, `ReceiptA4PdfModal.tsx`, `debt-a4-helpers.ts`, `debts.service.ts`, `debts/page.tsx`)**: added Multi-bill Customer Summary A4 Billing Note (`ใบวางบิลรวมหลายบิลค้างชำระ`) and Single-bill Itemized A4 Billing Note (`ใบวางบิล / ใบแจ้งหนี้รายบิล`, `documentKind: 'billing_note'`, `ไม่ใช่ใบเสร็จรับเงิน`, due date, paid/remaining balance, billing signatures) on `/debts` (with `data-mid="hide"` on `ลำดับ` so adding the 3rd row button keeps `/debts` overflow-free at `1366x768`), `/orders`, and POS `ลูกหนี้`; surfaced `ใบเสร็จ A4` buttons on POS payment success, 80mm preview, POS `Ctrl+H` history, `F3` document search, and debt payment slips; updated `GET /debts/:id` to match `OR: [{ id }, { orderId: id }]` and `receipt-mapper` to include `opts.customer?.name`; hardened `dialog-stack.ts` with microtask-scoped sibling `Escape` forwarding.
- **Purchase Order A4 preview & print pagination (`PurchaseOrderPdfModal.tsx`)**: fixed header close-button overlap (`pr-16`, `max-w-[1100px]`), switched PO items table to `table-fixed` inside `210mm` so 13-digit SKUs + supplier codes + VAT never overflow horizontally, hydrated `GET /purchase-orders/:id` when opened from list rows, and paginated PO rows across explicit `210mm x 297mm` `.a4-page` sheets (`paginatePoRows`) with continuation headers and final-page summary + signatures.
- No DB migration and no `desktop/` changes (server update only; client PCs do not need a desktop reinstall).
- Verified: shared tsc + backend tsc + jest 209/209 + backend e2e 162/162 (fresh DB); frontend tsc + eslint 0 errors + vitest 417/417 (new `pos-debt-a4-po-pagination.test.tsx`) + next build + Playwright full suite 161/161 (new `48-pos-debt-a4-po-preview.spec.ts`); desktop tests 13/13. Before/after screenshots at 1366x768, 1920x1080, 1093x614 in session artifact `walkthrough.md`.

## 2026-11-29 Shift Summary multi-bank transfer breakdown & combined debt-collection transfer total (docs/shift-transfer-breakdown.md)

- **Root causes fixed**:
  1. `CloseShiftModal.tsx` built a single-account `bankAccountBreakdown` using `availableBanks[0]` (`qrSales + transferSales`) and overwrote the `api.shifts.getSummary` reply (`dataForReport = { ...fromServer, bankAccountBreakdown: dataForReport.bankAccountBreakdown }`), collapsing transfers across multiple bank accounts into the first bank account.
  2. `ShiftsService` (`GET /shifts/:id/summary`, `GET /shifts/current`, `POST /shifts/open`, `GET /shifts/history`) returned aggregate `qrSales`, `transferSales`, and `debtCollectionQrTransfer` without per-bank grouping (`transferAccounts`) or `transferGrandTotal`; `/shifts` (`ShiftsHistoryPage`) also passed raw `/shifts/history` rows to `ShiftSummaryPdfModal` without `mapServerShiftToSummary`.
  3. Neither `ShiftSummaryPdfModal` nor `CloseShiftModal` showed a combined transfer total (`โอนจากการขายหน้าร้าน` + `โอนรับชำระลูกหนี้เข้ากะนี้` = `รวมเงินโอนเข้ากะนี้ทั้งหมด`) or per-bank combined breakdown, forcing staff to add sales transfers and shift debt-collection transfers manually.
- **Backend (`backend/src/shifts/shifts.service.ts`)**: added pure helpers (`isTransferMethod`, `isCountedShiftOrder`, `orderTransferLines`, `groupTransfersByBank`) and batched `nonCashExtras(db, shifts)` returning `transferAccounts` (`bankAccountId`, `bankName`, `bankCode`, `accountNumber`, `accountName`, `salesAmount`, `debtAmount`, `total`), `transferSalesTotal`, and `transferGrandTotal` across both single-shift summaries and paged history without N+1 queries. Sales transfers use `payments.bank_account_id` (falling back to live `SALE` bank `money_transactions` or default bank for legacy null rows); non-cancelled shift debt-collection transfers (`debt_payments.shift_id = shift.id`, excluding `shiftChoice: 'NONE'`) resolve their receiving bank from `DEBT_RECEIPT` `money_transactions`.
- **Frontend (`ShiftSummaryPdfModal.tsx`, `CloseShiftModal.tsx`, `shifts/page.tsx`, `UniversalDocumentSearchModal.tsx`, `shift-service.ts`, `shift-store.ts`)**: `ShiftSummaryPdfModal` now lists per-bank sales transfers under `ยอดขายตามช่องทาง`, per-bank debt transfers under `รับชำระหนี้`, and a dedicated **`สรุปเงินโอนเข้าบัญชีในกะนี้`** section (`โอนจากการขายหน้าร้าน`, `โอนรับชำระลูกหนี้เข้ากะนี้`, per-bank combined total with `(ขาย X + รับหนี้ Y)` detail, and bold `รวมเงินโอนเข้ากะนี้ทั้งหมด`), plus `pr-12` header spacing so `#SHxxxx-xxxx` never touches the close button; `CloseShiftModal` preserves server `transferAccounts`, shows a live non-drawer transfer summary card, and pins the counted-cash input + buttons outside the scroll region for zero-scroll keyboard entry at `1093x614`.
- No DB migration and no `desktop/` changes (server update only; client PCs do not need a desktop reinstall).
- Verified: backend tsc + jest 214/214 (new `shift-transfers.spec.ts`) + backend e2e 163/163 (fresh DB); frontend tsc + eslint 0 errors + vitest 419/419 (new `shift-service.test.ts`) + next build + Playwright E2E (new `49-shift-transfer-breakdown.spec.ts` + shift/debt/bank specs); desktop tests 13/13. Before/after screenshots at 1366x768, 1920x1080, 1093x614 in session artifact `walkthrough.md`.

## 2026-12-01 Mobile view layout & readability overhaul (`/m`, `/login`, mobile back-office) + Supplier Excel multi-barcode row merge (`docs/mobile-view-layout.md`, `docs/product-supplier-excel.md`)

- **Root viewport & mobile login (`frontend/src/app/layout.tsx`, `frontend/src/app/(backoffice)/login/page.tsx`)**: exported explicit root `viewport: Viewport` (`width: "device-width"`, `initialScale: 1`, `viewportFit: "cover"`, `themeColor: "#4f46e5"`) and upgraded `/login` inputs to `h-12 text-base` (`16px`, preventing iOS Safari auto-zoom on focus), `text-sm` labels, and `h-13` submit button.
- **Owner mobile summary `/m` (`m/page.tsx`, `mobile/ui.tsx`, `SalesTab.tsx`, `StockTab.tsx`, `BillsTab.tsx`, `MoreTab.tsx`)**: expanded container from `max-w-xl` (`576px`) to `max-w-6xl` (`1152px`) with responsive multi-column grids on tablets/foldables/desktops (`SalesTab` `lg:grid-cols-12` + `lg:grid-cols-2`, `StockTab` `md:grid-cols-2 xl:grid-cols-3`, `BillsTab` `md:grid-cols-2`, `MoreTab` `lg:grid-cols-2`), and scaled Thai Sarabun typography across all 4 tabs (store header `19px–21px`, section titles `17px`, chips `15px–16px` fitting 4-across at `360px` with zero horizontal scroll, net sales hero `38px–42px`, stat values `23px–24px`, product titles `18px`, stock quantities `20px`, bill numbers `17px`, bill totals `18px`, bottom nav `h-17 text-[14px] font-bold`).
- **Mobile back-office top bar, drawer & phone typography (`Sidebar.tsx`, `globals.css`)**: replaced the `< 1024px` floating hamburger button with a sticky `h-14` mobile top bar (`[data-testid="mobile-backoffice-bar"]`, `lg:hidden`) containing `Toggle Menu`, store title, and a 1-tap **`มุมมองมือถือ`** return link (`href="/m"` when `canAccessRoute(user, '/m')`), enlarged mobile-drawer items (`isMobile === true`) to thumb-friendly sizes while keeping desktop (`>= 1024px`) sidebar & `.tbl` metrics 100% untouched, and boosted base CSS type tokens under `@media (max-width: 639.98px)` (`--text-body: 15px`, `--text-th: 14px`, `--text-sub: 13.5px`).
- **Supplier Excel multi-barcode duplicate-row merge (`backend/src/products/product-supplier-import.ts`)**: when an exported file lists multiple unassigned barcodes of one product as separate rows and the user assigns the **same** supplier to those rows (without conflicting `unitCost` / `supplierProductName` / `supplierSku` / `command`), `planSupplierImport` automatically merges their `supplierBarcodes` into the first row (`รวมบาร์โค้ดเข้ากับแถวที่ X แล้ว`) instead of rejecting them as duplicate `(product, supplier)` rows; conflicting duplicate rows remain blocked with a clear error.
- No DB migration and no `desktop/` changes (server update only; client PCs do not need a desktop reinstall).
- Verified: backend tsc + jest 214/214 + `store-flow.e2e-spec.ts` 162/162 (fresh DB, including new multi-barcode merge + conflict tests); frontend tsc + eslint 0 errors + vitest 419/419 + next build + Playwright E2E (`06-mobile`, `13-keyboard-layout`, `26-start-dashboard`, `27-round-start2`, `28-style-pass`, `47-product-supplier-excel`, and new `50-mobile-layout`); desktop tests 13/13. Before/after screenshots across `390x844`, `820x1180`, `1366x768`, `1920x1080`, `1093x614` (`deviceScaleFactor: 2`, zero horizontal overflow) in session artifact `walkthrough.md`.

## 2026-12-01 Sales bill history visual priority: Customer, Amount, and Date/Time first (`docs/bill-history-priority.md`)

- **Mobile summary `/m` tab `"บิล"` (`frontend/src/components/mobile/BillsTab.tsx`)**: promoted customer name (`17px` bold dark text; `ลูกค้าทั่วไป` in `slate-600`) + bill total (`19px` black tabular) to the top primary row, placed date/time (`15px` semibold) + payment method on the second row, and moved `เลขที่บิล` (`INxxxx-xxxx`) to a de-emphasized `12.5px` `slate-400` bottom caption (also reordered `BillDetail` summary card to lead with customer, total, and date/time).
- **Back-office `/orders` (`OrdersTable.tsx`, `OrdersToolbar.tsx`, `OrderDetailDialog.tsx`)**: reordered columns to lead with `ลูกค้า / ผู้ซื้อ` → `ยอดสุทธิ` → `วันที่ / เวลา` → `ชำระโดย` → `รายการ` → `สถานะ` → `เลขที่บิล` (muted `12px` `slate-400` trailing column) → `พิมพ์ / จัดการ`, keeping outer `.tbl` cell styles compliant with `docs/ui-style.md` / `28-style-pass.spec.ts`, and updated `OrderDetailDialog` top summary grid to lead with customer, net total, and date/time.
- **POS `Ctrl+H` sales history (`frontend/src/components/pos/OrderHistoryModal.tsx`)**: reordered columns to `ลูกค้า` → `รวมทั้งสิ้น` → `วันที่ / เวลา` → `ชำระเงิน` → `รายการ` → `เลขที่บิล` (muted `12px` `slate-400`) → `เครื่องมือ`, and fixed `getPaymentBadge` so credit bills (`CREDIT_DEBT` / `CREDIT_NOTE`) show `เงินเชื่อ` instead of falling through to `โอนเงิน`.
- No DB migration and no `desktop/` changes (server update only; client PCs do not need a desktop reinstall).
- Verified: frontend tsc + eslint 0 errors + vitest 419/419 + next build + Playwright E2E (`02-shop-day`, `05-print`, `06-mobile`, `08-paged-lists`, `13-keyboard-layout`, `22-round4`, `28-style-pass`, `39-today-default`, `41-product-replace`, `50-mobile-layout`, and new `51-bill-history-priority`); before/after screenshots across `390x844`, `820x1180`, `1366x768`, `1920x1080`, `1093x614` (`deviceScaleFactor: 2`, zero horizontal overflow) in session artifact `walkthrough.md`.

## 2026-12-02 Round 6: POS unknown-barcode sticky alert + sound, per-product `minStockAlert`, 5-step wholesale form, `/barcode-labels` thermal studio (`ES-9920`), `กะการขาย` (`/shifts`), and unified shift slip (`docs/round6-pos-stock-barcode-shifts.md`)

- **POS unknown barcode sticky alert + buzzer (`PosUnknownScanAlert.tsx`, `unknown-scan-store.ts`, `use-pos-scanner.ts`, `use-pos-controller.ts`, `PosListLayout.tsx`, `pos/page.tsx`)**: scanning an unknown barcode triggers a high-contrast centered warning box (`role="alert"`, `pointer-events-none` backdrop so `[role="dialog"]` / focus traps never block subsequent scans) + a 3-pulse Web Audio buzzer; scanning valid barcodes immediately afterward adds items to the cart normally while keeping the warning box sticky on screen until dismissed (`รับทราบ / ปิดเตือน` or `Esc`).
- **Per-product `minStockAlert` end-to-end (`20261215000000_product_min_stock_alert`, `products.service.ts`, `product-catalog.ts`, `inventory.controller.ts`, `report-sql.ts`, `report-tabs.ts`, `common/qty.ts`, `product-helpers.ts`, `useProductForm.ts`, `ProductDetailsSection.tsx`, `import-parser.ts`)**: added nullable `products.min_stock_alert` (`NULL` = shop `StoreSettings.lowStockThreshold`; non-null overrides per product via `COALESCE(min_stock_alert, threshold)`) across `/products/page`, `/products/lookup`, `/inventory/low-stock`, `/reports/dashboard`, and `/reports/tabs?tab=inventory` (keeping `report-sql.ts` and `report-tabs.ts` in 100% parity).
- **Wholesale tiers form (`product-helpers.ts`)**: `getProductWholesaleSteps` pads saved steps to at least 5 slots so saving 1 step no longer hides steps 2–5 on edit.
- **Thermal Barcode Label Studio for `ES-9920` (`/barcode-labels`, `barcode-label-config.ts`, `StickerCard.tsx`, `Sidebar.tsx`, `permissions.ts`, `ProductTableRow.tsx`)**: added **พิมพ์บาร์โค้ดสินค้า** under **สินค้า & คลังสินค้า** (`MANAGE_INVENTORY`) + `/products` row shortcut, with `ES-9920` presets (`32×25mm 3-up`, `50×30mm 1-up`, `40×30mm 1-up`, `50×25mm 2-up`, `60×40mm 1-up`) and custom roll dimensions saved in `localStorage`, per-row unit & `BARCODE` vs `SKU` selector, reorderable blocks (`หัวป้าย`, `ชื่อสินค้า`, `บาร์โค้ด`, `ราคาปลีก & ราคาส่ง` from `ระดับราคา 2–5` / `ราคาส่งตามจำนวน` / `แสดงทั้งคู่`) with individual font sizes, real-time WYSIWYG preview, and crisp vector SVG `@page` zero-margin thermal printing via Electron `printSilent` / browser print / `jsPDF`.
- **Sales Shifts (`กะการขาย`, `/shifts`, `ShiftDetailDialog.tsx`, `shifts.service.ts`, `shift-service.ts`)**: renamed sidebar menu to **กะการขาย**, separated open (`กำลังเปิดอยู่` / `ยังไม่ปิดกะ`) from closed shifts in table & KPIs, added an active-shifts banner, returned chronological `cashMovements` from `/shifts/:id/summary` and `/shifts/history`, and added `ShiftDetailDialog` with opening/closing cash, payment channels, bank transfers, and drawer cash-in/out movements.
- **Shift summary slip redesign (`ShiftSummaryPdfModal.tsx`, `CloseShiftModal.tsx`)**: unified POS transfer/QR sales and shift debt-collection transfers into a single `เงินโอนเข้าบัญชีรวม` section, displayed `accountName` (**never** `accountNumber`), increased slip font sizes (`13px–15px`) with cleaner spacing, and trimmed duplicate bank lines.
- **Migration & release**: additive migration `20261215000000_product_min_stock_alert` (auto-applied by `prepare-database.js`). `desktop/` untouched (no client PC reinstall needed; next release tag `v1.5.18`).
- Verified: backend tsc + jest 37/37 (214 tests) + `prisma migrate diff` empty + `store-flow.e2e-spec.ts` 165/165 on fresh DB; frontend tsc + eslint 0 errors + vitest 57/57 (424 tests, incl. `round6-helpers.test.ts`) + next build (45 routes) + Playwright E2E (`02-shop-day`, `13-keyboard-layout`, `28-style-pass`, `49-shift-transfer-breakdown`, and new `52-round6-pos-stock-barcode-shifts`); desktop tests 13/13; before/after screenshots at `1366x768`, `1920x1080`, `1093x614` (`deviceScaleFactor: 2`, zero horizontal overflow) in session artifact `walkthrough.md`.

## 2026-12-03 POS line discount = discount PER UNIT (docs/pos-line-discount-per-unit.md)

- Owner: "ส่วนลดในหน้าขาย ที่มีให้ใส่ในบรรทัดแต่ละรายการสินค้า ต้องหมายถึง ส่วนลดต่อหน่วย". `shared/src/pricing.ts`: a `baht` line discount = value x chargeable qty (qty - claimed), capped at the line; `percent` unchanged; new legacy kind `baht_line` (old whole-line meaning) only for converted old data. Helpers `maxLineDiscountValue`, `lineDiscountNote` ("ลด ฿5.00 × 3 = ฿15.00"), `lineDiscountUnitNote`, `migrateLegacyLineDiscount`.
- Server unchanged: the checkout payload always carried the TOTAL line discount (`discountAmount`), stored as before, so past bills, reports, returns, old offline-outbox payloads and approval checks (BELOW_COST on the effective per-base-unit price, DISCOUNT_LIMIT on total / gross) keep their meaning.
- Old data: cart lines now carry `discountPerUnit: true`; an unmarked `baht` line (held bills / persisted cart from before) is converted on load to per-unit when value / chargeable qty is a whole satang giving the same discount, else kept as `baht_line` - a held bill total never changes. History repeat/edit copies go through `storedLineDiscount`. Online orders have no line discounts.
- UI: F3 dialog "ส่วนลด/หน่วย (บาท หรือ %)" with "฿ บาท/หน่วย", live "ลด ฿5.00 × 3 = ฿15.00 · คงเหลือ ฿345.00", refuses a per-unit amount above the unit price; list layout header "ส่วนลด/หน่วย", select "฿/หน่วย"/"%", note under the cell, numpad title/subtitle with the limit; touch badge; 80 mm receipt "ส่วนลด (฿5.00/หน่วย)", A4 receipt and delivery note (slip + A4) show the per-unit note under the line discount. Reprints of past bills show the stored total only.
- No migration, no `desktop/` change (server update only; reload the POS on each terminal after updating).
- Also fixed test drift: e2e 24 expects the round-6 "พิมพ์สติ๊กเกอร์บาร์โค้ด" menu item.
- Verified: backend tsc + jest 37 suites / 220 tests + e2e 170/170 on a fresh DB (new block "POS line discount is per unit"); no schema change; frontend tsc + eslint 0 errors (77 warnings) + vitest 57 files / 434 tests + next build; Playwright full suite on fresh DBs 171/172 with new `53-line-discount-per-unit` (3) - the one failure (51 or 52, by run) is a pre-existing order dependency reproduced on 7ee0b2e (an admin shift left open earlier makes the open-shift dialog cover the POS); 24/32/50-53 pass when run alone; desktop npm test passes. Before/after screenshots at 1366x768, 1920x1080, 1093x614 (deviceScaleFactor 2, no horizontal scroll) in the session scratchpad `line-discount/`.

## 2026-12-03 Stored per-unit line discount on reprints + fixed A4 header / footer on every page (docs/pos-line-discount-per-unit.md, docs/a4-fixed-layout.md)

- **Per-unit discount stored** (additive migration `20261216000000_order_item_line_discount_kind`: nullable `order_items.line_discount_type`, `line_discount_value` DECIMAL(12,2)). The POS sends `discountType/discountValue` with each line (the offline outbox carries them inside the stored payload). The server still trusts / recomputes only the total; shared `recordedLineDiscount` keeps the per-unit value only when it reproduces the stored line discount (else null = total only; old payloads unchanged). `/orders/:id` and list rows return it.
- **Reprints show "(฿5.00/หน่วย)"**: `orderLineDiscountNote` (receipt-mapper) + shared `recordedLineDiscountNote` feed the 80 mm and A4 reprints, delivery note, `/orders` detail, POS Ctrl+H items and the mobile bills tab (`LineDiscountText`). Fixed: the history detail line total showed qty x price instead of the line total after discount.
- **A4 fixed frame**: `src/lib/a4-layout.ts` (`paginateA4`, bands, line estimate) + `components/common/A4PagedDocument.tsx`. Receipt / tax invoice / itemized billing note (also debt receipt A4), billing note, PO, supplier return, payment voucher, claim voucher and delivery note A4 now repeat the full header and footer at the same place on every sheet, show "ยอดยกไป" on non-final sheets and "หน้า X/Y" on every sheet; the table band has a fixed height; print / PDF use the same `.a4-page` sheets. Claim 80mm/A4 toggle gap 4 -> 8 px.
- E2E 51/52: wait for the shift dialog and reuse or open a shift (the order-dependent flake).
- No `desktop/` change (server update only; reload the POS on each terminal so new sales send the per-unit kind).
- Verified: backend tsc + jest 37 suites / 223 tests + e2e 172/172 on a fresh DB + `prisma migrate diff` empty (41 migrations); frontend tsc + eslint 0 errors (78 warnings) + vitest 59 files / 455 tests + next build; Playwright full suite on a fresh DB 175/175 (new `54-a4-fixed-layout`, 51/52 pass in suite order); desktop npm test 13/13. Before/after screenshots (1366x768, 1920x1080, 1093x614 at DSF 2; no horizontal overflow) in the session scratchpad `a4-fixed/`.

## 2026-12-03 Claim stock: one server supplier rule + defective stock adjustments (docs/claim-stock-supplier-and-adjust.md)

- **Bug "ไม่ระบุผู้จำหน่าย" on every claim-stock row**:
  - Root cause: the POS resolved the claim supplier on the device without suppliers loaded, so it sent `'UNKNOWN'` or the first supplier of its list. `createClaim` stored that in `CLAIM_META`. The claim screens preferred the stored value over the product's supplier and ended their fallback in "first active supplier".
  - Fix: one rule in `backend/src/claims/claim-supplier.ts`:
    1. the claim's own supplier, only when it is a real id;
    2. else the product's supplier entries (active, preferred, with barcodes, oldest);
    3. else the newest non-cancelled PO with the product;
    4. else UNKNOWN. No first-supplier fallback.
  - Used by claim creation (client supplier ignored), GET /claims + list + details (purchases report), the claim-stock page and supplier-return eligibility. Old UNKNOWN / empty / deleted-supplier claims are resolved at read time (no data rewrite). The POS no longer sends a supplier.
- **ปรับสต๊อกของเสีย** (additive migration `20261217000000_claim_stock_adjustments`):
  - Data: table `claim_stock_adjustments` plus view `claim_stock_adjustment_records`, unioned into the claim-stock screens and supplier-return eligibility.
  - Types: ADD / SUB / SET, in any pack unit, stored in base units, with a required reason (presets + free text) and a selectable supplier (default = resolved).
  - A product + supplier never goes below 0 (shared `claimStockAdjust`, checked under a per-product advisory lock).
  - ADD can "หักจากสต๊อกสินค้าปกติ" through the normal FIFO SUB adjustment (refused when short; movement `referenceType CLAIM_STOCK`; counts as P&L write-off).
  - Permission `MANAGE_INVENTORY`; audit `CLAIM_STOCK_ADJUST`; numbers `DA` (`DOC_PREFIX.DEFECT_ADJUST`).
  - DA rows go onto supplier return notes with the claims and come back on cancel.
  - Endpoints: `POST /claims/claim-stock/adjust`, `GET /claims/claim-stock/adjustments`, `GET /claims/claim-stock/current`.
  - New index `purchase_order_items(product_id)`.
- **Change supplier of a row**: `PATCH /claims/claim-stock/supplier` (`MANAGE_CLAIMS` or `MANAGE_INVENTORY`, audit `CLAIM_STOCK_SUPPLIER`). It moves the row's open claims (newest `CLAIM_META` + `customer_claims.supplier_id`) and adjustments.
- **UI** (`/claim-inventory`):
  - header "ปรับสต๊อกของเสีย" and row icon actions "ปรับสต๊อก" / "เปลี่ยนผู้จำหน่าย" (2×2 in narrow tables);
  - keyboard-first adjust dialog (focus on type, Enter = next field / confirm on the last, Esc closes, live preview);
  - searchable supplier dialog;
  - 4th tab "ประวัติปรับสต๊อก".
- No `desktop/` change (server update only; reload the POS on each terminal).
- Verified:
  - backend tsc + jest 38 suites / 227 tests + e2e 177/177 on a fresh DB (new block "claim stock: one supplier rule, defective stock adjustments") + `prisma migrate diff` empty (42 migrations);
  - frontend tsc + eslint 0 errors + vitest 61 files / 462 tests + next build + Playwright (new `55-claim-stock-adjust`);
  - desktop 13/13.
  - Screenshots before / after (1366×768, 1920×1080, 1093×614) in the session scratchpad `claim-stock/`.

## 2026-12-03 LINE shop storefront: photo grid of all products, category dropdown, ♥ โปรด, ↻ สั่งบ่อย, photo zoom (docs/online-shop-catalog-redesign.md)

- Owner: "เข้าไปแล้วให้แสดงสินค้าทั้งหมดเลย หมวดหมู่เป็นตัวเลือกแบบ dropdown ด้านบน ... การ์ดเน้นรูป ... จิ้มรูปแล้วขยาย ... ปุ่ม favourite ... หัวข้อสั่งบ่อย". `/shop` (and the old `/shop/products`) is now one grid of every public product (2 per row on phones, up to 5 on PCs; 24 per server page, infinite scroll), sticky top bar `[หมวดหมู่ ▼] [♥ โปรด] [↻ สั่งบ่อย]` (toggles; pressed again = all), search kept; state in the address (`?category=&view=&q=`). Cards: square photo (tap = full-screen zoom viewer: swipe / ‹ › / ← → between photos, pinch / double-tap / wheel / + − zoom, closes by ปิด, Esc or the back gesture), ♥ at the corner, มีของ / หมด on the photo, name, price, unit radios, quantity, "+ ใส่ตะกร้า"; drawn "ไม่มีรูป" placeholder. The category tiles home page is gone.
- ♥ on the server per linked member: additive migration `20261220000000_customer_favorite_products` (unique customer + product, cascade; `product-replace.ts` moves favourites to the replacement). Not linked -> link prompt.
- สั่งบ่อย in SQL: online orders of the LINE account / member (not cancelled, not paid through a POS bill) + COMPLETED POS bills of the member, count of documents desc then last purchase, public products only, `product_replacements` mapped, paged.
- New public routes (all under `/api/public/shop/`, allow lists unchanged): `GET /products?view=`, `GET /favorites`, `POST /favorites/:productId`, `POST /favorites/:productId/remove` (POST: the gateway passes GET / HEAD / POST only), `GET /frequent`, `GET /products/:id/images`, `GET /images/:id?size=full`. Members get `favorite` per product, the frequent view `boughtCount`; no cost / stock numbers. Shared rule `shared/src/shop-catalog.ts`.
- All shop pages now keep 16 px from the window edge (was 12 px).
- No `desktop/` change (server update only; includes the new migration).
- Verified (worktree, fresh DBs): backend tsc + jest 38 suites / 228 tests + e2e 176/176 (new block "catalogue grid", 4 tests) + `prisma migrate diff` empty; frontend tsc + eslint 0 errors (78 warnings, none new) + vitest 60 files / 460 tests + next build; Playwright full suite 181/181 (new `56-shop-catalog` (6), `15-online-shop` uses the dropdown). Before/after screenshots (phone 390x844 and 1366x768, 1920x1080, 1093x614, DSF 2, no horizontal overflow) in the session scratchpad `shop-redesign/`.

## 2026-12-04 Staff remote access without VPN: `pos.<domain>` behind Cloudflare Access (docs/staff-remote-access.md)

- Owner: "ตอนนี้อยากใช้โปรแกรมได้จากเน็ตภายนอกร้าน ไม่ต้องการใช้ vpn แล้ว"; answers: e-mail one-time-code gate (Cloudflare Access, free) so strangers never reach the login page; a separate host name on the existing tunnel; every page in a browser (POS printing via the browser dialog / PDF); no desktop clients outside the shop.
- Opt-in: `STAFF_REMOTE_HOST` empty (default) = exactly the old behaviour (no new listener, same shop / LAN rule).
- One decision `classifyRequest` (`shared/src/public-exposure.ts`): lan / shop / staff. Gateway mark and shop host always `shop`; staff host `staff`; any other Cloudflare-looking request keeps the shop-only rule.
- `staff` requests need a valid Cloudflare Access JWT (`shared/src/cf-access.ts`: RS256 against the team keys, cached + refetched on unknown kid, rate limited; `iss`, `aud`, `exp`/`nbf`; optional `CF_ACCESS_ALLOWED_EMAILS`), verified independently by
  - the new staff gateway `127.0.0.1:${STAFF_GATEWAY_PORT:-3090}` (`backend/src/remote-access/staff-remote.ts`; Host + JWT before forwarding to Next, Thai 403 page otherwise),
  - the Next proxy (WebCrypto, `frontend/src/lib/remote/staff-access.ts`),
  - the backend middleware (node:crypto; sets `req.staffRemote`).
  Missing / invalid / misconfigured -> 403. The shop gateway and the shop host allow lists are unchanged.
- Remote logins: audit `LOGIN_REMOTE` (Access e-mail, IP, host); login / PIN throttle counted per Access e-mail, separate from the LAN (remote failures cannot lock the shop's PIN login); store monitor and approval / export logs get the visitor address (`cf-connecting-ip`). Exports still need the manager PIN. App auth unchanged (Bearer token in localStorage, no cookie change). SSE realtime works through the gateway.
- Installer: `Installer/Server/setup/setup-staff-remote.ps1` (writes `STAFF_REMOTE_HOST`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `CF_ACCESS_ALLOWED_EMAILS` to backend/.env, `-Check` self-test, `-Uninstall`); `purim-server.js` passes them to Next; Thai guide `Installer/Server/คู่มือใช้งานโปรแกรมจากนอกร้าน (Cloudflare Access).txt` (Zero Trust steps, AUD tag, test from 4G, add / remove staff, revoke, lost phone, uninstall Tailscale).
- New visible screen: the 403 page (only on the staff host). No `desktop/` change, no migration (server update only).
- Verified:
  - backend tsc + jest 41 suites / 249 tests + e2e 186/186 on a fresh DB (new block "staff remote access through Cloudflare Access", 5 tests, fake JWKS `backend/test/fake-cf-access.ts`; one earlier run had a one-off failure in the unrelated backups test, clean rerun green);
  - frontend tsc + eslint 0 errors (77 warnings, none new) + vitest 63 files / 478 tests + next build + Playwright full suite on a fresh DB 181 passed, 1 failed, 3 not run (new `57-staff-remote-access` 3/3). The failure is `52-round6` test 1 (POS unknown-barcode alert: the first 2 keys of the next scan are lost in this container); it fails the same way with the original `proxy.ts` rebuilt, so it is pre-existing / environment timing, not this change; the 3 not run are the serial rest of spec 52;
  - desktop 13/13.
  - Screenshots (before = plain "Not Found", after = 403 page; 1366×768, 1920×1080, 1093×614 DSF 2, phone 390×844, no horizontal overflow) in the session scratchpad `remote-access/`.

## 2026-12-04 Barcode stickers printed blank: desktop `label` route with exact page size (docs/barcode-label-printing.md)

- Owner: "ส่วนปริ้นบาร์โค้ดปริ้นแล้วไม่ออก เครื่องทำงานแต่ไม่ปริ้นอะไรไม่ออกเลย" (label printer feeds blank stickers; other software prints fine).
- Root cause: `/barcode-labels` printed through the desktop A4 route, `webContents.print()` without `pageSize`. Electron 33 then defaults the media to **A4** (`options.pageSize ?? 'A4'`), and with `marginType: 'none'` Chromium ignores the sticker's CSS `@page` size (`ignore_page_size`). The label driver got an A4 page with the row in the middle; Windows printing shrinks that page into one sticker, so bars/text fall below one dot -> blank labels. Reproduced in Electron (`desktop/label-print.e2e.js`: A4 page, row centred at ~100 mm / 93 mm).
- Fix (desktop): new route `format: 'label'` (`desktop/label-print.js`, `desktop/label-printer.js`): one page per sticker row with explicit custom `pageSize` in microns, window = row width, no margins, no scaling; default render = 1-bit picture at 203 dpi (no driver fonts / grey), optional vector; blank pictures refused; `preload` exposes `printCapabilities.labelPages`. Receipt and A4 routes unchanged.
- Fix (web): new clients get `format: 'label'` with the row size; **old clients never get a silent sticker job** — the Windows dialog opens with a Thai hint (paper size, 100 %) and an update notice; new "พิมพ์ทดสอบ 1 ดวง", render-mode choice, page-size note; driver failures shown with their reason (was always "success").
- **`desktop/` changed: every client PC that prints stickers needs the new Purim POS client** (next release). No backend change, no migration.
- Verified: desktop `npm test` 23/23 + `label-print.e2e.js` (real Electron, 100×25 and 50×30 mm: one exact page per row, ink in every sticker) ; frontend tsc + eslint 0 errors + vitest 64 files / 487 tests + next build; Playwright `58-barcode-label-print` 4/4, `52` barcode/shift tests pass; full suite 147 passed, then the test backend process was killed from outside during spec 43 (log ends cleanly, no error) and 15 later specs failed with `fetch failed`; specs 43–58 re-run on a fresh DB: 39 passed, 1 skipped (screenshot helper). Before/after screenshots (1366×768, 1920×1080, 1093×614, DSF 2) in the session scratchpad `barcode-print/`.

## 2026-12-04 Barcode stickers round 2: batch rows rendered exactly like the test print; number fields that let you type (docs/barcode-label-printing.md §6–8)

- Owner (after installing the new client, Xprinter XP-365B): "พอสั่งปริ้นหลายดวงแล้วไม่ชัด เหมือนตอนกดปริ้นทดสอบ 1 ดวง" and "การกรอกตัวเลขเหมือนโดนอะไรรบกวน ... จะลบเลข 2 เดิมออกแล้วกรอกเป็น 5 ไม่ได้".
- Bug 1 evidence (real Electron, web-app fixtures 3 products × 10 copies, 32×25 3-across and 50×30): with the old code batch rows holding the test product were already pixel-identical to the test render at 100 % scaling (and at 125–200 % except 5 edge pixels). Found and fixed: at Windows display scaling the old code captured 1.25× / 1.5× and smoothed with `resize('best')` before thresholding (25 % of ink pixels changed at 125 %); any capture whose size changed after row 1 was silently resized; rows 2..n were taken after two animation frames without checking the frame had settled; and the row `<img>` was snapped to whole CSS px on its page (200 dot rows squeezed into ~199). Now: each row rendered alone (same document as the test print), zoom divided by the measured capture scale and the capture cropped (never resized), re-render on a scale change, a row kept only after two identical captures, pictures placed through an exact-size SVG. Remaining difference between 1 sticker and a long run is thermal (head heat / supply under full rows): owner to set darkness medium and speed 2–3 ips.
- Bug 2: every number field clamped/coerced per keystroke (`Number(v) || 50`, `parseInt(v) || 1`). New `DraftNumberInput` + `lib/draft-number.ts`: raw text while typing, commit on blur / Enter (moves to next field) / 500 ms pause when already valid, clamp at commit, Esc reverts, ↑/↓ step; all 12 number fields on `/barcode-labels` incl. queue copies; preview + saved layout update on commit only.
- **`desktop/` changed again: install the new Purim POS client on the PCs that print stickers** (Bug 1). Bug 2 is web only (server update). No backend change, no migration.
- Verified: desktop `npm test` 26/26 + `label-print.e2e.js` all checks (100 % and child at 125 % scaling: batch rows = test render, exact dot sizes, exact picture size on every PDF page); frontend tsc + eslint 0 errors (77 warnings, none new) + vitest 65 files / 495 tests + next build; Playwright `52` + `58` + new `59` 12/12; full suite on a fresh DB 187 passed, 2 skipped (screenshot helpers), 1 failed + 3 not run = the known pre-existing `52-round6` test 1 scan-timing failure in this container (passed in the targeted run). Screenshots (before/after editing + preview at 1366×768, 1920×1080, 1093×614 DSF 2) and scaled sticker comparisons in the session scratchpad `label-fix2/`.

## 2026-12-04 POS scans never lost silently + start-of-bill member dialog on every new bill (docs/pos-scan-focus-and-start-member.md)

- Owner: "สแกนบาร์โค้ดแล้วหน้าขายไม่มีสินค้าขึ้นมา ไม่มีแจ้งเตือนอะไร ... พอคลิกหน้าจอไปทีนึงก็สแกนขึ้นได้ปกติ" and "บังคับเลือกสมาชิกทุกครั้งที่จะขาย ให้แสดงหน้าเลือกสมาชิกขึ้นมาเลย".
- Root causes (each reproduced on d92369c with scanner timing, `e2e/60-pos-scan-focus.spec.ts`: 7 of 9 fail there): focus inside an iframe (keys never reach the page, nothing refocused it); a focus change in the middle of a scan cut the burst (the scan box then used only the END of the code, or a dialog field kept the digits); the scan box dropped scans silently while a blocking dialog was open; a scan on the sale's success screen was refused. Spec 52 test 1 flake = the open-shift dialog opening in the middle of the first scan (same cut-burst cause + the test scanned before the shift check).
- Fixes (web only): bursts bridge focus changes (`SCAN_BRIDGE_MAX_GAP_MS` 250), every touched field restored, the detector takes over a burst that ended in the scan box with only its end, no silent drop while blocked, success-screen scan starts the next bill, focus safety net `use-pos-focus-guard.ts` (idle + body/iframe -> scan box), `window.focus()` after a desktop silent print, notices instead of nothing.
- Start dialog ("เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง") opens by itself on every new empty bill (POS opened, after a sale, clear, hold); product scan while open = ลูกค้าทั่วไป ราคาปลีก + product; member card scan = member; F9/F10/Ctrl+P/Ctrl+H/Ctrl+M pass through; with "เปิดหน้าเลือกสมาชิกรอไว้หลังรับชำระเงิน" also on only the start dialog shows after a sale. Settings text updated.
- No backend change, no migration, **no `desktop/` change** (server update only).
- Found by the full run and fixed: a product scanned in the start dialog before the catalogue was in memory was shown as an unknown code; it now waits for the load (new `61` test fails on the build before this fix). Spec 51 now waits for the shift check (pre-existing race: the open-shift prompt could pop over the Ctrl+H history dialog).
- Verified: frontend tsc + eslint 0 errors (77 warnings, baseline) + vitest 65 files / 499 tests + next build; backend tsc + jest 41 suites / 249 tests; desktop `npm test` 26/26 (untouched); Playwright `60` 9/9 (7/9 fail on the old build), `61` 4/4, `52` run 10x in a loop 10/10 (4/4 each), full suite on a fresh DB 204 passed, 3 skipped (screenshot helpers), 0 failed. Screenshots before/after (pos-new-bill, pos-after-payment, pos-after-payment-both-settings, settings-sales at 1366x768, 1920x1080, 1093x614 DSF 2) in the session scratchpad `pos-scan-focus/`.

## 2026-12-05 Online shop product cards: owner-chosen layout in the back office (docs/online-shop-card-layout.md)

- Owner: "ช่วยสร้างหน้าจัดการ การ์ดที่แสดงในเว็บบนเมนูหลังบ้านของโปรแกรมให้หน่อย ต้องการปรับแต่งการแสดงรายการสินค้าได้เอง เช่น ขนาดรูป ขนาดชื่อสินค้า ราคา รหัสสินค้า หรือจะซ่อนอะไรบ้าง แสดงอะไรบ้าง".
- New back-office page `/online-shop-cards` "การ์ดสินค้าร้านออนไลน์" (sidebar งานขาย & ลูกค้า after ออเดอร์ออนไลน์, `MANAGE_SETTINGS`): cards per row on a phone (1/2/3), photo on/off + size (4:3 / 1:1 / 3:4) + fit, name size + max lines, SKU on/off + size, price on/off + size + "/ หน่วย", stock badge, ♥, "สั่งแล้ว N ครั้ง", unit buttons, quantity stepper; live phone preview with the real card and real products; Enter = next setting, Ctrl+S = save, reset asks first; audit log `ONLINE_SHOP_CARD_LAYOUT`.
- Shop page (`ProductCard`, `ShopCatalog`) follows the layout from `GET /public/shop/config` (`cardLayout`). Default layout = the 2026-12-03 card, so customers see no change until the owner saves. "+ ใส่ตะกร้า" always stays; no stepper at 3 per row (card too narrow). The SKU is sent to customers only while the layout shows it.
- Rule in `shared/src/shop-card-layout.ts`. **Additive migration `20261222000000_online_shop_card_layout`** (`online_shop_config.card_layout JSONB NULL`). No new public path (tunnel allow lists unchanged). **No `desktop/` change** (server update only).
- Verified: backend tsc + jest 42 suites / 253 tests + e2e 190/190 on a fresh DB (new block "product card layout", 4 tests) + `prisma migrate diff` empty; frontend tsc + eslint 0 errors (77 warnings, baseline) + vitest 67 files / 508 tests + next build; desktop 26/26 (untouched); Playwright `62-shop-card-layout` 3/3 (+ `56` 6/6 after the price fix below).
- Full Playwright suite on a fresh DB: 196 passed, 3 skipped (screenshot helpers), 2 failed, 9 not run. Failure 1 = `21-table-layout` flyout ↓ order (expected the old menu: next after ออเดอร์ออนไลน์ is now การ์ดสินค้าร้านออนไลน์) — test updated, `21` passes. Failure 2 = `60-pos-scan-focus` test 2 (window "inactive" in this container) with the serial rest not run; on re-runs `60` + `61` passed 13/13 once, and other runs failed a different `61` test each time (POS focus / scan timing in this container; no POS code is touched by this round).
- Found in the after screenshots and fixed: at 3 cards per row the price's "/ ชิ้น" was cut at the card edge (the space before it had moved inside the no-wrap span). Spec 62 now checks that nothing in a narrow card runs past its edge. With no saved layout the shop is pixel-identical to the before screenshots at 390×844, 1366×768, 1920×1080 and 1093×614. Screenshots before/after (shop phone 390×844 + 1366×768, 1920×1080, 1093×614; new page at the 3 sizes, DSF 2, no horizontal scroll) in the session scratchpad `before/`, `after/`.

## 2026-12-05 POS search shows every match + ✕ clear; desktop keeps the keyboard on the POS page (docs/pos-scan-window-focus.md)

- Owner: "ค้นหาสินค้าในช่องค้นหาในหน้าขายแล้ว สินค้าแสดงขึ้นมาไม่หมด", "สแกนบาร์โค้ดแล้วไม่ขึ้นอะไรเลย ... ต้องคลิกที่พื้นที่ว่างทีนึงแล้วก็สแกนได้ปกติ" (still, now and then), "ในช่องค้นหาต้องการให้มีปุ่มกากบาท".
- Search root causes: the list screen cut matches at 10 rows silently; both screens matched only the whole text (`ปูน ช้าง 50` found 0 of 5 on the old build). Fix: one rule `posProductMatches` / `filterPosProducts` (`use-product-filter.ts`: whole text or every word, any order, name / SKU / unit barcode / unit name / other names, no cap); list screen draws 30 rows at a time (scroll, ↓ on the last row, or แสดงเพิ่ม) with a count footer "แสดง X จาก Y รายการ"; ✕ clear button in both screens (keeps the focus in the box).
- Scan root cause: the page already catches scans anywhere inside itself (2026-12-04), so "nothing at all until a click" = the keys never reached the page: the Electron window or the page inside it lost the keyboard (print / drawer jobs: hidden print window, PowerShell helper, driver; webContents losing focus inside a focused window). Fix: `desktop/focus-keeper.js` gives the keyboard back to the POS page (page inside a focused window: always; from the app's own hidden windows: always; from "nobody": only within 3 s after a print / drawer job that started while the POS had it — never pulled from another program). New IPC `ensure-page-focus`; the page's focus guard asks when visible but `document.hasFocus()` is false (older clients: no-op). `[Focus]` lines in the client log say who took the keyboard.
- **`desktop/` change: every POS PC needs the new client (release `v1.5.21`).** No backend change, no migration.
- Verified: frontend tsc + eslint 0 errors (77 warnings, baseline) + vitest 69 files / 513 tests + next build; desktop `npm test` 33/33 (+ real Electron under xvfb: keys reach the page after a print job; app boots); Playwright full suite on a fresh DB 209 passed, 3 skipped (screenshot helpers), 0 failed (incl. new `63-pos-search` 2/2 and `60-pos-scan-focus` 9/9). Screenshots before/after (POS list + touch screen, search `ปูน` and `ปูน ช้าง 50`, 1366x768, 1920x1080, 1093x614, DSF 2, no horizontal scroll) in the session scratchpad `search-before/`, `search-after/`.

## 2026-12-05 POS view switch, cash-only drawer, start dialog = Ctrl+M window, change screen time, type-to-pick dropdowns (docs/pos-switch-drawer-member-change.md, docs/searchable-pickers.md)

- Owner: "dropdown ... เปลี่ยนหน้าต่างหน้าขาย ... ทำให้ส่วน footer กินพื้นที่เป็นสองบรรทัด ให้ใช้เป็นปุ่มแบบ switch", "dropdown หมวดหมู่ ... ให้ใช้เป็นแบบพิมพ์เลือกได้ ... เรียงจาก น้อยไปมาก ก-ฮ A-Z (วันที่ / เลขที่เอกสาร ก่อน)", "รับชำระเป็นเงินโอน ... ไม่ต้องเด้งลิ้นชัก ... รับชำระหนี้เป็นเงินสด ... เด้งลิ้นชักด้วย", "หน้าต่างค้นหาสมาชิก ... ก่อนเริ่มการขาย ให้ใช้หน้าต่างเดียวกับ ctrl+m", "ตั้งค่าเวลาการแสดงหน้าต่างเงินทอนเอง".
- `PosViewModeSwitch` replaces the touch / list select (touch header + list bottom bar). Its words, and the list bar's sync time, show from `2xl`. The list bar is one line at 1093 / 1366 / 1920, also with long held / online labels.
- Drawer: root cause, a QR sale recorded its total as "cash received", so `hasCash` opened the drawer.
  - New `paymentTakesCash` / `kickDrawerForCashIn` / `debtCashGoesToThisDrawer` (`lib/cash-drawer-service.ts`).
  - Only CASH lines open it, and only with this machine's `openOnCashPayment` on.
  - Cash debt payments open it on the POS, or in the back office into an open shift of this terminal.
- The start-of-bill dialog is `CustomerSelectModal` in start mode (`PosStartDialog` is now a thin wrapper).
  - Enter on an empty search / Esc = walk-in retail; Alt+1..5 = walk-in level.
  - The member list draws at most 60 rows (it is re-rendered on every key a scanner types into it).
  - A scan's first keys left in its search are joined back when the whole code is exact.
- `StoreSettings.posChangeScreenSeconds` (default 5, 0 = until Enter / Esc / next scan; 3-60 choices in ตั้งค่า > การขายและใบเสร็จ).
  - Shared rule: `shared/src/pos-change-screen.ts`.
  - **Additive migration `20261223000000_pos_change_screen_seconds`.**
- Data dropdowns (accounts, banks, categories, suppliers, customers, shifts, cashiers, printers, products to adjust) are now `SearchableSelect`.
  - Type to pick; the list is portaled into the dialog / page and opens upwards when needed.
  - Sorted by `shared/src/option-sort.ts`: date ↑, document number, then numbers → ก-ฮ → A-Z.
  - Fixed-choice selects keep their order and stay native. POS product search order is unchanged.
  - e2e helpers `pickOption` / `comboOptions`.
- No `desktop/` change this round. The previous round's desktop change still needs the new client on every POS PC (`v1.5.21`).
- Verified:
  - frontend: tsc, eslint 0 errors (warnings baseline), vitest 72 files / 521 tests, next build.
  - backend: tsc, jest 44 suites / 259, e2e 2 suites / 191; `prisma migrate diff` empty on a fresh DB.
  - desktop: `npm test` passed.
  - Playwright full suite on a fresh DB: 215 passed, 3 skipped, 0 failed (new `64-round3-switch-drawer-change-pickers` 6/6).
  - Screenshots before / after at 3 sizes, DSF 2, no horizontal scroll (session scratchpad `r3-before/`, `r3-after/`, `r3-compare/`).

## 2026-12-07 Hotfix: POS search finds a part of any barcode (docs/pos-scan-window-focus.md)

- The owner reported that typing part of a barcode in the POS search missed some products, while the whole code + Enter added them.
- Cause: the POS units carry only the first barcode of a product; the search never read the other `barcodes`.
- Fix: `use-product-filter.ts` also matches every barcode. Tests: vitest `use-product-filter.test.ts` (red before the fix), e2e 63 (both screens).
- Frontend only; no migration, no desktop change.

## 2026-12-08 POS search order: closest name first (docs/pos-scan-window-focus.md)

- The owner's request: show the closest name first; typed spaces count (" 35 " puts "ว่าวนก 35 ซม." before "ท่อ 350 มม."); the name first, read left to right.
- `use-product-filter.ts` `nameRank`, in this order:
  1. The text exactly as typed in the name.
  2. The text without its outer spaces in the name.
  3. Every word in the name.
  4. Other fields only.
  - Then the earliest position, then the shorter name.
- Both POS screens use it, and so does Enter's first result.
- Tests: vitest, e2e 63 "order"; spec 37 names adjusted.
- Frontend only.

## 2026-12-09 CI: /orders fits 1366, after-scan refocus, scanner test timing (docs/pos-scan-window-focus.md)

- `/orders` at 1366x768 had 4.5 px left after the back-office type round; CI fonts overflowed by 2 px (spec 21).
  Customer column min 160 px at xl (was 176): about 20 px left.
- The 10 ms "back to the scan box" timer after a scan took the focus from a field focused within those ms (CI focus
  log, spec 60). `refocusAfterScan` leaves a field picked in the meantime alone. Frontend only.
- Spec 60 / 61 flakes: Playwright's key cost + an 8 ms delay put scan keys 18-22 ms apart, near the 35 ms gap; the
  bursts now send keys back to back (specs 52, 60, 61, 64). Locally spec 60 passed 12/12 after the change (was 5/10 failing).

## 2026-12-09 Web app icon = the shop logo (docs/app-icon.md)

- Owner: the home-screen shortcut (from `pos.<domain>`) should show the shop logo.
- `GET /app-icon/<32|180|192|512>`:
  - The logo from ตั้งค่า > ข้อมูลร้าน, as a square PNG on white with a 12 % margin.
  - The built-in icon when there is no logo or it cannot be read.
- The root layout (tab, apple-touch-icon) and the manifest use it.
- The online shop keeps `/icon.svg`: its tunnel allow list is unchanged.
- `favicon.ico` moved to `public/`, so it is no longer linked on every page.
- Tests:
  - vitest `app-icon.test.ts`;
  - e2e 66 (default, uploaded logo, head links, manifest, shop);
  - e2e 57 (staff gateway: the icon with Access, 403 without).
- Frontend only; no migration, no desktop change.

## 2026-12-09 Back-office readability: larger text, duotone icons, blue brand, logo (docs/ui-style.md)

- Owner (translated): the back office text is too small everywhere (menu and pages) and the icons look like plain
  Windows icons; POS is fine. Chose (from mockups) Phosphor duotone icons, blue instead of purple for the whole back
  office, the shop's rainbow "P" logo, and a smaller table step on the 1093x614 PCs.
- Design: `docs/superpowers/specs/2026-12-09-backoffice-readability-design.md`; plan:
  `docs/superpowers/plans/2026-12-09-backoffice-readability.md`.
- How: `<html data-area="backoffice">` on every back-office route (not `/pos`, `/shop`, `/login`, `/start`,
  `/change-password`); all colour / size changes are CSS overrides under it, so POS (which shares components) is
  unchanged. Type tokens moved from `@theme inline` to `@theme` so the override reaches the utilities.
- Sidebar 256 px (272 px planned: at 272 the products table lost ราคา 5 at 1366x768), long labels wrap.
  Back-office table cell padding 8 px (was 10 px) so wide tables such as `/reports/inventory` still fit at 1366x768.
- Purple that means something is unchanged (bundle, card payment, shift doc, delivering, role, category colour).
- New dependency `@phosphor-icons/react`. Frontend only: **server update only**, no migration, no desktop change.
- Tests: vitest `ui-area.test.ts`, `nav-icons.test.ts`; e2e `65-backoffice-theme` (marker before first paint and
  removed on POS, blue + sizes, POS keeps indigo / 14 px, sidebar, title icons, 12 px floor + no sideways scroll at
  1093 / 1366); spec 28 sizes and spec 21 rail width updated.

## 2026-12-10 LINE shop looks and works like the owner's reference shop (docs/online-shop-home.md)

- Owner: make the LINE shop's look, layout and use like a reference shop they sent. The owner chose:
  - a home page with sections, plus a separate product list and a floating bottom menu;
  - popular search words and a sliding banner (not the -% discount or "ขายแล้ว N ชิ้น");
  - light green;
  - card / cart button opens a sheet from the bottom.
- Purim's own name, logo and products; nothing from the reference shop's branding is used.
- Customer side:
  - `/shop` is the home page: banners, search with popular words, category circles, a สั่งบ่อย row, 3 category rows,
    and the newest products.
  - `/shop/products` is the grid, with category chips instead of the dropdown.
  - Every card opens one order sheet (unit, quantity, "เพิ่มลงตะกร้า"; the photo zoom opens from the sheet).
  - Header with ☰ menu, logo and search; floating bottom menu (หน้าแรก / โปรด / สินค้า / ตะกร้า).
  - The old cart bar was replaced by the cart count and a short "ใส่ … ลงตะกร้าแล้ว" note.
  - Old `/shop?q=` links still work (they go to the list).
- Back office: `/online-shop-home` หน้าแรกร้านออนไลน์ (MANAGE_SETTINGS), a tab on การ์ดสินค้าร้านออนไลน์ (no new menu
  item: the sidebar has to fit 1366x768 without scrolling).
  - Banners: up to 8, cropped to 2:1 in the browser, each linking to a category, a search or one product; order,
    hide, edit, delete.
  - Popular words: up to 12, Enter to add, Ctrl+S to save.
- `/online-shop-cards`: the "unit buttons" and "stepper" options are gone (the sheet always has them).
- Migration `20261224000000_online_shop_home` (additive): `online_shop_banners`, `online_shop_config.popular_keywords`.
- New public routes, all under `/api/public/shop/` (tunnel allow list unchanged): `products/:id`, `products?sort=new`,
  `banners/:id/image` and `logo`; `config` gains `banners`, `keywords` and `logoUrl`.
- Pictures have their own rate limit, 1,200 / min / IP. The home page's photos used up the 240 API budget in tests.
- Tests:
  - shared `shop-home.spec.ts`, plus new cases in `shop-catalog` and `public-exposure`;
  - vitest card test rewritten;
  - new e2e 67;
  - e2e 15 / 19 / 56 / 62 updated;
  - `e2e/layout.ts` skips `data-scroll-x` rows.
- **Server update + migration only**; no desktop change.

## 2026-12-10 Staff login lasts 30 days instead of 24 h (docs/staff-login-session.md)

- Owner: every PC was signed out once a day.
- Cause: the JWT expired 24 h after login and nothing renewed it.
- Now `STAFF_LOGIN_TTL = '30d'` (`backend/src/auth/auth.module.ts`); `JWT_EXPIRES_IN` still overrides it.
- Password / PIN / role changes and deactivation still end old logins at once (`tokenVersion`).
- Test: backend e2e checks `exp - iat` = 30 days.
- Server update only; no migration, no desktop change.

## 2026-12-10 POS shows the shop logo (docs/app-icon.md)

- Owner: replace the purple logo top left and the middle of the screen with the latest logo, then sent the rainbow "P".
- POS list layout: top left (back to the menu) and the empty bill show `public/brand/purim-logo.png` (`PosShopLogo`),
  the sidebar's logo, now rebuilt at 512 px from the owner's original; the "POSPOS by PURIM" text and drawn barcode are gone.
- Test: e2e 66 checks both logos load. Frontend only.

## 2026-12-10 Up to 8 photos per product (docs/product-photos.md)
- Owner: 8 photos (patterns), the form keeps 3 frames, a "เพิ่มรูป" button, ‹ › arrows when more than 3.
- `shared/src/product-images.ts` (8 / 3), server `@ArrayMaxSize(8)`, `ProductImagesSection` window. No migration.
- Tests: shared unit, backend e2e 196/196, Playwright 70.

## 2026-12-10 "ผูก LINE" QR at the counter (docs/line-link-qr.md)
- Owner: link a member's LINE without ordering through LINE (product photos not ready). Staff open a QR for the member
  (POS "ส่ง LINE" when not linked, or the customer form); the customer scans it with LINE and confirms on
  `/shop/join`; linked at once, no phone / approval, also while the shop takes no orders. Then "ส่งบิลต่อ" sends.
- Backend: `POST /online-shop/customers/:id/line-qr` (POS_DISCOUNT like link approval), public `GET/POST /join`,
  signed 15-minute token (`issueLinkToken`), one QR = one account, audit `LINE_LINK_QR`, `config.joinOpen`.
- Frontend: `LineLinkQrDialog` + `lib/pos/line-link-qr.ts`, shop `joinOnly` mode, `app/shop/join/page.tsx`.
- No migration. Tests: jest link-token (3), backend e2e 195/195, Playwright 69 (2) + 68 updated.
- e2e 21 searched products by a bare 6-digit Date.now tag that can match other specs' barcodes; now a `TL<tag>` marker.

## 2026-12-10 Bill picture asks how to pay; closed bills too (docs/pos-bill-image.md §5)
- "รูปบิล" / "ส่ง LINE" open a dialog: เงินสด เก็บปลายทาง, or โอนเงิน to a chosen shop account (PromptPay = QR with the
  amount locked, fixed QR picture, or the number only). The picture gets a payment box; LINE gets the account in the
  text and the QR as its own picture; copy puts the QR in the picture.
- Closed bills: POS history row buttons, back-office bills page menu + bill dialog. Paid = sent at once stamped
  "ชำระแล้ว"; credit = the remaining debt (server decides the amount for closed bills).
- Backend: `POST online-shop/bill-image/line` takes `orderId`, `payment`, `qr`; text built by `shared/src/bill-share.ts`.
  No migration (the QR is another `pos_bill_images` row).
- Verified: backend e2e 194/194, jest 268, vitest 561, eslint 0 errors, tsc, builds; Playwright 68 + 05/14/21/28/35 (25)
  and the full suite (see below).

## 2026-12-10 POS: one hold-bill button, no refresh button, bill picture copy / LINE (docs/pos-bill-image.md)

- List layout: "พักบิล" and "ดูบิลพัก" are one button (items = hold, empty = held bills), like F10 and the touch layout.
- The refresh button is gone from both layouts; F5 still refreshes.
- "รูปบิล": the current bill as a picture (shop, customer, lines, total; 1120 px PNG) copied to the clipboard; the
  desktop app copies it on client PCs (http), a secure page uses the browser clipboard, otherwise it is saved as a file.
- "ส่ง LINE": the picture goes to every LINE account linked to the bill's member (text + image; signed public link
  `/api/public/shop/bill/<id>.jpg`, kept 30 days; audit `LINE_SEND_BILL_IMAGE`).
- Migration `20261225000000_pos_bill_images` (new table only). Desktop change (`copy-image.js`): direct copy on client
  PCs needs the new desktop app; until then the picture is saved as a file.
- Tests: e2e 68 (new), 17 / 30 / 64 adjusted; backend e2e "POS ส่ง LINE"; vitest; desktop `copy-image.test.js`.

## 2026-12-12 LINE shop: search keeps the filter, solid bars (docs/online-shop-catalog-redesign.md)

- Header 🔍 on the product list only moves to the search box (it reopened `/shop/products?search=1` and dropped the
  category / ♥ / ↻ filter). The box says "ค้นในหมวดนี้" etc.; on phones it has its own row.
- Header, category bar and bottom bar: solid, no `backdrop-blur` (slow scrolling on phones / LINE in-app browser).
- Tests: e2e 56 (new test); 14 / 15 / 56 / 67 / 69 pass.

## 2026-12-12 Moving the server to a new Windows PC: export / import scripts + runbook (docs/server-migration.md)
- Owner plans to replace the server PC. Ubuntu was considered and set aside: the installer, in-app GitHub update (DPAPI token, PowerShell), tray control panel, Cloudflare Tunnel / staff-remote setup and the Thai guides are Windows-only. The new server stays Windows.
- `Installer/Server/setup/migrate-export.ps1` (old PC): stops the server, pauses the PC as a server (logon shortcut moved to `migration-paused\`, Cloudflared service stopped + disabled; `-Undo` reverses), `pg_dump -Fc` inside the container + `docker cp` (no binary piping) + `pg_restore --list` check, copies `.env`, `.jwt-secret`, `uploads` (`-IncludeBackups` for backups), tunnel token from the service command line, and writes `manifest.json` (version, applied migrations, exact row count of every table, open shifts, last bill time, off-site folder, dump SHA-256).
- `Installer/Server/setup/migrate-import.ps1` (new PC, after Server Setup): checks SHA-256 and that the program knows every migration in the dump, refuses a database that already has bills/shifts unless `-Force`, backs up the current DB, drops/re-creates `pos_purim`, `pg_restore --no-owner --single-transaction`, copies the files (keeps the new PC's `DATABASE_URL`), runs `prepare-database.js`, compares every table's row count and the last bill time with the manifest (failure on any difference when migrations are equal), starts the server and installs the tunnel with the copied token (`-SkipTunnel`).
- Runbook `docs/server-migration.md` is written for an AI agent: rules (never two servers live, never delete the old data, the move folder holds secrets), prep, freeze, import, client reconnection (LAN scan), verification table, rollback, troubleshooting.
- No app code, no migration, no `desktop/` change. The scripts ship in the next server payload (everything under `Installer/Server/setup`); the old PC gets them through the update button, or runs them from a USB drive with `-InstallDir`.
- Verified on Linux / PostgreSQL 16: DB filled by the backend e2e suite (196/196; 60 tables, 614 bills) dumped and restored with the scripts' exact SQL and flags, then `prepare-database.js`: identical row counts in every table, same triggers / functions / views, same sequence values, identical full-row checksum of `orders`; last-bill query equal. Both scripts parse with the PowerShell parser (CI check) and are UTF-8 with BOM; the manifest diff logic and one-row SQL results were checked in pwsh 7. **Not run on real Windows yet.**

## 2026-12-11 Quotations -> back-office orders, picking check, POS ค่าส่ง, bill line order, rainbow P icon, debtor bubble (docs/quotations-and-picking-check.md, docs/order-item-line-order.md, docs/app-icon.md)

- **ใบเสนอราคา** (`/quotations`, module `backend/src/quotations`, `QT…`): customer / contact, รับเอง or ร้านไปส่ง + ค่าส่ง, lines at the customer's level price (editable), ยืนราคาถึง, note; A4 print (`QuotationPrint.tsx`, fixed A4 frame); "เปลี่ยนเป็นบิลสั่งของ" makes a back-office order at the quoted prices (audit `QUOTATION_CONVERT` / `QUOTATION_CANCEL`).
- **บิลสั่งของ (คีย์หลังบ้าน)** (`/customer-orders`, `SO…`): `OnlineOrder` with `source = 'BACKOFFICE'`, no LINE account, accepted at once, then the LINE-order steps and window (`OrdersBoard source`); LINE board / counts filter `?source=`; no LINE texts or messages for it; "สร้างบิลสั่งของ" directly (`POST /online-shop/backoffice-orders`).
- **เช็คของตามใบจัดของ** (POS F6 + button in both layouts; "เช็คของ" in the order window of LINE / back-office orders): scans count base units per line, ticks for goods without a barcode, "เกิน" warning; a product not on the bill opens "ไม่ตรงกับใบจัดของ": 1 = replace a chosen line with it at the new product's price (cart `substituteLine` / order PATCH), 2 = photos of a chosen line, Esc closes only the alert; scanner-speed keys never pick a choice; POS scans go to the check while it is open.
- **POS ค่าส่ง** (F7 + button): member's fee by default (this bill only), member without a fee sets it first (saved on the member), walk-in typed; one `SYS-DELIVERY-FEE` line at the end, changed in place.
- **Bill lines keep their order** (owner: ค่าส่ง jumped to the first line): the cart re-pricing kept own-price lines first (fixed in `cart-pricing.ts`); `order_items` had no order column (additive migration `20261226000000_order_item_line_no`, every bill read orders by it; old bills NULL).
- **Rainbow P icon everywhere**: web icons (`/app-icon/*`, favicon, icon.svg, PWA PNGs; the shop logo setting no longer changes the icon), desktop app (`desktop/build/icon.ico`, window icon, installer icons) and the server installer / control panel.
- **Layout kept fitting** (the full suite caught it): the sales menu group had ~1 px to spare at 1366x768, so the two pages are one menu item "ใบเสนอราคา & บิลสั่งของ" with tabs (`OrderDocTabs`, `NavItem.also`), ออกจากระบบ sits in the user name row and the sidebar brand header is 48 px; on the POS list screen ค่าส่ง sits next to "ลด ฿", the bottom bar shows icons from 1536 px and เช็คของ is icon-only below 1280 px (e2e 27 / 64 / 21 / 13).
- **Debtor bubble** on "ลูกหนี้ & ค้างชำระ" in the back-office menu (`/debts/credit-summary` customer count).
- Migrations (additive): `20261226000000_order_item_line_no`, `20261227000000_quotations_backoffice_orders` (`quotations`, `quotation_items`, `online_orders.source`, `quotation_id`, nullable `line_user_id`).
- **`desktop/` changed (icon)**: every PC needs the new desktop client from the next release (`v1.5.26`) to show the new icon; the server update alone brings everything else.
- Found while taking the screenshots: in the quotation / back-office order editor, focus went to the page behind after a product or member was picked (F2 / Ctrl+S stopped working until a click); the pickers now give focus back to the editor (`finalFocus`) and the product picker starts each opening with an empty search (e2e 71 checks the focus).
- Verified: frontend tsc clean; eslint 0 errors (75 warnings, as before); vitest 81 files / 576 tests; full Playwright suite 248 passed, 3 skipped, 0 failed (fresh DB, after the layout fixes; specs 13 / 21 / 27 / 64 / 65 / 71 re-run after the last changes — 13 BUG-08 and 15 QR need earlier specs' data and pass in the full run); backend build, jest 273/273, backend e2e 200/200, `prisma migrate diff` empty, desktop `npm test`; server installer compiled with makensis (new icon). BEFORE (e54bb8f) / AFTER screenshots at 1366x768, 1920x1080, 1093x614 checked (not committed). Known, unchanged: the cart row icon buttons on the POS list screen are 4 px apart (`PosListLayout` row actions), the e2e spacing checks are scoped around them. The POS list bottom bar has 2 px left at 1093x614 with the longest held-bill label ("บิลพัก · ออนไลน์ 99"), about 70 px with the usual one.

## 2026-12-13 Round 1: Dashboard clarity redesign & Reports Tabs 1–6 upgrades (docs/dashboard-and-reports-round1.md)

- Owner direction: execute report improvements in rounds ("ทำเป็นรอบโอเค"), permanently skip formal tax submission reports ("ไม่ได้ส่งรายงานภาษีเลย"), and redesign `/dashboard` around big summary numbers and clear charts above the fold ("เน้นเป็นข้อมูลสรุป กราฟ เลขชัดๆ").
- **Dashboard (`/dashboard` + `GET /api/reports/dashboard`)**:
  - 3 big hero summary cards (`รายได้สุทธิ`, `กำไรขั้นต้น` / `ยอดขายรวมก่อนหัก`, `ยอดคืนเงินและยกเลิก`) with `%` period-over-period `DeltaPill`s (`compare=1`, `previous.grossProfit`).
  - Above-the-fold smart `BarChart` (Bangkok **hourly** bars `07:00`–`21:00` + peak hour badge on `วันนี้` instead of a 1-dot `AreaChart`; daily/monthly bars + average badge on multi-day ranges, using back-office blue `#2563eb`) + Payment Channels Donut & progress bars (`คืนสุทธิ ฿...` when channel refunds exceed sales, never `-฿...`).
  - Preserved 2 equal action cards (`ออเดอร์สำเร็จ`, `ลูกค้าเงินเชื่อ` opening `CreditCustomersDialog`), Top 5 products, customer-first recent bills, 4 clickable `.stat-tile`s, and `ObligationPanels`.
  - Enforced `canViewCost` masking on `GET /api/reports/dashboard` (`cogs`, `grossProfit`, `grossProfitInclVat`, `previous.grossProfit`, `stockCostValue`, `topProducts.cost`).
- **Reports (`/reports/*` + `GET /api/reports/tabs` + `POST /api/exports/report`)**:
  - Fixed hardcoded `'ทั่วไป'` supplier bug on Tab 3 (`inventoryCte` now resolves real suppliers via `productSupplierCte` from `backend/src/claims/claim-supplier.ts`, falling back to `'ไม่ระบุผู้จำหน่าย'`).
  - Fixed `VIEW_COST` leakage in `salesTabSql`, `bestSellersSql`, `inventoryCte` / `inventoryTabSql`, and hid cost/profit cards, columns, sorts, and export columns when `!canViewCost`.
  - Replaced misleading date-range buttons on Tab 3 (`inventory`) with a live FIFO snapshot banner (`inventory-snapshot-banner`).
  - Added `reportFilterOptionsSql` + `SearchableSelect` category/supplier filters (`categoryId`, `supplierId`), `sort=margin` (`% กำไร`) on Tab 2, sort buttons on Tabs 2 & 5, supplier search on Tab 6, `filteredTotals` + `<tfoot>` summary rows across all tables, `salesPrevious` period comparison badges on Tab 1, drill-down links (`/orders?startDate=&endDate=`, `/inventory?product=&open=card`, `/debts?...`, `/payables`, `/purchase-orders`, `/claim-inventory`, `/shifts`), and `@media print` report header/sidebar hiding.
  - Added `paymentDetailsSql` on Tab 4 (`payments-bank-breakdown` per-bank QR/transfer reconciliation + `payments-shift-list` per-shift cash discrepancy table), and forwarded filter/sort params + per-bank rows in `exports.service.ts`.
- **No schema migration, no `desktop/` changes** in Round 1 (server update only; client PCs do not need a desktop reinstall for Round 1 itself).
- **Verified**: `shared` tsc, `backend` tsc + jest 48/48 (273) + e2e 2/2 (fresh DB, incl. parity with real resolved suppliers + Round 1 filter/margin/paymentDetails/`VIEW_COST` suite), `frontend` tsc + eslint 0 errors + vitest + next build + Playwright full suite (incl. new `72-dashboard-reports-round1.spec.ts`), `desktop` test 35/35, and before/after screenshots across `1366×768`, `1920×1080`, `1093×614` (`deviceScaleFactor: 2`, zero horizontal overflow).

## 2026-12-14 Quotation / back-office order editor = full page like the PO screen + line discount (docs/quotations-and-picking-check.md)

- Owner: the editor should work like the PO document (full main area, the PO product search), keep the nice table, add a
  discount per line, keyboard first.
- `OrderDocEditor` is now a full-page screen on `/quotations` and `/customer-orders` (replaces the list; Esc / กลับ back,
  asks when unsaved). New `OrderDocGrid` + pure `order-doc-grid.ts`: PO-grid typing (Enter through cells, exact code /
  barcode / pack barcode, search popup, ↑/↓ unit, Ctrl+Delete), prices = shared `shopUnits` at the customer's level.
  Page keys F2 new line, F3 member, F4 รับเอง ↔ ร้านไปส่ง, Ctrl+S / Ctrl+Enter save.
- PO search popup moved to `components/products/GridProductSearchDialog.tsx` (PO unchanged; for these documents it shows
  the selling price, the units sold at the level, and greys out unsellable products).
- Line discount (POS rule: "5" baht per unit / "5%"), one place in `shared/src/online-shop.ts`; additive migration
  `20261228000000_order_doc_line_discount` (`discount_type`, `discount_value` on `quotation_items`, `online_order_items`);
  server validates in `staffLines`; carried by convert, order window (ส่วนลด column), POS cart, A4 quotation, delivery note.
  POS checkout leaves the order's agreed discount out of the cashier's discount-limit approval.
- No desktop change (no new client needed). Release: v1.5.27 (server update; migration applies itself).
- Verified: shared tsc + jest (online-shop 16/16); backend tsc + jest 48/48 (277) + e2e 201/201 (fresh DB) + `prisma migrate diff` empty; frontend tsc + eslint 0 errors + vitest 587/587 (new `order-doc-grid.test.ts`) + next build + Playwright full suite 253 passed / 3 skipped (fresh DB) and spec 71 8/8 again after the last change (spacing check of the new header / footer). Before/after screenshots at 1366x768, 1920x1080, 1093x614 (not committed).

## 2026-12-15 Every back-office page complete on a phone (docs/mobile-view-layout.md "Phone table cards")

- Owner: on a phone things disappear (product names on /products and more); fix every page, cutting / shrinking allowed.
- Survey of 34 routes + main dialogs at 390x844 / 360x800: `/products` name column 0 px (table-fixed), most tables
  squeezed or scrolling sideways, `/shifts` page overflow, cut-off buttons in dialogs, PO / quotation grids unusable.
- Phone table cards: below 640 px every back-office `table.tbl` with 4+ columns shows one card per row (title = the
  row's main cell, other cells "column name ... value" from the header via `data-label`; columns hidden on narrow
  tables come back). Pure rules `lib/phone-table-cards.ts` (+ tests), `components/layout/PhoneTableCards.tsx` in the
  back-office layout, CSS in `globals.css`. Entry grids (`table.entry-grid`: PO items, quotation / order lines) become
  one small card per line on a phone and their editors scroll with the page. Dialog / page fixes: dialog header clear
  of the X, finance account grid, claims filter, member tabs, multi-bill payment footer, claim dialog title, PO header.
- Desktop 1093x614 / 1366x768 / 1920x1080 unchanged (before/after screenshots pixel-identical except a clock text).
- No migration, no desktop change. Release: part of v1.5.27 (server update only).
- Verified: frontend tsc + eslint 0 errors + vitest 593/593 + next build; new Playwright spec 73 5/5 (30 routes at
  390 and 360 px, products card, dialogs, desktop tables); Playwright full suite 258 passed / 3 skipped (fresh DB;
  the first two full runs found two data-dependent /finance overflows at 360 / 390 px, fixed: overview grid one column,
  and a small table still wider than its box on a phone becomes cards too).

## 2026-12-15 เช็คของ: auto tick, red "เกิน" notice, "จัดของครบแล้ว" with fireworks (docs/quotations-and-picking-check.md)

- Owner tried the check: tick a line by itself when it is scanned complete, a red alert in the middle of the screen when
  more than the bill is picked, and a "ครบแล้ว" message in the middle with a fireworks effect when everything is ครบ.
- Checkbox shows ครบ (scan or tick); store `alert` (over / done) from pure `overBy` / `allDone`; new
  `PickingCheckNotice.tsx` (portal, pointer-events none, never takes the focus; auto-hide, next scan, Esc). The old
  "เกินจำนวนในบิล" toast is replaced by the notice. POS (F6) and the back-office order window alike.
- No migration, no desktop change. Release: part of v1.5.27 (server update only).
- Verified: frontend tsc + eslint 0 errors + vitest (picking-check 12/12) + next build + Playwright spec 71 8/8 (new
  steps: both lines ticked by scans, complete notice + fireworks, over notice, Esc closes only the notice)); Playwright
  full suite 258 passed / 3 skipped (fresh DB).

## 2026-12-16 Full backup + restore buttons (move the server PC / lost data) (docs/full-backup-restore.md)

- Owner: a button that backs up ALL data and a restore button, for lost data or moving the server PC; everything must
  come back.
- ตั้งค่า > ระบบ > สำรองข้อมูล: **สำรองข้อมูลทั้งหมด** = one `.purimbak` (tar: pg_dump + uploads + .env + .jwt-secret +
  manifest with SHA-256), downloaded through a signed 5-minute link; **กู้คืนจากไฟล์...** (chunked upload, 8 MB, below
  Next's 10 MB proxy body limit) and **กู้คืน** on each listed file (.purimbak = everything, .dump = database only).
- Restore never overwrites in place: checks the file, maintenance mode (503 on /api), full backup of the current
  state, pg_restore into `<db>_restore_tmp`, rename swap (old kept as `<db>_before_restore`), migrate an older backup,
  photos/.env/key, audit `DATA_RESTORE`, backend exits and the launcher restarts it (`PURIM_LAUNCHER=1`). A backup from
  a newer program is refused; any failure before/at the swap leaves the data as it was.
- Daily `.dump` backup and verify now use the async `pg-tools.ts` helper (no blocking spawnSync / 60 s limit); CI runs
  the backup tests with the runner's client tools (`PG_TOOLS=local`).
- No migration, no desktop change. `Installer/Server/setup/purim-server.js` sets `PURIM_LAUNCHER=1` (server update).
- Verified: backend tsc + jest 277 + e2e 212 (incl. new full-backup suite 11); frontend tsc + eslint 0 errors +
  vitest 594 + next build + Playwright spec 74.

## 2026-12-16 POS: Thai layout scan of a code starting with 3 took one off a cart row (docs/pos-keyboard-scan.md)

- Owner: one product scanned "not found"; scanning again kept the alert and every scan took one off a cart row.
- Cause: on the Thai keyboard layout the digit key 3 types `-`; the first key of such a scan fired the POS `-`
  shortcut (selected row -1) and was eaten, so the code lost its leading 3.
- Fix: the `+` / `-` shortcut goes by the physical key (`cartQtyShortcutDelta`, numpad / main-row `-` / Shift+=).
- No migration, no desktop change (server update only).
- Verified: frontend tsc + eslint 0 errors + vitest 599 + next build + Playwright full suite 259 passed (4 skipped);
  the new spec 32 test failed on the old code (row 2 -> 1).

## 2026-12-16 Phone camera barcode scanning: POS, เช็คของ, product / stock search (docs/camera-barcode-scan.md)

- Owner: scan with the phone camera; POS continuous (each look adds one); phones use the shop domain (https).
- `CameraScanDialog` (ZXing, back camera, beep, result under the camera); POS scans go through `routeScan` like a
  USB scan (replaces the type-only `BarcodeScanModal`); เช็คของ camera button; `CameraSearchButton` on /products,
  /inventory, /m stock (touch screens only). Camera needs https: on http it says so.
- New packages `@zxing/browser` 0.2.1 + `@zxing/library` 0.23.0. No migration, no desktop change (server update only).
- Verified: frontend tsc + eslint 0 errors + vitest 611 + next build + Playwright full suite 264 passed (4 skipped),
  new spec 75 with a fake camera (5); POS screens 1366x768 / 1920x1080 / 1093x614: 0 px horizontal scroll.

## 2026-12-16 Online shop quantity box keeps the digits in order (docs/online-shop-home.md)

- Owner: on the product sheet, typing 8 then 4 in the quantity gave 48 (the cursor did not follow).
- Root cause: `QtyStepper` (`components/shop/ProductCard.tsx`) was a `type="number"` box that forced an empty value
  back to 1 at once, so React rewrote the field under the cursor and the browser moved the cursor.
- Fix: text field with `inputMode="numeric"`, a local draft while typing (digits only, max 4), only a valid 1..9999
  is passed up; blur puts back 1 when empty / 0. Same box in the cart. No visible change, no migration, no desktop change.
- Verified: frontend tsc + eslint 0 errors + vitest 596 + next build + Playwright specs 14 + 15 (new typing steps).

## 2026-12-17 Phone home-screen app on pos.<domain>: manifest fetched with the Access cookie (docs/app-icon.md)

- Owner: the phone shortcut has no rainbow "P" and opens in the browser, not as an app.
- Root cause: Next renders the `app/manifest.ts` link without `crossorigin` (it adds `use-credentials` only on Vercel
  previews), so browsers fetch the manifest WITHOUT cookies. On the staff host (Cloudflare Access) that request goes
  to the Access login, the phone never reads the manifest: no icon from it, no `display: standalone`.
- Fix: the manifest moved to a route handler `app/manifest.webmanifest/route.ts` (same URL and content, from
  `lib/app-manifest.ts`), linked once in the root layout with `crossOrigin="use-credentials"`. No exposure change
  (the staff host still needs the Access JWT for it), no migration, no desktop change.
- Owner step after the server update: delete the old shortcut, open https://pos.<domain> and add it again
  (Android Chrome "ติดตั้งแอป", iPhone Safari "เพิ่มไปยังหน้าจอโฮม").
- Verified: frontend tsc + eslint 0 errors + vitest 613 + next build + Playwright full suite 264 passed / 4 skipped, incl. 66 (one manifest link with
  `crossorigin="use-credentials"`, manifest content type and `standalone`) and 57.

## 2026-12-17 Photo icon on product rows + price level count (docs/photo-icon-and-price-level-count.md)

- **Photo icon:**
  - A green icon on products with photos, in the products table and in the POS list layout (search rows + bill rows).
  - Clicking it opens a photo viewer (‹ › / ← →, Esc back to the previous focus). It never opens the form or adds to the bill.
- **Price level count:**
  - New setting "จำนวนระดับราคา" 1–5 (default 5). Additive migration `20261229000000_price_level_count`.
  - Hidden levels disappear from every page, and their prices stay stored.
  - Lowering the count is refused while members use a hidden level.
  - A member above the count is refused (form, POS quick member, Excel import, LINE link approval).
  - The product Excel keeps all 5 levels.
- No desktop change.

## 2026-12-17 Supplier barcodes: one barcode per row, never stored joined (docs/product-supplier-excel.md)

- Owner bug: `111, 222` on one supplier row was stored as one code `111,222`. It showed as a stray "รอระบุผู้จำหน่าย" row and the sticker page printed it.
- Root cause: `splitBarcodeList` did not split list elements.
- Fix:
  - `splitBarcodeList` splits list elements, and the server splits every sent code.
  - The form shows one row per barcode. `a, b` splits into rows, and "+ อีกบาร์โค้ด" adds a row for the same supplier.
  - Data repair migration `20261230000000_split_joined_barcodes` (data only).
- No desktop change.
- Verified for both 2026-12-17 rounds: backend tsc + jest 278 + e2e 205 passed / 9 skipped; frontend tsc + eslint 0 errors + vitest 616 +
  next build + Playwright full suite 268 passed / 4 skipped (incl. new 76, 77); `prisma migrate diff` empty.

## 2026-12-18 iPad customer display, phase 1 (docs/customer-display-ipad.md)

- Owner request: an iPad facing the customer shows the items, the PromptPay QR and the amount, live from the server PC, 8-9 h a day. Plan `docs/superpowers/specs/2026-12-18-ipad-customer-display-design.md`; the owner accepted every recommendation (landscape, one iPad per till, touch off, thumbnails, idle logo + clock, Android branch parked, any cashier pairs their own till).
- `/customer-display` (no login): 6-digit pairing code -> the cashier types it in the new POS button "จอลูกค้า" (touch screen: next to log out; list view: under the logo, the bottom bar is full at 1093 px; dot = connected) -> display token (sha256 stored). Screens: cart (newest on top, thumbnails, total, masked member), payment (the SAME PromptPay QR as the cashier, also after a numpad amount; cash received / change; split), thanks 5 s, idle after 30 s (logo + Bangkok clock), closed (no open shift / no publish for 3 min), offline badge + QR hidden after 5 s offline.
- Transport: the POS posts full snapshots (`POST /api/customer-display/publish`, coalesced 100 ms, heartbeat 60 s), the server keeps the latest per terminal in memory and streams it over SSE (`GET /api/customer-display/stream?t=`). Protocol + validation in `shared/src/customer-display.ts`; QR amount rule `qrPaymentAmount` shared by PaymentModal and the display.
- Settings > อุปกรณ์: "จอลูกค้า (ไอแพด)" list for ADMIN / MANAGER (rename, unpair; audited). Unpair sends the iPad back to the pairing screen.
- LAN only: no tunnel allowlist change (tunnelled requests 404). Home Screen icon opens the display (`/manifest.webmanifest?app=display`).
- Additive migration `20261231000000_customer_display_devices`. Server update only, no desktop change. Thai iPad guide `Installer/Server/คู่มือ-จอลูกค้า-iPad.txt` (Add to Home Screen, Auto-Lock never, Guided Access, Focus).
- Verified: backend tsc + jest 297 + e2e 211 passed / 9 skipped (fresh DB); `prisma migrate diff` empty; frontend tsc + eslint 0 errors + vitest 636 (incl. shared) + next build + Playwright full suite 277 passed / 4 skipped on a fresh DB (new 78). Before / after screenshots at 1366x768, 1920x1080, 1093x614 (DSF 2) plus iPad sizes in the session scratchpad `shots/`.

## 2026-12-20 iPad customer display: photo only on the right, cashier's open photo mirrored (docs/customer-display-ipad.md)

- Owner request: no photos on the item rows, only the large one on the right; when the cashier opens a product's photo on the till, the iPad shows it too.
- `useShownPhoto` store set by `ProductPhotoButton`'s viewer; the publisher sends it as `featured` while open. Rows send no thumbnail.
- No migration. Server update only, no desktop change.
- Verified: frontend tsc + eslint 0 errors + vitest 659 + next build; Playwright 76 + 78 14/14 on a fresh DB. Full Playwright suite not rerun.

## 2026-12-20 iPad customer display: cash screen shows only the amount, bright logo colours (docs/customer-display-ipad.md)

- Owner request: while waiting for cash show only the amount, large; no dark tones, colours like the shop logo, clear and bright.
- Cash view = "ยอดที่ต้องชำระ" + very large amount (change moves to the thank-you card). All customer screens light with the logo's rainbow stripe; the closed (night) screen stays dark on purpose. `.display-screen *` reverts the global grey border colour.
- No migration. Server update only, no desktop change.
- Verified: backend jest 314; frontend tsc + eslint 0 errors + vitest 658 + next build; Playwright 66 + 78 12/12 on a fresh DB (78 checks light backgrounds, the stripe, coloured borders, cash view amount only). Full Playwright suite not rerun.

## 2026-12-20 iPad customer display: big total at the bottom, scanned product photo on the right (docs/customer-display-ipad.md)

- Owner request: during a sale show the total as a big number at the bottom and the product scanned last large on the right (replaces centring the cart total).
- Optional snapshot field `featured` (name + full-size cover photo of the cart's last touched product; protocol v1). No photo = placeholder with the name.
- No migration. Server update only, no desktop change.
- Verified: shared tsc; backend tsc + jest 314 + e2e 214 passed / 9 skipped (fresh DB); frontend tsc + eslint 0 errors + vitest 658 + next build; Playwright 66 + 78 12/12 on a fresh DB. Full Playwright suite not rerun.

## 2026-12-20 iPad customer display: Home Screen icon opens the display, amounts centred (docs/customer-display-ipad.md)

- Owner report: the iPad Home Screen icon opened the login page; the amount on the right of the customer screen was not centred.
- Root cause: the root layout served the POS manifest (start_url /pos) on every page; the display page swapped it by script after Safari had read it. Fix: `ManifestLink` per area layout (back office -> POS manifest, /customer-display -> its own), in the server HTML. iPad: delete the old icon, add again from Safari, pair again from the new icon if asked.
- Transfer amount column centred (the cart total was centred too, then replaced by the new cart layout the same day).
- No migration. Server update only, no desktop change.
- Verified: frontend tsc + eslint 0 errors + vitest 656 + next build; Playwright 66 + 78 12/12 on a fresh DB (78 checks the served HTML manifest links of /customer-display and /login, and the centring). Full Playwright suite not rerun.

## 2026-12-20 iPad customer display: change screen 10 s, then idle (docs/customer-display-ipad.md)

- Owner request: keep the change screen 10 s; a new sale switches straight to the item list; after the change screen show the idle screen, not the paid items.
- `DISPLAY_THANKS_MS` 5 s -> 10 s (all payment methods). After it, the publisher sends `afterSale` -> idle with no lines / totals / member until the next sale's first scan (was: back to the cart, which could still show the paid bill, and idle only after 30 s).
- No migration. Server update only, no desktop change.
- Verified: shared tsc; backend tsc + jest 313; frontend tsc + eslint 0 errors + vitest 656 + next build; Playwright spec 78 10/10 on a fresh DB (change still up at 7.5 s while the till shows the paid bill, then idle with 0 lines; new test: a scan during the change screen shows the new item at once). Full Playwright suite not rerun (only 78 changed).

## 2026-12-20 iPad customer display: bank account without a QR shows its number (docs/customer-display-ipad.md)

- Owner request: on the customer payment screen, a bank account with no QR code shows the bank and account number.
- An account with no PromptPay ID and no QR picture: the iPad shows "โอนเข้าบัญชี" + bank name + account number (large) + account name next to the amount, instead of "กรุณาสแกน QR ที่จอพนักงาน". Data from หลังบ้าน > การเงิน > บัญชีธนาคาร & QR Code (`/accounts`). Optional snapshot fields `bankName`, `accountNumber` (protocol v1), validated in `shared/src/customer-display.ts`.
- No migration. Server update only, no desktop change.
- Verified: shared tsc; backend tsc + jest 313 + e2e 214 passed / 9 skipped (fresh DB; the relay test's exact payment fixture gained the two null fields); frontend tsc + eslint 0 errors + vitest 654 + next build; Playwright spec 78 9/9 on a fresh DB (new step: pick a no-QR account, the iPad shows bank / number / name, back to PromptPay shows the QR). Full Playwright suite not rerun (only 78 changed).

## 2026-12-19 iPad customer display round 2: LINE QR, points earned, QR hidden on a drop (docs/customer-display-ipad.md)

- Owner request: finish the three gaps of phase 1 on the same branch.
- **LINE add-friend QR on the idle screen**: new setting "ลิงก์เพิ่มเพื่อน LINE OA" in ตั้งค่า > ข้อมูลร้าน (`store_settings.line_friend_url`, additive migration `20261231010000_store_line_friend_url`). Only LINE OA links (https `lin.ee` / `line.me/R/ti/p` / `page.line.me`; `isLineFriendUrl` in `shared/src/customer-display.ts`), checked by the page, the DTO and every snapshot. Empty = no QR.
- **Points earned on the thank-you screen**: the server's `pointsEarned` of the saved bill -> "<masked name> ได้รับ +N แต้ม" (members only; offline-outbox bills show none).
- **QR hidden within 5 s when the iPad drops**: the display reacts to the browser `offline` event at once and hides the QR 4 s after the drop on an exact timer; it returns by itself. Server ping 15 s -> 5 s and watchdog 45 s -> 12 s (`DISPLAY_PING_MS`, `DISPLAY_WATCHDOG_MS`), so a silent drop (Wi-Fi up, server unreachable) hides the QR after about 16 s.
- Snapshot fields `pointsEarned`, `lineFriendUrl` optional (protocol stays v1). Server update only, no desktop change. Thai guide updated.
- Verified: backend tsc + jest 308 + e2e 212 passed / 9 skipped (fresh DB); `prisma migrate diff` empty; frontend tsc + eslint 0 errors + vitest 645 (incl. shared) + next build + Playwright full suite 277 passed / 4 skipped on a fresh DB (78 now also checks the LINE QR decode, "+32 แต้ม", and the QR hidden within 5 s with the iPad offline).

## 2026-12-19 Desktop server screen no longer reconnects the old server by itself (docs/desktop-server-setup.md)

- Owner bug: Ctrl+Shift+S to point a client at a new server bounced straight back before the new address could be typed.
- Root cause: the server screen always retried the address in the box every 3 s; the box holds the old address and the old server still answered.
- Fix (`desktop/connect-retry.js`, `connect-server.html`, `main.js`):
  - Opened by the cashier (Ctrl+Shift+S, menu, "เลือกเครื่องแม่เอง", hang dialog) = manual: nothing connects by itself; old address selected; only Test / Save / LAN scan connect. Also stops the start-up search and the page-load watchdog.
  - Shown because no server was found = auto as before, but the first touch on the box or a button stops the retry for good.
- **Desktop change**: every client PC needs the new client installer.
- Verified: `cd desktop && npm test` 43 passed (new `connect-retry.test.js`); page checked in Chromium with a stubbed `electronAPI`; no horizontal scroll at 1366×768, 1920×1080, 1093×614.

## 2026-12-19 Receiving more than the PO: ask at once, no stuck status bar (docs/po-over-receive.md)

- Owner bug: receiving more than the PO left "ใบรับสินค้ารอฐานข้อมูล … จำนวนรับเกินยอดคงเหลือ" at the top for good.
- Root cause: the server refused the receipt (nothing saved), but `purchase-receipt-sync.ts` kept every refused receipt in localStorage and the status bar showed it forever.
- Fix:
  - Receive form hint "เกินใบสั่งซื้อ +N" and a new dialog "รับสินค้าเกินจำนวนในใบสั่งซื้อ": keep the PO (default: all goods to stock, PO amount unchanged, over-receipt recorded) or change the PO to what arrived (re-priced, amount owed grows).
  - Server `receive` takes `overReceive: ADJUST_PO | KEEP_PO` (rule in `shared/src/po-receive.ts`); without it an over line is a clear 400.
  - Refused receipts are never kept; old ones are removed on page load (the stuck row clears by itself after the server update).
  - Receive dialogs' footers fit 1093×614 (the confirm button was off-screen).
- No migration. Server update only, no desktop change.

## 2026-12-19 Touch POS: categories on one row + phone floating cart button; CI spec 64 fix (docs/pos-touch-categories-cart.md)

- Owner request: the category chips took several rows above the products; on a phone the cart was at the very bottom of the page.
- Categories: one row ("ทั้งหมด", the chips that fit, "หมวดหมู่ทั้งหมด (N)"); the rest in a picker with search, product counts and arrow keys (`PosCategoryBar.tsx`, `lib/pos/category-bar.ts`).
- Phone (< 1024 px): round cart button with count and total at the bottom right from anywhere; tap = full-screen cart (customer, lines, pay), "เลือกสินค้าต่อ" / Esc goes back. Toasts move above the button.
- CI: `e2e/64…:88` failed on every main run (list bar wrapped at 1093 on CI fonts, 2 px slack locally). "ใบจัดของ" / "รูปบิล" are icon-only below xl → 52 px slack.
- No migration. Server update only, no desktop change.

## 2026-12-21 Colour / pattern options on one barcode, picked with counts in the POS and the LINE shop (docs/product-variant-options.md)

- Owner request: one barcode, several colours or patterns. The POS and the LINE shop pick them with a count each; they show as a note on the line; nothing picked = mixed (คละสีคละลาย).
- Back office: product form "ตัวเลือกสี / ลาย" chips (`VariantOptionsField`). It replaces the single "สี" box, which was never saved.
- Rule: `shared/src/variant-picks.ts`. Only the product's options; counts in the line's unit; never more than the line; the rest is "คละ". The server checks again at checkout and for LINE orders.
- POS: the "สี/ลาย" button or Shift+F2 opens `VariantPickDialog`. The note shows on the line and prints on the 80 mm and A4 receipts, picking slip, delivery note and bill picture. Lines with picks are not rolled into packs.
- LINE shop: picker in the order sheet and the cart. The order page, staff screen, picking slip and delivery note show it; "ไปขายที่ POS" carries it. Quotations store no picks.
- Additive migration `20270101000000_product_variant_options`: `products.variant_options`, `order_items.variant_picks`, `online_order_items.variant_picks`.
- Server update only, no desktop change.

## 2026-12-21 POS: new online orders stay on the sales screen until accepted (docs/pos-online-order-alert.md)

- Owner request: the POS should see new online orders. Before, there was a 10 s toast + chime, gone if nobody looked.
- `PosOnlineOrderAlert`: a red bar at the top of `/pos` while orders wait in ใหม่. It shows the count and the oldest order (no. · customer · pickup / delivery · total).
  - "เปิดออเดอร์" / Alt+O opens the order (`/online-orders?id=`).
  - × hides it until the next order; it clears itself when all are accepted or rejected (realtime).
  - It chimes again every 2 min while open, and the title shows "(N) ออเดอร์ออนไลน์ใหม่".
- The POS's own new-order toast is off (`OnlineOrderWatcher newOrderToast={false}`); the back office is unchanged.
- No migration. Server update only, no desktop change. Playwright spec 82.

## 2026-12-21 Quotation save: clear message, back to the list (docs/quotation-save-feedback.md)

- Owner: after "บันทึก" the quotation screen stayed as it was. The only message was a small grey one in the corner, so it was unclear whether it had saved.
- Saved: a green message at the top ("บันทึกใบเสนอราคา QT… แล้ว"), back to the list with the quotation picked out; "เปิดอีกครั้ง" opens it to print or convert.
- Not saved: a red message at the top with the reason and a red box "ยังไม่ได้บันทึก: …" above the footer; the editor keeps the changes. The button reads "กำลังบันทึก…" while it works.
- No migration. Server update only, no desktop change. Playwright spec 83; spec 71 follows the new flow.

## 2026-12-21 A4 PDF: Thai text no longer cut in half (docs/a4-pdf-thai-text.md)

- Owner: an installment receipt exported to PDF had every item name, the "ชำระงวดที่ 1" / "ต้นฉบับ (ORIGINAL)" badges and "หน้า 1/1" cut in half.
- Cause: html2canvas measures font baselines with a 1×1 GIF `<img>`; Tailwind's `img { display: block }` broke the measurement, so all text was drawn ~1/3 line low and clipped boxes cut it.
- Fix: `pdf-print-service.ts` adds the `display: inline` override for that GIF around every capture. This covers all A4 PDFs, shift summary, labels and the bill picture; `BillImageCard`'s own copy was removed.
- Direct print was not affected (HTML print). No migration. Server update only, no desktop change. Playwright spec 84 checks the drawn picture and fails without the fix.
- Sharper print: each A4 PDF sheet is now 384 ppi PNG (`A4_PDF_SCALE = 4`), was 240 ppi JPEG. A 1-sheet receipt went from 0.63 MB to 0.85 MB and takes ~3 s; 80 mm slips are unchanged.

## 2026-12-21 Member purchase report (docs/member-purchase-report.md)

- Owner: "เพิ่มรายงานที่สามารถดูยอดซื้อของสมาชิกแต่ละคน". The customers report tab (รายงาน → 5. วิเคราะห์ลูกค้า & อายุหนี้) was extended; there is no new page.
- New "แสดง: ลูกค้าทั้งหมด / เฉพาะสมาชิก" filter (`tab=customers&list=members`) hides the walk-in row. Paging, sort, search, footer and export follow it.
- A member's name opens their purchases for the page's period (`GET /reports/member-purchases`): bills, net spending, average, debt now; products bought (qty net of returns, amount with the bill-discount share); bills (payment methods, returns); monthly totals. Keys 1/2/3, Esc.
- Net spending equals the member's row of the customers tab. No migration. Server update only, no desktop change. Backend e2e + Playwright spec 85.

## 2026-12-22 Picking check: type the count, tick shows the full count (docs/picking-check-count.md)

- Owner: "หน้าเช็คของ ต้องสามารถคีย์จำนวนเองได้ เพราะบางทียิงเกิน บางทียิงไม่ได้เพราะสินค้าชิ้นใหญ่ แล้วเวลาติ๊กถูกหน้ารายการเอง ก็ให้ขึ้นจำนวนว่าครบด้วย".
- Each line of the check window has a count box: click it or press F2, type, Enter; Esc puts the old count back.
- − / + (with the scan box empty) step the selected line by 1.
- A tick (click or Space) shows the full quantity, and the state reads "ครบ (ติ๊ก)". Untick gives back the count from before.
- A line that is complete from scans keeps its count when its box is clicked.
- Frontend only. Server update, no desktop change. vitest + Playwright spec 86; spec 71 unchanged and passing.

## 2026-12-22 LINE shop: customer note per item (docs/online-shop-line-note.md)

- Owner: "หน้าเว็บในไลน์ต้องมีให้ใส่โน๊ตได้เวลาเลือกสินค้าแต่ละรายการ".
- A "โน้ตถึงร้าน" box in the order sheet and on each cart item (max 120 characters).
- The note shows on the order page, the staff order screen, the picking slip and the delivery note. On "ไปขายที่ POS" it goes into the bill note.
- Additive migration `20270102000000_online_order_line_note` (`online_order_items.note`). Server update, no desktop change.
- Backend e2e, shared/vitest tests, Playwright spec 87.

## 2026-12-22 Colour / pattern options: one small box each, 5 to start, up to 15 (docs/product-variant-options.md)

- Owner: "ตัวเลือกให้ทำเป็นแบบช่องไม่ต้องใหญ่ กดเพิ่มช่องได้ พื้นๆก็ทำช่องทิ้งไว้ตั้ง 5 ช่อง แล้วกดเพิ่มได้เรื่อยๆเต็มที่ 15 อัน".
- The product form shows one small box per option: 5 to start, "+ เพิ่มช่อง" up to 15.
  - Enter moves to the next box; pasting a comma list fills the next boxes; × clears a box.
- `VARIANT_OPTIONS_MAX` is now 15 (was 40).
- Frontend + shared rule; no migration. Server update, no desktop change. Playwright spec 81 updated.

## 2026-12-22 Google login: Gmail linked to a shop user (docs/google-login.md)

- Owner: "เปลี่ยนเป็น ล็อคอิน google แทนไปเลยสิ แล้วให้ผูก gmail เข้ากับ user ของร้านไปเลย" + "แล้วล็อคอินนี้ใช้กับหน้าล็อคอินเข้าร้านด้วยเลยนะ".
- Gate: Google as the Cloudflare Access login method, with a longer session (owner's setting; Thai guide updated).
- App: `users.google_email` is set on the users page. From outside, `/login` shows "เข้าสู่ระบบด้วย Google" for the user linked to the verified Access e-mail (`GET /auth/remote-identity`, `POST /auth/login-google`).
- LAN and password / PIN login unchanged. Audited `LOGIN_REMOTE` method google.
- Additive migration `20270103000000_user_google_email`. Backend e2e, shared test, Playwright spec 88.

## 2026-12-23 Claim above the customer's quota: manager PIN at payment (docs/claim-over-quota-pin.md)

- Owner: a member with 2 claimable units (also bought before the program) could not claim 3; wants a PIN instead.
  Bug: claiming first and picking the member afterwards skipped the check.
- The POS claim window takes any quantity up to the cart line and warns. At payment the server asks a manager / owner PIN
  (`CLAIM_OVER_QUOTA`, `claimOverQuotaReasons`) for claimed units the member's purchases do not cover, or when no
  member is picked, whatever the cashier's discount limit. Managers / owners selling are exempt, as for other approvals.
- No migration. Server update, no desktop change. Unit + backend e2e, Playwright spec 89.

## 2026-12-23 iPad customer display: LINE add-friend QR and member "ผูก LINE" QR (docs/customer-display-ipad.md)

- Owner: QR to add the LINE OA and QR to link a member with LINE on the customer screen, ideally one QR for both, the OA one also on its own.
- POS "จอลูกค้า" window: "แสดง QR เพิ่มเพื่อน LINE" (full screen on the iPad, off on ซ่อน / payment / 2 min) and "ผูก LINE ให้ <member>" (opens the existing counter link QR, docs/line-link-qr.md). The link QR window now mirrors its QR on the iPad (also from "ส่ง LINE"); "ผูก LINE เรียบร้อย" once linked; Esc / expiry takes it off.
- One scan links and adds the shop: LIFF sign-in + the LIFF app's Add friend option (LINE Developers setting, steps in the doc). Optional snapshot field `lineQr` (protocol v1), `isLineLinkUrl` in `shared/src/customer-display.ts`.
- No migration, no new API, no desktop change: server update only.
- Verified: shared tsc; backend tsc + jest 322 + e2e 218 passed / 9 skipped (fresh DB); frontend tsc + eslint 0 errors + vitest 683 + next build; Playwright 69 + 78 14/14 on a fresh DB (new 78 step: add-friend QR decoded, member link QR decoded equal to the till's, masked name, gone on Esc, no overflow at 4 iPad sizes). Full Playwright suite not rerun. The "linked" iPad state is covered by vitest / shared tests only.

## 2026-12-23 Transfer payment and stock adjust windows fit the screen (docs/dialogs-fit-screen.md)

- POS transfer (QR / โอนเงิน) window: no scrolling at 1366x768, 1920x1080, 1093x614, even with two rows of accounts; the QR sizes itself to its card (container query) with the amount / name beside it; short screens get one-line accounts and no instructions box.
- Stock adjust window: no scrolling at those sizes; the buttons were cut off at the bottom (DialogFooter negative margins inside a p-0 window), now 16 px from the edge; picker + stock, amount + preview side by side, reasons in 3 columns.
- No migration, no API change, server update only.
- Verified: frontend tsc + eslint 0 errors + vitest 683 + next build; Playwright 12, 14, 32, 35, 41, 52, 68, 78, 90 46/46 on a fresh DB, and 90 with 12 accounts (3 rows; 4 per row from 7 accounts, one line each). A full suite run before the last transfer tweaks: 294 passed, 89 then failed with the 11 accounts other specs leave (fixed since), 60 (scan focus) failed as on earlier CI runs.
- Spec renamed `90-dialogs-fit` on merge (89 is the claim spec).

## 2026-12-23 "สมัครสมาชิก" QR: walk-ins sign up by phone through LINE (docs/line-link-qr.md)

- POS "จอลูกค้า" with no member on the bill: "สมัครสมาชิกด้วย LINE" QR (also on the iPad); the customer types name + phone on /shop/signup; a new phone becomes a level-1 member linked to that LINE account and goes on the bill at once.
- A phone already on a member is never linked on the typed number: it becomes a pending LINE link request for a manager (duplicate check ignores dashes / spaces / +66).
- One QR = one sign-up (signed token with a nonce, 15 min); no migration; server update only.
- Verified: backend tsc + jest 324 + store-flow e2e 216 (fresh DB); frontend tsc, eslint 0 errors, vitest 685, next build; Playwright 69 + 78 14/14.

## 2026-12-23 LINE shop: sharp photos, owner-chosen home page, "แสดงในหน้าเว็บขาย LINE" per product (docs/online-shop-photos-home-visibility.md)

- Owner: shop photos are blurry (cards too big?); choose which categories / สินค้าใหม่ the home page shows; a per-product
  option to show it in the shop or not.
- Cause of the blur: cards showed only the 240 px thumbnail, stretched about 2x on phones. Cards now send `srcset` (thumb
  240w + full 900w) with `sizes` from the cards per row; card size unchanged.
- หน้าแรกร้านออนไลน์ gets "สินค้าที่แสดงในหน้าแรก": category rows auto (old) or the owner's list (up to 8, in order), and
  สินค้าใหม่ล่าสุด at the bottom / top row / off (`online_shop_config.home_sections`, `shared/src/shop-home.ts`).
- Product form checkbox "แสดงในหน้าเว็บขาย LINE" (`products.show_online`, default on): off hides the product from every
  shop path and refuses shop orders with it; POS unchanged.
- Migration `20270104000000_product_show_online_home_sections` (additive). Vitest, backend e2e, Playwright spec 91.

## 2026-12-24 PO entry: add a new product from the grid, then add it to the table (docs/po-new-product.md)

- Owner: while keying PO lines, create a new product on that page with the normal product window; after saving, ask
  whether to put it in the table.
- The grid search has "เพิ่มสินค้าใหม่" (Alt+N), the header a "สินค้าใหม่" button. Same `ProductFormDialog`, prefilled with
  the typed name / barcode and the PO's supplier. After saving: "เพิ่มสินค้านี้ลงในตารางเลยไหม?" (เพิ่มลงตาราง / ไม่เพิ่ม).
- Frontend only (no server change, no migration). Playwright spec 92.

## 2026-12-24 Product photo editor: logo watermark (docs/product-photo-edit.md)

- Owner: "ทำให้ใส่โลโก้เป็นลายน้ำทับภาพได้". Fourth tool "ลายน้ำ" (key `4`) in the photo editor (many-photos page and product form):
  shop logo from the settings or another file, 9 places, size, strength, and "ใส่โลโก้ทุกรูป" which keeps each photo's own frames.
- Frontend only: no migration, no backend or `desktop/` change. Tests: Vitest `photo-edit.test.ts`, Playwright `93-photo-edit.spec.ts`.

## 2026-12-24 Product photo editor: hide / remove prices on photos (docs/product-photo-edit.md)

- Owner: remove prices from many product photos, by covering or erasing.
- New page `/products/photos` (header button and bulk bar on `/products`) and a dialog in the product form: blend into the background, cover with a label, crop; frames copied to other photos or used on all.
- Server: `POST /products/photos`, `POST /products/photos/:imageId/replace` (new row in the old one's place, audit `PRODUCT_PHOTO_EDIT`). Pictures from the computer: download as JPEG / ZIP.
- The original photo is not kept after saving (the save question says so; "เก็บรูปเดิม" downloads it first).
- No migration, no desktop change.
- Verified: backend tsc, jest 328, e2e 221 passed (9 skipped) on a fresh DB; frontend tsc, eslint 0 errors, vitest 693, next build; Playwright full suite in two halves on fresh DBs: 305 passed, 4 skipped, 2 failed on the first run. `93` measured the picture while it was still resizing (test fixed: waits until it is at rest). `43` (online order -> POS) did not open the POS within 15 s while both halves shared the machine; cause not found, not touched by this round. Both then passed 3 of 3 runs on fresh DBs. Only tried on generated pictures, not yet on the owner's real ones.

## 2026-12-25 Bill pictures: 12 lines each, total + QR always apart; "ไลน์ร้าน" for any bill (docs/pos-bill-image.md §6)

- Pictures (copy and LINE): at most 12 lines each, then always one with the total, payment and QR (`billImagePages`, `billPictures`). Copying goes picture by picture in `BillPagesDialog` (Enter = next); save-all as files.
- "ไลน์ร้าน" sends any bill (walk-in, member without LINE, closed) to the staff LINE group of ตั้งค่า > ร้านออนไลน์; staff forward it. Also in the "ผูก LINE" QR window. `GET /online-shop/bill-image/shop-status`; `POST /online-shop/bill-image/line` now takes `target` and `pictures[]` (5 messages per LINE call, `LineService.pushAll`).
- Additive migration `20270105000000_pos_bill_image_no_member` (`pos_bill_images.customer_id` nullable). No `desktop/` change.
- Verified: backend jest 330, backend e2e 225 (fresh DB; `full-backup` skipped locally, runs in CI), vitest 704, tsc / eslint 0 errors, next build, Playwright 68 + 69 + screenshots at the 3 sizes; the full Playwright suite in CI.
- Not tested against the real LINE service or the shop's server.

## 2026-12-25 Bundle stock: receiving / adjusting a set changes its parts (docs/bundle-stock.md)

- Owner bug: PO of 24 sets put 24 on the set itself; parts A and B unchanged, history 1023 vs table 0.
- One rule (`backend/src/inventory/bundle-parts.ts`) for PO receive, adjustment, supplier return, claim replacement and
  file import (sale, void and customer return were right already).
- Stock left on a set: notice + "สต็อกค้างในสินค้าจัดชุด" on the stock page, the user confirms how many sets go to the parts.
- Stock card of a set points to its parts; the dialog fits 1093 px (was cut on both sides, close button cut off).
- No migration, no `desktop/` change (server update only).
- Verified: backend tsc + jest 333 + e2e 229/229 (fresh DB); frontend tsc + eslint 0 errors + vitest 704 + next build;
  Playwright 98 (new) and the product / PO / claim / dialog specs.
- Also added: opt-in scanner timing diagnostic `97-scanlog.spec.ts` (`SCANLOG=1`).

## 2026-12-26 — Supplier bills: names / costs, short receipts in red, supplier bill number + date, sharper dialogs
- See `docs/payable-bill-details.md`. New migration `20270106000000_po_supplier_invoice_date`. No desktop client change.

## 2026-12-24 POS slowness check; stock card loads on its tab, no count; product answers without photo data (docs/pos-slowness-2026-12-24.md)

- Owner: the cashier has been slow since 12-23 (drawer, scan, print); does the stock card load everything; are photos the cause.
- Finding: scanning is local and the desktop app did not change, so v1.5.35–37 do not explain it. Check the shop PCs.
- Fixes:
  - `productInclude` reads photo metadata only, plus url / thumbUrl, so no MB-size data URLs in GET /products/:id, barcode, create or save;
  - stock card read only when its tab opens, tab shows no "(N)", the extra full count only with `allCount=1`;
  - partial index `audit_logs_stock_created_at_idx` (migration `20270107000000_stock_movement_index`).
- Verified: backend tsc, jest 328, e2e 224 passed (9 skipped) on a fresh DB; EXPLAIN uses the new index; frontend tsc, eslint 0 errors, vitest 702, next build; Playwright full suite 288 passed, 4 failed (07 and 28 were then fixed, 29 failed on a random weak PIN in setup, 60:136 is the known flaky one); rerun of 07, 28, 29, 39, 60, 92, 93 on fresh DBs all passed.

## 2026-12-27 POS: more than the stock needs a manager PIN (docs/pos-stock-short.md)

- Owner: "สินค้าเหลือ 1 ชิ้น แต่ขายมากกว่า 1 ชิ้นได้ ทำให้สต๊อกติดลบ"; chose "ข้อ 1 ใส่ PIN ได้".
  This replaces "overselling stays allowed".
- Checkout adds approval reason `STOCK_SHORT` (`stockShortReasons`) when a bill takes more than the stock (per product,
  bundle parts included). The manager-PIN window as for the other rules.
- Not stopped: ADMIN / MANAGER sellers, offline bills resent (`offlineReplay` / sync-offline), services.
- POS warns at once (`PosStockShortWatcher`, `lib/pos/stock-short.ts`).
- No migration, no `desktop/` change.

## 2026-12-28 POS: alert when a customer chats with the LINE OA (docs/pos-line-chat-alert.md)

- Owner: the LINE OA app on the phone rings too softly, so customers' messages go unheard. Chose "ให้ POS เตือนแชตลูกค้า".
- Webhook: customers' 1:1 message events are recorded in `line_chats` (`LineChatService`; additive migration
  `20270108000000_line_chats`). The server never replies, so OA Manager chat is unchanged.
- POS green bar `PosLineChatAlert`: count, newest name · preview · time, chime + every 2 min. "ตอบแล้ว" (Alt+L) clears
  it on every POS; "เปิดแชต LINE OA" opens chat.line.biz.
- No LINE OA setting change when the staff-group webhook already works (Chat and Webhook both on).

## 2026-12-28 A4 PDF with real text: sharp table text on paper (docs/a4-pdf-sharp-text.md)

- Owner: "ตัวหนังสือในตารางเอกสาร A4 เบลอ ดูแล้วลายตา".
- Cause: the A4 PDF ("ดาวน์โหลด PDF" / "เปิดแท็บใหม่") was a picture of each sheet. Printed, the letters' grey edges
  became a dot pattern.
- Fix: the desktop app writes the PDF from the print HTML (`desktop/a4-pdf.js`, `electronAPI.a4Pdf`), so text stays text.
  The web uses it through `buildA4PdfBlob`, with the picture PDF as the fallback (browser / older app).
- Needs a new desktop app version (clients update from the server).

## 2027-01-02 Touch sales screen: clean layout (docs/pos-touch-clean.md)

- Touch /pos only: helper strips gone (scanner note, key strip, "เลือกอยู่" label), toolbar icons with labels where there
  is room, auto-fit product grid (4:3 picture, 15 px names), cart lines name+total / price / buttons+stepper (40 px
  targets), ยอดรวม + ส่วนลดท้ายบิล on one row, wider ชำระเงิน; toasts moved off the cart. Round 2: bill tools behind one ⋯,
  line tools (ส่วนลด/เคลม/ลบ icons) behind the line's ⋯, tap the price = แก้ราคา; lines ≤ 100 px. Branch only.

## 2027-01-02 ยังไม่ได้นับ instead of stock 999 (docs/stock-uncounted.md)

- `products.stock_uncounted`: sells without the stock check; out of stock value / low alerts; the first count is the
  opening stock (`STOCK_OPENING`, not a P&L write-off) and clears it. Products › "ยังไม่ได้นับ" filter + a window that lists
  the 999 products (all ticked, untick the real ones) and marks them. Migration 20270110000000_stock_uncounted.

## 2027-01-02 Disabling a product sets its stock to 0; disabled products are not listed (docs/product-disable-zero-stock.md)

- ปิดการใช้งาน (single, bulk, PATCH) = SET 0 through the audited adjustment, reason "ปิดใช้งานสินค้า"; /products has no
  status filter (products in use only), /inventory asks status=active. Nothing is deleted; history unchanged.

## 2027-01-02 Products by supplier report + every supplier product in the PO window (docs/supplier-products-report.md)

- `GET /reports/supplier-products`, page รายงาน › สินค้าตามผู้จำหน่าย; the PO "สินค้าผู้จำหน่าย" window lists every product of
  the supplier (bound or bought) with จุดสั่งซื้อ, ขาย 30 วัน, ค้างรับ, last purchase; ถึงจุดสั่งซื้อ filter.

## 2027-01-02 Online orders: accept then pay, new orders in the POS held bills (docs/online-orders-accept-then-pay.md)

- Owner: no LINE message for every status; only รับออเดอร์ then รอรับชำระ; new orders straight into บิลพัก with รับงาน.
- Steps ใหม่ → รับงาน · รอชำระ → เสร็จ; the POS payment closes delivery orders too; customer LINE: accept + cancel only.

## 2027-01-02 POS sales history search cleared on close (docs/pos-history-search-reset.md)

## 2027-01-02 Member address + Google Maps link (docs/member-address-map-link.md)

- Owner: "ในหน้าเพิ่มสมาชิกด่วน ให้มีช่องสำหรับที่อยู่ และ url location ด้วย จะเอาไว้ใส่ลิงค์ google map".
- POS quick member form: address + map link. Back office member form: map link; member details: address + "เปิดแผนที่".
- `cleanMapUrl` (shared): web links only, pasted text dropped; stored in `customers.profile.mapUrl`, no migration.

## 2027-01-01 รับงาน online orders on the POS (docs/pos-accept-online-order.md)

- Owner: "ทำให้กดรับงานออนไลน์ได้ที่หน้า POS เลย".
- The POS red bar has "รับงาน (Alt+A)": a window with the oldest new order (items, line notes, address, total; fee for
  delivery), Enter accepts with the existing accept API. "เปิดออเดอร์ (Alt+O)" stays. Frontend only.

## 2026-12-31 HTTPS only from outside the shop (docs/https-remote.md)

- Owner: Chrome on a phone warned the site was unsafe after the Cloudflare e-mail code on pos.<domain>; "แก้โค้ดให้เป็น https ทั้งหมด".
- Checked over real https (local https front + staff gateway): 27 pages and routes, no http request, no http
  redirect, no mixed content. Stored picture addresses were not tried (empty test database).
- Pages for the staff / shop host opened with https now carry `upgrade-insecure-requests` + HSTS (`proxy.ts`); LAN
  unchanged. Staff LINE alert links default to `https://<STAFF_REMOTE_HOST>` when it is set.
- If the warning stays: a red "Dangerous site" page = Google Safe Browsing (Search Console review); "connection is not
  private" = Cloudflare certificate.

## 2026-12-30 Transfers by customer and receiving account; the account on debt receipts (docs/transfer-receipts-report.md)

- รายงาน > ช่องทางชำระ: "รายการเงินโอนเข้าบัญชี" lists every transfer / QR (sales, debt receipts, refunds) with the
  customer and the bank account + number, filter by account, search, Excel.
- `debt_payments.bank_account_id` (backfilled from the ledger); the 80 mm slip and the A4 debt receipt print the
  receiving account.

## 2026-12-30 New online order: bill picture with line notes in the staff LINE group (docs/online-order-staff-image.md)

- The new-order group alert adds server-drawn bill pictures (`online-order-image.ts`, `@napi-rs/canvas` + bundled
  Sarabun): every line, colour picks, the customer's line notes highlighted, totals; 15 lines a picture, at most 4.
- Needs the https shop address (LINE loads the picture); text only otherwise. Reminders stay text.

## 2026-12-30 Online hold made a second bill again; stale cashier pages (docs/pos-stale-build-and-online-hold.md)

- Causes: pages left open across the update ran the old hold (always a local copy); the v1.5.44 hold used the claimed
  edit, so another user's picking claim refused it and the POS kept a local copy; that copy could not be paid once
  the order was cancelled.
- `POST /online-shop/orders/:id/pos-hold` (the bill's terminal ignores the picking claim); checkout of a cancelled /
  missing order = `ONLINE_ORDER_GONE` and the POS offers "ขายเป็นบิลปกติ"; `StaleBuildBanner` reloads the POS (or asks)
  when the server build changes.

## 2026-12-29 Online order: an added product gets the member's price (docs/online-order-add-level-price.md)

- Owner: an online order from a member, edited in the back office with "เพิ่มสินค้า", got the retail price.
- Cause: `ProductPicker` in `OnlineOrderDetail.tsx` used the catalogue unit price (ราคา 1), and the page always sends
  `unitPrice`.
- Fix: the picker prices at the order's level (`shownUnitPrice`, POS rule; packs included). e2e 97.

## 2026-12-29 POS: green online-order bar removed (docs/pos-online-order-banner-removed.md)

- Owner: the green strip on top of the POS when an online order is opened as the bill wastes space.
- Removed `OnlineOrderCartBanner`. The order number stays in the bill note, the picking state in the held-bills list.

## 2026-12-29 POS: holding an online order saves it back (docs/pos-hold-online-order.md)

- Owner: an online order opened at the POS, edited, then held, became a second held bill; the order kept its old lines.
- `holdBill` on a cart with `onlineOrderId` now PATCHes the order (cart prices, packs, discounts, picks, line notes
  kept) and adds no local held bill. A refused save keeps the local held bill as before.

## 2026-12-29 Server did not start after the v1.5.44 update: stale pid file (docs/server-update-restart.md)

- Not caused by v1.5.44 (no change in the update path). `purim-server.js --stop` kills by force and left
  `logs\purim-server.pid`. During the build Windows reused that PID, so the control panel thought the server was
  running and did not start it.
- Fix: `--stop` and install step 5 delete the pid file. The launcher and the control panel trust it only for a
  node.exe. The install ends with a second start if the server does not answer.

## 2026-12-29 Delete a shop bank account; "เลิกใช้" when it has history (docs/bank-account-delete.md)

- Owner: "ทำให้ลบ บัญชีธนาคารได้ด้วย เพราะมีบัญชีที่เลิกใช้ด้วย".
- Never used: deleted. Used: "เลิกใช้" (its ledger account closed; balance must be 0; default moves). Old bills and
  reports keep its name. Payment screens and the LINE shop QR no longer offer it. "กลับมาใช้" turns it back on.
- No database change: the existing `money_accounts.is_active` flag is used.

## 2026-12-29 Cancel a received PO (docs/po-cancel-received.md)

- Owner: "ทำยกเลิก PO ด้วย". A received PO can now be cancelled.
- Its received stock goes out (its own batches first, then FIFO, with a stock-card line), and it leaves the payables.
- Refused when the PO was paid (roll the payment back first) or when its goods were sold (use the supplier return).

## 2026-12-29 Online orders: member level applied when the member is known later (docs/online-order-member-level.md)

- Owner: member levels did not work for online orders, nor when the bill was opened at the POS.
- Cause: an order is priced once, at the level its LINE account had when ordering. Linking later, choosing the
  member in the order window, or changing the level never re-priced it, and the POS opened it at those prices.
- Linking a LINE account now re-prices its NEW orders (accepted ones get the member).
- New `POST /online-shop/orders/:id/member-price` ("คิดราคาสมาชิกใหม่") in the order window.
- The POS asks "ใช้ราคาสมาชิก?" when the order level differs from the member's.

## 2026-12-29 Cancelled bill back into the cart; PO revert to draft and copy (docs/po-revert-copy.md)

- Cancelled sales bills: "ดึงรายการกลับใส่ตะกร้า" in POS history (tab ยกเลิก) and the back-office bills page.
- `POST /purchase-orders/:id/revert`: an issued PO with nothing received / paid goes back to DRAFT. Received, paid or
  cancelled are refused.
- "คัดลอกเป็นใบใหม่" (any PO) opens the create screen with its lines.

## Production Readiness Work In Progress

### Product Data

Backend currently persists:

- Product master rows
- Product barcodes
- Product packaging units (`product_packaging_units`)
- Product images (`product_images`)
- Product wholesale price steps (`product_wholesale_prices`)
- Categories
- Supplier links through `ProductSupplier`
- Stock batches

Frontend still stores some product-related data in browser storage:

- `pkg_<productId>` packaging units as fallback only after backend save failure
- `img_<productId>` product images as fallback only after backend save failure
- `ws_<productId>` wholesale price steps as fallback only after backend save failure
- `custom_products` fallback copies after backend failures only

Next implementation target:

- Migrate supplier-specific product cost entries from product form into `ProductSupplier`.
- Remove remaining product fallback reads once migration confidence is high.
- Add backend validation/error messages for duplicate SKUs and duplicate barcodes so import failures are easier to understand.

### Other Browser Storage Still To Migrate

- `custom_stock_movements`
- `custom_purchase_orders`
- `custom_suppliers`
- `custom_customers`
- `custom_claims`
- `custom_claim_replacements`
- `custom_supplier_return_notes`
- `custom_payment_vouchers`
- `custom_bank_accounts`
- `pos_shifts_history`
- `pos_shift_closure_summaries`
- `pos_cash_transactions`
- `pos_completed_orders`
- `pos_store_settings_v2`

Some corresponding database tables already exist. The remaining work is to remove frontend-only services and route every business mutation through backend APIs.

## Priority Order To Reach Production-Ready

1. Sales and stock integrity: verify POS checkout, void order, FIFO stock deduction, receiving stock, and product import using only backend state.
2. Cash and shift integrity: finish replacing frontend shift-store local summaries with backend shift APIs. Cash movements now persist to DB, but some local state remains for UI immediacy.
3. Claims and supplier returns: expand backend schemas to store full claim resolution details, replacement warranty records, supplier return items, and credit-note application history. Current backend has claim and supplier-return note basics, but frontend services still hold richer business state in localStorage.
4. Customer loyalty and debts: verify all point earning/redeeming and debt payment flows mutate backend customer/debt records only.
5. Reports: make report pages consume backend report APIs or backend-backed entities only; remove fallback reads from `pos_orders` and other browser keys.
6. Device-only preferences: keep cash drawer hardware settings and UI preferences local because they are terminal-specific, not business records.

## Rules For Future Agents

- Update this file every time code changes affect persistence, API contracts, import behavior, or production readiness.
- Treat PostgreSQL/backend as the source of truth.
- Do not use `localStorage` for business records unless explicitly documenting it as a temporary fallback.
- IndexedDB is acceptable only for offline cache/outbox behavior and must sync from/to backend.
- Be careful with product `basePrice`: in backend schema it is the selling/base price, while the product page has historically used `basePrice` as display cost. Prefer explicit `costPrice` for cost and `priceLevel1`/`basePrice` for selling price.
- Product code/SKU and barcode are separate identifiers. Never copy SKU into barcode just because barcode is blank.
- **One source for every business calculation (2026-11-12)**: arithmetic used by both the server and the screens lives only in `shared/src` (pricing, po-calc, qty, bangkok-date, money); never copy it into `backend/src` or `frontend/src/lib`. Report figures are computed only by the server (`GET /api/reports/tabs`), in PostgreSQL (`backend/src/reports/report-sql.ts`; `report-tabs.ts` is the readable JS spec, the e2e parity tests check both agree); pages must not download rows to add them up, and long lists are paged by the server.
- **Git workflow (owner's instruction, 2026-11-07)**: work directly on `main` and push to `origin/main` when done (no feature branches or pull requests). Commit code first, then rebuild the installers and commit them separately, so the version recorded in the installers matches the code.
- **Desktop Application Policy (Installer Folder Only)**: All desktop application executables, scripts, and deployment files for both **Server** (`Installer/Server/`) and **Client** (`Installer/Client/`) must be updated and maintained strictly in the `Installer` directory only. Never scatter or distribute installers outside the `Installer` directory.
- **Installers are GitHub Release assets, never committed (2026-11-11; replaces "rebuild the installers and commit them" above)**: `.exe` files and `client-version.json` are git-ignored. To ship a version, commit the code, then `git tag vX.Y.Z && git push origin vX.Y.Z`; `.github/workflows/release.yml` (windows-latest) builds `Purim-POS-Server-Setup.exe`, `Purim-POS-Client-Setup.exe` (app version = tag), `client-version.json`, `Purim-POS-Server-Payload.zip`, `SHA256SUMS.txt`, smoke-tests them and publishes the release. Local test builds go to `Installer/dist/` (ignored) via `Installer/build-installers.ps1` (Windows) or `Installer/build-installers.sh` (Linux). Do not rewrite history to purge the old committed binaries.

## Verification Log

- 2026-09-02: `frontend` `npm run build` passed after product import, barcode, checkbox, admin clear, and product cost display fixes.
- 2026-09-02: Added migration `20260902000000_product_persistence` and executed it against local PostgreSQL `pos_purim` on `localhost:5433`.
- 2026-09-02: `npx prisma validate` passed.
- 2026-09-02: `npx prisma generate` initially failed with EPERM because the backend process locked Prisma's query engine DLL. Stopping the backend process on port 3001 allowed generate to pass.
- 2026-09-02: `backend` `npm run build` passed after Prisma Client generation.
- 2026-09-02: `frontend` `npm run build` passed after product persistence changes.
- 2026-09-02: Backend restart compiled successfully and mapped `DELETE /api/products`, but one restart attempt hit `EADDRINUSE` because another process was already listening on port 3001.
- 2026-09-02: Added migration `20260902001000_store_settings_fields` and applied it to local PostgreSQL.
- 2026-09-02: Added migration `20260902002000_cash_movements` and applied it to local PostgreSQL.
- 2026-09-02: `backend` and `frontend` `npm run build` passed after settings and cash movement persistence changes.
- 2026-09-02: Backend dev server restarted successfully and mapped `POST /api/shifts/:id/cash-movements`.
- 2026-10-26: Completed multi-agent production readiness upgrade across Shift/Cash integrity, Stock Movement DB audit logs, Customer Claims & Replacement Warranties, Supplier Return Notes, Server-side RBAC (`RolesGuard`), `ClientDbSync` 15s multi-terminal real-time sync, Executive Reports backend analytics (`GET /api/reports/analytics`), and Database Backup APIs (`POST /api/server-control/backup`). Both `backend` (`npm run build`) and `frontend` (`npm run build` - 32 routes) passed with zero TypeScript errors.
- 2026-11-07: Installers rebuilt as one file per machine. `Installer/Server/Purim-POS-Server-Setup.exe` (NSIS, built by `Installer/build-installers.sh server`): copies the source code to `C:\PurimPOS` and runs `Installer/Server/setup/install-server.ps1`. That script installs Node.js 22 and Docker Desktop if they are missing, reuses the existing `pos-purim-db` container (copying `.env`, `.jwt-secret`, uploads and backups from the old checkout), runs `pg_dump` before any change, then runs `npm ci` and `backend/scripts/prepare-database.js`. prepare-database.js clears failed migrations, baselines databases that have no migration history, runs `migrate deploy`, seeds a database that has no users, and reports drift. The script then builds the backend and frontend, opens TCP 3000 in the firewall to the LAN subnet only, adds a Startup shortcut, desktop and Start-menu shortcuts and a "repair" shortcut, and starts `Installer/Server/setup/purim-server.js`, a production launcher that restarts the backend and frontend if they crash and writes logs to `logs/`. `Installer/Client/Purim-POS-Client-Setup.exe` is the Electron 1.1.0 NSIS installer, per machine. The old dev-mode ServerManager, bat files and portable exe were removed from `Installer/`. Verified on Linux: prepare-database ran correctly for an existing database, a fresh one, a legacy one without history and a failed-P3009 one. A clean install from the payload passed npm ci, the database step, both builds and the launcher (login OK). Both installers also extracted and installed silently under wine, and the uninstaller kept the data. The PowerShell steps have not been run on real Windows.
- 2026-11-07: Added "อัปเดต Purim POS จาก GitHub" shortcut (`Installer/Server/setup/update-from-github.ps1`): fine-grained read-only token stored with DPAPI in `update-token.dat`, compares `VERSION.json` with latest commit on `main`, downloads zipball, replaces program files (keeps .env/uploads/backups/logs), then runs install-server.ps1 (backup, migrate, build, restart). Not yet run on real Windows.
- 2026-11-07: Added `/monitor` pixel-art store monitor (canvas scene drawn from code in `frontend/src/components/monitor/pixel-engine.ts`): one counter per terminal with cashier/customer sprites and screen colour by action (idle/scanning/payment/drawer/claim/void), offline "Z" (orange = shift still open), HUD (online count, busy, today sales/bills, open shifts, pending approvals), server status bars, inspect panel with live cart, and an event log derived from telemetry diffs. `GET /api/server-control/telemetry` now requires login + VIEW_REPORTS (it was public and exposed sales/carts), `/master-control` is no longer a public route, per-terminal sales use `shift.terminalId`, fake "SERVER-POS-01" placeholder removed, terminals with an open shift but no heartbeat are listed. Server installer adds a "มอนิเตอร์ร้าน Purim POS" desktop shortcut.
- 2026-11-07: Receipt printing fixed.
  - The desktop app (1.2.0, `desktop/escpos-raster.js`) prints 80mm/58mm receipts as an ESC/POS raster image. Chromium renders the receipt with print media and the bitmap is sent RAW to the spooler, followed by a feed and a partial cut (GS V 66 0). This fixes Thai printing as "????" on thermal drivers that swap in device fonts, and the missing paper cut. If the raster path fails, it falls back to driver printing. Config keys: `receiptPrintMode` (`raster` or `driver`), `paperDots` (576, or 384 for 58mm, guessed from the printer name), `autoCut`.
  - The print-preview window after payment came from a `window.print()` script embedded in the HTML sent to the desktop app. The frontend no longer sends it, and main.js strips `<script>`.
  - Receipts printed from the hidden off-screen container used to print blank because the hiding inline styles were copied. Fixed in `printableMarkup`.
  - Verified by capturing the real receipt HTML from a cash sale and decoding the ESC/POS output back to an image under xvfb. The raw spooler step has not been run on a real Windows printer.
- 2026-11-07: The POS list layout has the program logo at top-left (links to the dashboard) and its bottom buttons on one row. The desktop window menu bar is hidden; its shortcuts still work and Alt shows it.
- 2026-11-07: Server installer changes.
  - The server installer now carries and silently installs the Purim POS desktop app. It reinstalls the app only when the setup file's SHA-256 changes.
  - The desktop keeps only the app icon: the old server/shop/monitor/update icons are removed. Start/stop/repair live in Start > Purim POS Server.
  - The installer grants Users Modify on the install folder so the server can update itself.
  - "Update from GitHub" moved to the monitor page: an ADMIN-only `UpdatePanel` calls `/api/server-control/update/{status,check,token,run}` (`ServerUpdateService`).
  - The backend starts `update-from-github.ps1 -Mode run` through `cmd /c start`, so the updater survives the server stop. Progress goes to `logs/update-status.json`. `install-server.ps1 -NoElevate` skips the admin-only steps.
  - The PowerShell flows have not been run on Windows.
- 2026-11-07: VAT on sales is a store-wide setting: `store_settings.vat_enabled`, migration `20261111000000_store_vat_enabled`, default off. The setting is on Settings > ข้อมูลร้าน.
  - Checkout uses the store setting and ignores the terminal's flag.
  - The per-terminal "ถอด VAT 7%" toggle is gone. The cart follows the setting through the `purim:store-settings` event.
  - When VAT is off, the POS, payment card and receipts show no VAT section at all.
  - Purchases have no VAT logic and are unaffected.
  - New e2e test (24/24).
- 2026-11-07: Receipt printing speed (desktop app 1.2.2).
  - The winspool helper used to be a new PowerShell process compiling C# for every receipt, which took about 2-4 s. It is now a long-running helper (`RawPrintHost`) started 3 s after app launch, which takes one stdin line per job. If the helper is unavailable, printing falls back to the old one-shot path.
  - The offscreen render window is reused, and the fixed sleeps were replaced by waiting two animation frames.
  - The frontend renders the receipt with `flushSync` instead of a 120 ms delay.
  - Measured under xvfb, render + encode: first receipt about 0.8 s, then about 70 ms. Output is identical across runs.
  - Per-print timings are written to `%APPDATA%/purim-pos-desktop/print-log.txt`.
- 2026-11-07: Version visibility.
  - Builds are stamped with the source version: `backend/scripts/version-info.js` writes `dist/build-info.json` after `nest build`, and `next.config.ts` sets `NEXT_PUBLIC_BUILD_INFO`. The source version is the git HEAD plus a modified flag, or `VERSION.json` in installed copies.
  - Public `GET /api/version` returns the running build, the source on disk and whether they match.
  - The UI shows "เวอร์ชัน YYYY.MM.DD · sha" in the sidebar footer and on the login page, with a details dialog, and a "เวอร์ชันระบบ" card in Settings. It warns when the code on disk is newer than the running build (git pull without rebuild/restart), when the web page differs from the backend, and when the desktop app is too old (no `getAppVersion`, app 1.2.3).
  - Installer process: commit the code first, then build the installers, so the commit recorded in `VERSION.json` matches the code.
- 2026-11-07: Purchase VAT per line. Migration `20261112000000_purchase_vat`.
  - Each PO line stores `vatType` (NONE, INCLUDED or EXCLUDED), `vatRate`, line discount, discount amount, net, VAT and total. Each PO stores its bill discount, discount amount, subtotal (before VAT), VAT and total (owed).
  - The server prices bills with `backend/src/purchase-orders/po-calc.ts`: line discount, then the bill discount spread by line value, then VAT per line. `frontend/src/lib/po-calc.ts` is a copy of it.
  - This fixes an old bug: the server used to ignore the discounts and VAT entered on screen, so the payable total and stock cost were wrong.
  - Stock cost per unit is the gross (VAT included), or the net when the shop is VAT-registered. `stock_batches.unit_cost` is now DECIMAL(14,4).
  - payableNow, the finance overview and the forecast use each line's gross per unit.
  - UI: per-line VAT select and rate; "ตั้ง VAT ทุกรายการ" applies one setting to all lines; the summary shows the amount before VAT and the purchase VAT. The detail dialog and the PDF show VAT per line.
  - Tests: unit 25/25 (new po-calc spec) and e2e 25/25 (new purchase VAT test).
- 2026-11-07: Server control panel and project cleanup.
  - Added "Purim POS Server.exe" (C# WinForms, .NET Framework 4.x). Source: `Installer/Server/control/ServerControl.cs`; build with `Installer/build-installers.sh control` (needs mono-mcs).
    - Shows status (launcher, backend+DB, frontend), start/stop/restart, the LAN addresses for client machines, the log tail, and buttons for the app, the monitor, logs and repair.
    - Minimizes to the tray; single instance.
    - `--autostart` runs at Windows logon (Startup shortcut) and starts the server hidden.
    - install-server.ps1, the NSIS installer and the updater put the exe at the install root. The Start menu entry "Purim POS Server" replaces the old start/stop shortcuts; the desktop still shows only the app icon.
  - Cleanup:
    - Moved the root dev launchers to `tools/dev/` (start-dev / stop-dev).
    - Removed the duplicate CSV, unused Next boilerplate SVGs, one-off scripts (`apply-reliability-migration.cjs`, `backup-db.ps1`) and the boilerplate READMEs.
    - Replaced the 1x1 placeholder PWA icons with real 192/512 renders of icon.svg.
    - Added a Thai root `README.md` (layout + daily use).
- 2026-11-07: Shop fixes and client-app updates (desktop 1.3.0).
  - Client startup:
    - Shows a splash, then tries the last server (4 s timeout, 3 attempts), localhost, this machine's IPs, then an automatic LAN scan. The search screen appears only if all of these fail.
    - The probe is `/login` and accepts any status below 500.
    - `did-fail-load` ignores sub-frames and ERR_ABORTED, which used to throw the app back to the search screen.
  - Closing a shift: the shift summary could not be dismissed. CloseShiftModal's `[open]` effect hid the summary in the same tick it was opened, leaving the dialog stuck while closing. Fixed; the summary is also rendered only while it is shown.
  - The list-mode POS bottom bar now has เปิดกะ / ปิดกะ buttons (they existed only in touch mode).
  - Client-app updates:
    - The server serves `Installer/Client/Purim-POS-Client-Setup.exe` with `client-version.json` (version, sha256, size; written by build-installers.sh) at public `GET /api/client-app/latest` and `/api/client-app/download`.
    - `desktop/app-updater.js` checks, downloads, verifies the SHA-256 and runs the installer with `/S` through `start /wait` (UAC), then relaunches.
    - The app offers the update about 5 s after the shop screen loads. The version dialog shows "อัปเดตแอปเครื่องนี้"; older apps get a download link instead.
    - The server installer and the updater also carry `client-version.json`.
- 2026-11-09: Full QA pass and fixes (desktop 1.4.0). Seven test agents exercised every area via the API and the UI (orders, stock/PO, payables/debts, security/claims, finance/reports, printed documents, all pages); ~90 verified defects were then fixed. Migration `20261120000000_qa_fixes` adds `users.token_version`, `store_settings.low_stock_threshold` (default 5) and `store_settings.cash_movement_approval_limit` (default 1000, 0 = always).
  - Owner decisions: product create/edit needs MANAGE_INVENTORY and cost is shown only with VIEW_COST; back-dated orders stay allowed (offline sync); drawer cash in/out above the limit needs a manager PIN; cart and held bills persist on the device; A4 documents use a separate A4 printer (Windows dialog if unset); reprints say "สำเนา (COPY)" / "พิมพ์ซ้ำ"; thermal receipts with VAT are "ใบเสร็จรับเงิน/ใบกำกับภาษีอย่างย่อ"; document dates are dd/MM/yyyy Buddhist year in Asia/Bangkok; one low-stock threshold everywhere and stock value at cost; cash supplier payments cannot overdraw the safe; suppliers with unpaid bills cannot be deactivated; returns restore redeemed points pro rata; cashiers still see all bills/shifts; a supplier settlement discount only lowers the amount paid (no income entry); overselling stays allowed (replaced 2026-12-27: more than the stock needs a manager PIN, docs/pos-stock-short.md).
  - Sales: credit bills refund cash only up to what was paid (rest by debt reduction); claim/points discounts verified server-side; bad input gives 400; shift open/close amounts validated; full returns leave no 0.01 residue; cross-shift voids book to the voider's own shift; voiding a credit sale keeps payment history; shift summary uses real discounts, excludes voids, nets returns, shows the SHF code and open state.
  - Stock/PO: Thai-layout barcode conversion only for Thai input (hyphenated SKUs scan); pack-unit PO lines become base units; server errors are no longer shown as success; bulk upsert is partial-update and transactional; duplicate/invalid data gives 4xx; /inventory/adjust validates type and amount; CSV parser matches headers exactly.
  - Money: customer credit fields need MANAGE_DEBTS; supplier credit notes are computed from items; restore/cancel of supplier returns no longer inflates stock; used credit notes cannot be cancelled; bank account default is transactional; debt payments reject unknown banks.
  - Security/claims: PIN brute-force lockout fixed and no name leak; settings PATCH whitelisted; /server-control ping needs auth; uploads image-only (5 MB); TZ defaults to Asia/Bangkok; JWT carries tokenVersion (password/PIN/role change revokes old tokens); claim refunds capped by the bill and posted to the drawer server-side; claim status state machine; document search no longer returns password/PIN hashes.
  - Reports: one returns-netting rule shared by P&L, sales summary, dashboard and all report tabs; Bangkok day boundaries; dashboard maps CREDIT_DEBT to credit and aggregates on the server (no 1000-order cap); concurrent first load of finance no longer creates duplicate accounts; real .xlsx export and safe CSV.
  - Documents: A4 receipts paginate (header repeats, totals on the last page); one shared reprint mapper; payment labels incl. CREDIT_DEBT; PO PDF shows line discount/VAT; thaiBahtText fixed for เอ็ด in millions; PDF download fixed for Tailwind oklch colours; single print() call.
  - UI: scanner +/- no longer edit quantities while scanning; F3 opens one dialog; discount > 100% rejected; settings has the two new fields; users page uses a real dialog and confirms deactivation.
  - Tests: backend unit 76/76, e2e 25/25 on a fresh DB, frontend tsc and `next build` pass; Playwright smoke over all pages as admin and cashier (no crashes or 5xx). Not tested: real Windows printers/cash drawer and the Electron A4 print dialog.
- 2026-11-09: Desktop 1.4.1, white/frozen client window at the shop (server green, browser fine, Ctrl+Shift+S dead).
  - Likely cause: GPU/driver problem on the mini PC (Chrome copes, Electron froze). Could not be reproduced on Linux; the app now handles it and logs it.
  - A page that stops answering for ~15 s (pinged every 5 s, plus Electron's `unresponsive`) or a GPU process crash restarts the app with hardware acceleration off (`disableGpu` in the config, also `--disable-gpu`). If it freezes again with GPU off, the page is restarted once, then the server screen is shown with the reason.
  - The start-up screen shows each step (server tried, attempt n/3, LAN scan progress). A server counts as found only if `/api/version` answers like Purim POS (another program on port 3000, or a frontend whose backend is down, is skipped). A server page that does not finish loading in 25 s falls back to the server screen with the reason.
  - The server screen shows why it appeared, the log file path, and a "จอขาว/ค้าง? เปิดใหม่แบบไม่ใช้การ์ดจอ" toggle. Log: `%APPDATA%\purim-pos-desktop\purim-pos.log` (userData follows the package name; rotated at 1 MB).
  - Verified under Xvfb with a real server, a never-loading page and a page that freezes. Not run on Windows.
- 2026-11-10: "ออกจากระบบ" button on the sales screens (touch POS toolbar, list-mode bar, pos-neo header); the back office already had one in the sidebar.
  - `PosLogoutButton` asks first and says when the shift is still open (logging out is not closing the shift), and how many cart items / held bills stay on the device.
  - `lib/logout.ts` `performLogout()` (also used by the sidebar) forgets this device's copy of the shift (`pos_current_shift`, `pos_cash_transactions`) before logging out, so the next employee sees their own shift from the server. The cart and held bills stay on the device.
  - Verified with Playwright: cashier logs out from touch / list / neo views and the sidebar, lands on /login, /pos redirects to login, and the admin who logs in next does not see the cashier's shift.
- 2026-11-11: Desktop 1.4.2, client showed no window at all after installing 1.4.1.
  - Cause (reproduced by installing the real setup under wine): on a GPU crash 1.4.1 called `app.relaunch(); app.exit(0)`; the relaunched process never started, so the app closed before its window was drawn. Chromium already recovers from GPU crashes by itself.
  - Hardware acceleration is now OFF by default (POS screens do not need it; the usual cause of white/frozen windows on shop mini PCs). `disableGpu: false` (button on the start-up / server screens) turns it on; a GPU crash only records "off from next start".
  - The app never restarts itself any more. A frozen page (ping every 5 s, ~15 s) shows a message box from the main process: restart without GPU / choose server / wait.
  - The window is created and shown first (before the menu and printers). Start-up errors (`uncaughtException`) show a message box with the error and the log path. `[Boot]` is logged before Electron is ready.
  - Start-up screen: version and GPU state, a live list of steps with elapsed time ("นานผิดปกติ" after 30 s), and buttons เลือกเครื่องแม่เอง / เปิดใหม่แบบไม่ใช้-ใช้การ์ดจอ / ปิดโปรแกรม, plus the log path. Choosing the server stops the background search.
  - Server screen font stack includes Leelawadee UI / Tahoma (text was invisible where Segoe UI/Arial were missing).
  - Verified by installing the built setup under wine (Xvfb screenshots): window at +0.3 s, login page at +5 s with a server; with the GPU forced on it crashes but the start-up screen still shows; without a server the server screen shows the reason. Not run on real Windows.
- 2026-11-11: Store monitor showed 127.0.0.1 for every terminal. Browsers call `/api` on the frontend (port 3000), which rewrites to the backend on 127.0.0.1:3001; Next's rewrite forwards only `x-forwarded-host`, so the backend saw loopback for everyone (always the case, not a regression). New `frontend/src/proxy.ts` (Next 16 proxy, matcher `/api/:path*`) passes the caller's address on as `x-forwarded-for`; the backend already honours it only for loopback connections. A terminal on the server machine itself is labelled "เครื่องแม่ (เครื่องนี้)" on /monitor. The value is display-only and a client can still spoof it with its own X-Forwarded-For header (ping needs login). Verified: ping via the LAN address -> real IP, via localhost -> labelled as the server.
- 2026-11-11: "ล้างข้อมูลทั้งหมด" now really empties the shop. The old hand-written delete list missed money_accounts / money_transactions (cash balance stayed), expenses, recurring expenses, reconciliations, order returns, approval requests, bundles, supplier-return items/deductions and replacement warranties.
  - `POST /settings/reset-database` takes a backup first (no backup -> nothing deleted), then TRUNCATEs every table read from `pg_tables` except users, store_settings and _prisma_migrations, keeps only `admin`, and re-adds the 10 default expense categories. Verified on a database filled by the e2e flow: cash 54,113.90 -> 0, only admin / store settings / expense categories left.
  - The device that presses it clears every cached data key and the offline IndexedDB (`lib/local-data-reset.ts`), keeping only device preferences (login, printer/cash-drawer, screen mode, terminal name). Other terminals refresh from the server on reload.
- 2026-11-11: Product import/export file redesigned: one row per unit (`lib/product-import.ts`).
  - Rows with the same SKU are one product; the first row is the smallest unit, later rows are larger units with "1 หน่วยนี้ = กี่หน่วยก่อนหน้า" (= qtyPerPrev), each with its own barcode and price levels 1-5. Extra base barcodes comma-separated. Stock can be counted per unit and is summed into the smallest unit. A pack row without price 1 gets base price x units. Template has a "วิธีกรอก" sheet; export uses the same format (export -> edit -> import round-trips with no changes). Old one-row-per-product files still import.
  - `bulk-upsert` accepts `packagingUnits` (replace the product's pack units when present) and `barcodes` (extra base barcodes); pack barcodes must not belong to another product or another product's pack unit (409 naming the row).
  - Verified: parser unit checks (13), Playwright download template -> import -> DB (stock 88 / 144, pack units, barcodes), export -> re-import = 0 changes, pack size edit applied, barcode conflict rejected.
- 2026-11-11: Installers moved out of git into GitHub Releases.
  - Untracked (`git rm --cached`, history kept) `Installer/Server/Purim-POS-Server-Setup.exe`, `Installer/Client/Purim-POS-Client-Setup.exe`, `Installer/Client/client-version.json`, `Installer/Server/control/Purim POS Server.exe`; added to `.gitignore` with `Installer/dist/` and `/downloads/`.
  - `.github/workflows/release.yml`: on tag `v*.*.*` (or manual run with a version) on windows-latest: parse every Installer `*.ps1` with Windows PowerShell 5.1, build backend + frontend (smoke), `Installer/build-installers.ps1 -What all` (electron-builder with `extraMetadata.version` = tag, control panel with .NET Framework csc, NSIS), `Installer/verify-release.ps1` (SHA256SUMS, client-version.json, 7-Zip extract of the server installer + payload zip: VERSION.json version/tag/commit, required files, no node_modules/.env; silent `/S` client install and version of the installed exe), artifact upload, then `gh release create|upload`.
  - Server installer payload: `VERSION.json` now has `version` + `tag`; the client installer and `client-version.json` go to `<install dir>\downloads\` (old `Installer\Client` removed on install).
  - "อัปเดตระบบ (GitHub)" (`update-from-github.ps1`): compares VERSION.json with the latest release (tag, else tag commit, else newer version) instead of the latest commit on `main`; downloads `SHA256SUMS.txt`, `Purim-POS-Server-Payload.zip`, the client installer and `client-version.json` through the API asset URL (`Accept: application/octet-stream`, token; the 302 to storage is followed without the token), checks every SHA-256 before stopping the server, replaces program files, puts the client app in `downloads\`, runs install-server.ps1. A 404 on releases/latest with a readable repo reports "no release yet" (the token is kept). Installs older than v1.5 have no tag, so they are offered the release once.
  - Backend: `/api/client-app/latest|download` serve from `PURIM_CLIENT_APP_DIR`, `<install>/downloads`, `<install>/Installer/dist`, then the legacy `<install>/Installer/Client`; 404 with a Thai explanation. `update/status` reports `clientApp` (version handed to cashier machines). Version label for release installs is `vX.Y.Z · date · commit`.
  - Verified here: backend tsc + jest (new `client-app.spec.ts`), frontend tsc + next build; workflow YAML validated with action-validator; Linux build (`build-installers.sh all 1.5.0` under wine) produced all files, the server installer extracted with 7-Zip has the expected layout and VERSION.json. Not verified: the workflow itself on GitHub, PowerShell scripts on real Windows (no pwsh here; CI parses them), downloading assets from a private repo release.
- 2026-11-11: Decimal quantities (owner's request: sell 1.5 เมตร of rope, 2.25 กก. of nails, 0.5 คิว of sand). Migration `20261121000000_decimal_quantities`.
  - Every stock / sales / purchase / return / claim / supplier-return / bundle / wholesale-step quantity column and `store_settings.low_stock_threshold` is now DECIMAL(12,2) (`USING col::numeric`, existing rows keep their values). New `store_settings.allow_decimal_qty` (default off). Pack sizes (`qty_per_prev`, claim `conversion_factor`) stay integers.
  - Settings > ข้อมูลร้าน: "อนุญาตจำนวนทศนิยม (สูงสุด 2 ตำแหน่ง) เช่น ขายเป็นเมตร / กิโล" (PATCH /settings `allowDecimalQty`).
  - Off: the server refuses non-integer quantities with 400 "ร้านไม่ได้เปิดใช้จำนวนทศนิยม" on checkout, PO create/edit/receive, stock adjust/batch, returns, claims, claim stock, supplier returns, bundles and product import; screens are whole-number only, as before. On: up to 2 decimals everywhere (3+ decimals are refused).
  - Backend: `backend/src/common/qty.ts` (parseQty, hundredths math). FIFO deduction, adjust ADD/SUB/SET, PO receive, returns (the last part of a line returns exactly what is left), claims and supplier returns work in whole hundredths, so no 0.0000001 residues. Base qty = qty x pack factor rounded to 2 decimals. A global `QtyResponseInterceptor` sends quantity fields as JSON numbers (Prisma would send Decimal strings); money Decimals are unchanged. Fixed along the way: a PO now completes when received >= ordered (Decimal `===` never matched), stock sums no longer string-concatenate Decimals.
  - Frontend: one helper `frontend/src/lib/qty.ts` (parseQty, formatQty, qtyStep, isValidQty, useAllowDecimalQty, add/sub/mulQty). POS numpad has a "." key in quantity mode when the setting is on; cart lines are rounded to the satang like the server (round2(qty x price - discount)); cart roll-up into pack units works in hundredths. PO lines/receive, inventory adjust, returns, claims, supplier returns, bundle/wholesale inputs and product import stock accept 2 decimals when on. Receipts (80mm, A4), PO / supplier-return / claim documents show 1.25, not 1.250 or 1.25000001.
  - Verified: backend unit tests (new `common/qty.spec.ts`, `inventory/inventory-decimal.spec.ts`, checkout-guard cases), e2e 25/25 on a fresh DB, migration on a fresh DB and on a DB filled by the e2e suite (all quantity sums identical before/after). Live (backend+frontend, Playwright): setting on via the Settings page, product "เมตร", PO 10.5 received, POS sold 1.25 then 2.5 with the numpad ".", partial return 0.5 from the orders page -> stock 7.25, receipt shows "1.25 เมตร x ฿39"; setting off -> numpad has no "." and paying a 1.5 m line is refused with "ร้านไม่ได้เปิดใช้จำนวนทศนิยม"; every other write path refuses 0.5 / 2.5 when off and accepts it when on.
- 2026-11-12: One source for business calculations (`shared/`), server-side report figures.
  - New `shared/` folder at the repo root, plain TypeScript with no dependencies: `pricing.ts` (POS line / bill / points / claim discounts, stored line amounts, bill totals, VAT inside the total, loyalty points), `po-calc.ts` (was two identical copies in backend and frontend), `qty.ts` (hundredths arithmetic), `bangkok-date.ts` (Bangkok calendar + report period bounds), `money.ts` (`round2`, `roundSatang`). `backend/src/common/qty.ts` and `common/bangkok-date.ts` keep only the server parts (400 errors, Date objects, Prisma Decimal response conversion) on top of it; `frontend/src/lib/qty.ts` keeps input parsing / display / the settings hook. `frontend/src/lib/po-calc.ts`, `lib/bangkok-date.ts` and `backend/src/purchase-orders/po-calc.ts` are gone; local `round2` copies import `shared/src/money.ts`.
  - Builds: the backend compiles `../shared` (`rootDir` = repo root), so the entry is now **`dist/backend/src/main.js`** (nest-cli `entryFile`, `start:prod`, the Windows launcher `purim-server.js` (falls back to the old `dist/src/main.js`), `frontend/e2e/env.ts`, version build-info lookup). The frontend imports `@shared/*` (tsconfig paths, vitest alias, `turbopack.root` / `outputFileTracingRoot` = repo root). `shared/tsconfig.json` type-checks it with no Node/DOM types (CI step).
  - Installer: `shared` is in the server payload (build-installers.sh/.ps1), required by verify-release.ps1, removed/replaced by the NSIS installer and the "อัปเดตระบบ (GitHub)" updater. Updating from an older version: the old updater does not copy `shared`, so install-server.ps1 stops at the start (before touching the running server) with "กด อัปเดตระบบ อีกครั้ง"; the second click uses the new updater, which copies it.
  - POS cart vs checkout: `cart-store` getters and `orders.service` checkout both use `shared/src/pricing.ts`. Visible change: the cart VAT is rounded to the satang (= `orders.vat_amount`), subtotal/total use the checkout's rounding, so the preview total is exactly what the server charges. Lines flagged `hasVat: false` on the device still carry no VAT in the preview (products have no such flag in the database). One assertion of `cart-pricing.test.ts` changed accordingly (VAT rounded). New `shared/test/pricing.spec.ts` (item + bill discount + VAT + decimal quantity; preview == server) runs in backend jest and frontend vitest.
  - Reports: new `GET /api/reports/tabs?range=today|yesterday|7days|30days|thisMonth|lastMonth|thisYear|all|custom&start=&end=&tab=sales|bestsellers|inventory|payments|customers|purchases` (VIEW_REPORTS). The aggregation functions moved unchanged from `frontend/src/lib/reports-service.ts` to `backend/src/reports/report-tabs.ts`; the service loads only the period's bills, the bills with returns made in the period, shifts closed (or still open and opened) in the period (`getShiftHistory(..., closedIn)`), debt receipts and PO receipts of the period, and feeds them in the API's JSON shape. ReportsView asks for the tab on screen instead of downloading `/orders?limit=10000`, `/purchase-orders`, `/claims`, `/debts`, `/customers`, `/shifts/history` and `/reports/analytics`; `reports-service.ts` now holds only the response types and `fetchReportTabs`. CSV/XLSX export uses the same server rows. `/reports/analytics` is unchanged (no longer used by the page).
  - Differences from the old page only beyond its download caps: it used at most 200 shifts and 50,000 bills; the server has no such cap.
  - Verified: backend tsc + jest 94/94 (incl. shared), e2e 28/28 on a fresh DB with the new parity test (frozen copy of the old client functions in `backend/test/legacy/reports-client-legacy.ts` on the data the old page downloaded == `/reports/tabs` for all 8 presets + 2 custom ranges, every tab), frontend tsc + vitest 131/131 + `next build`, Playwright 10/10 (new `04-reports.spec.ts`: figures shown = server, CSV export, no bulk downloads), `node dist/backend/src/main.js` and `nest start` start, `next dev` serves pages importing `@shared`. Not run: the Windows installer/updater scripts.
- 2026-11-12: Server is the one source of truth in the frontend (no local copies of shop data).
  - Removed localStorage copies and fallbacks of customers, loyalty config, debts, payment vouchers, suppliers, purchase orders, supplier return notes, claims, replacement warranties, claim inventory, stock movements, bank accounts, shift history, completed-orders history, product edits (`custom_products`, per-product `img_`/`pkg_`/`ws_`) and category edits. Services keep only the last server response in memory; `fetch*` throws when the server cannot be reached; pages show `components/common/LoadErrorState.tsx` (Thai, "ลองใหม่") instead of stale data, and saves show the server's message (no local-only record, no fake success).
  - Fixed writes that reported success while the server refused or was never called: payable rollback / bill cancel / invoice number, voucher cancel after a server error, local stock deduct/restore and "offline" stock adjust, product bulk delete, "clear all products", category/bank-account background sync with swallowed errors, duplicate replacement-warranty creation after an exchange claim.
  - Kept on the device: auth token, printer/cash-drawer config, screen modes, terminal id/name, sidebar scroll, shift-skipped date; cart + held bills; the order outbox (IndexedDB) and `purim-*-attempt:` idempotency keys; READ-ONLY caches overwritten only by server responses: products (IndexedDB, read back only on /pos screens), `purim-cache:categories`, `pos_store_settings_v2`, and `purim-cache:current-shift` (so a POS reloaded offline still knows its shift and keeps selling through the outbox). Goods receipts are no longer queued offline (failure is shown; the receipt id is kept so a retry cannot receive twice). Cash-drawer movements still need the server (not queued offline).
  - Upgraded devices drop the old keys once (`LEGACY_KEYS` / `LEGACY_KEY_PREFIXES` in `lib/local-data-reset.ts`, run by `ClientDbSync`); unsent bills in the old `pos_completed_orders` are moved into the outbox first.
  - Verified: tsc, vitest 127/127, next build, Playwright e2e 9/9 (fresh DB), and a live run (backend+frontend): 17 main pages load from the server; create/edit on categories, suppliers, customers, bank accounts, stock adjust, store settings persist after reload (checked in the DB), PO/payable/debt/order created on the server appear after reload; with the backend stopped all 17 pages show the error state with no stale data and saves show an error; POS reloaded offline still sells cash into the outbox, which syncs when the backend returns.
- 2026-11-12: Big pages split and eslint cleaned (0 errors; lint now blocks CI, warnings allowed).
  - products page 2,295 -> 44 lines (components/products/*: hooks + table + form sections + import dialog); pos 1,634 -> 99 and pos-neo 1,712 -> 97 lines sharing one controller (lib/pos/*: keyboard, scanner, session, dialogs, terminal sync; components/pos/PosDialogs + classic/ + neo/); purchase-orders 2,631 -> 665 and orders 1,591 -> 727 (each with _components/).
  - Typed API layer: lib/types.ts API request/response types, generic apiFetch<T>, every lib service/store typed. Remaining `any`: the default result type of untyped apiFetch calls (one documented eslint-disable).
  - Fixed on the way: F12 in classic list view opened and closed payment in one press; PO image preview did nothing from the GRN/detail dialogs; supplier-return unit name read the wrong field; checkout response customer points typed.
  - Still > 800 lines (no lint errors): inventory, customers, claim-inventory, settings, payables.
  - Verified: tsc, eslint 0 errors, vitest 131, backend jest 94, next build, Playwright 10/10.
- 2026-11-13: Printing audit (slips + A4), Thai "?????" on reprinted slips.
  - "?????" can only come from a slip reaching the Windows thermal driver as TEXT (the driver swaps TrueType text for its built-in fonts, which have no Thai). In the code both the POS sale and every history reprint send the same 80 mm job (verified with the real desktop app under Xvfb: orders page, POS history and document search all take the raster path, byte-identical ESC/POS). Text reached the driver only when (a) RAW raster printing failed (print helper / spooler error, render error) and `print-silent` fell back to `printViaDriver(html)`, (b) `receiptPrintMode = "driver"`, (c) the page ran in a normal browser (iframe + print dialog), or (d) a desktop app older than 1.2.0 (no raster). `print-log.txt` in the app data folder shows (a).
  - Desktop (`desktop/print-route.js`, unit test `desktop/print-route.test.js`, run in CI): a slip is never sent to the driver as text. Raster first; on failure the same rendered slip goes to the driver as a picture (one page as long as the slip); if it cannot be drawn the job fails with a reason (toast in the web app). Every job is logged to `purim-pos.log`: `[Print] "<title>" format= paper= path=raster|driver-image|a4-driver|a4-dialog printer= OK|FAIL`. Jobs carry `<meta name="purim-print-format">`; the A4 guess for jobs without a format looks only at the document's own `@page` rule. `PURIM_DRIVER_OUT=<pdf>` saves driver jobs as PDF (tests).
  - Web app: one slip print function (`printThermalReceiptDirect`, off-screen) for the sale and all reprints; slips are 288 px wide (576 dots = 72 mm) on screen and on paper; the print copy gets the next/font classes (the paper used another font than the preview); browser printing and pre-1.2 desktop apps get the slip as a picture.
  - Content: thermal receipt rebuilt (VAT breakdown, line discount on its own line, payments once, no boxes/icon/"Walk-in"/English duplicates, tax id only for VAT shops); debt-payment, shift-summary and claim slips in the same style (no emoji, no made-up shop address); A4 receipt with satang and an ต้นฉบับ/สำเนา switch; PO/voucher/claim/supplier-return fit one A4 page; document search loads full claim / supplier-return data (the note printed empty).
  - Harness: `frontend/scripts/print-audit/` (Playwright against running servers; captures the exact desktop print HTML of every document and renders it like the printer: 288 px raster + 1-bit, 80 mm driver PDF, A4 PDF). New e2e `05-print.spec.ts`.
  - Not stored on the server, so not on reprints: cash received / change, points balance at the time of sale, points vs bill discount split.
- 2026-11-13: Receipt options (owner: "don't print the address and so much shop detail on the slip; let us choose; no tax text at all when the shop has no VAT"). Migration `20261122000000_receipt_options` (`store_settings.receipt_options` JSONB, NULL = defaults).
  - `shared/src/receipt-options.ts`: keys, defaults, `normalizeReceiptOptions`, `effectiveReceiptOptions` (seller tax id shown exactly when `vatEnabled`), `receiptOptionsInputError` (server validation). Slip keys: logo, branch, address, phone, email, taxId, header text, footer text, cashier, customer, note, received/change, points. A4 keys: the same store keys + cashier, customer address/tax id/phone, payment details, points, amount in words, signatures. Defaults: slip = name, branch, phone, header/footer, cashier, customer, note, received/change, points (no address/email/logo); A4 = everything. Store name always.
  - PATCH /settings `receiptOptions` (MANAGE_SETTINGS; booleans of known keys only, anything else 400; null = defaults); public GET returns it. Frontend: `lib/receipt-options.ts` `getReceiptOptions(settings)`.
  - One header per layout: `SlipShopHeader` / `SlipFooter` (sale slip, debt payment, shift summary, claim slip) and `components/common/A4StoreHeader` (A4 receipt, claim, PO, payment voucher, supplier return; the fake "P" logo is gone, the real logo shows when set).
  - VAT off: slip and A4 say only "ใบเสร็จรับเงิน" / "RECEIPT"; no seller or buyer tax id, no "มูลค่าก่อนภาษี" / VAT lines, also on reprints of old VAT bills; amounts unchanged. PO keeps its VAT column/lines only when the PO itself has VAT. VAT on: tax id forced on (checkbox shown checked + disabled).
  - Settings: card "รูปแบบใบเสร็จ" (tabs สลิป (80mm) / A4) first in the left column, beside the live preview (same `ThermalReceiptView` / new `ReceiptA4Document` that print; A4 at 50%). Saves only the options. (The preview column's `lg:sticky` does not stick because `main` in the layout has overflow-x-hidden.)
  - Verified: backend jest (new `settings/update-settings.dto.spec.ts`) + e2e 28/28, vitest (new `components/pos/__tests__/receipt-options-render.test.tsx`: defaults/merging, VAT-off markup of slip and A4 has no ภาษี/VAT/TAX, address absent by default), next build, Playwright 11/11, desktop npm test, print-audit `print.audit.ts` with VAT on and off (only the PO, which has its own VAT, mentions VAT when off) and new `receipt-options.audit.ts` (VAT on/off x default/custom/all-on, slip + A4 printed from the orders page, settings preview).
- 2026-11-13: Mobile summary page `/m` for the owner (phone browser over Tailscale `tailscale serve`; read-only: stock, bills, sales, prices).
  - Route `/m` (`frontend/src/app/m/*`, `components/mobile/*`) outside the back-office layout; access: ADMIN / MANAGER or VIEW_REPORTS (`ROUTE_PERMISSIONS['/m']` + new `ROUTE_ROLES`). Bottom tab bar: ยอดขาย / สต็อก/ราคา / บิล / เพิ่มเติม. Only the active tab loads; the last response per URL is kept in memory (5 min, refresh button reloads now); skeletons; `LoadErrorState` with retry. Only GET requests (checked by e2e). `ClientDbSync` on `/m` refreshes only the user profile (no terminal heartbeat, no product catalogue download).
  - ยอดขาย: chips วันนี้ / เมื่อวาน / 7 วัน / เดือนนี้ -> `GET /reports/dashboard` (the back-office dashboard's endpoint; yesterday = `startDate=endDate`) with new optional `top=N` (default 5, max 50) and `compare=1` (`previous`: same-length period before: today so far vs yesterday up to the same time, this month vs the same days of last month; `sales-math.ts previousPeriod`). One-day periods also return `hourly` (24 Bangkok hours; sums equal the day's net sales / bill count). Shows net sales +/- %, bills, average bill, returns, voids, cash / transfer-QR / credit (card / other when non-zero), per hour or per day CSS bars, top 10.
  - สต็อก/ราคา: new `GET /products/lookup?q=&filter=all|low|out&page=&limit=` (VIEW_REPORTS; ADMIN/MANAGER always): active products matching every word in name / SKU / barcode / pack barcode, ranked (exact code, name prefix, Thai collation), stock in the base unit, packs with size in base units and price levels 1-5, wholesale steps, counts per filter, store `lowStockThreshold` (bundles excluded from low/out, like the dashboard). Cost only with VIEW_COST/ADMIN (`costFilterFor`). Cards show "88 ขวด = 7 ลัง 4 ขวด" (`lib/mobile.ts packBreakdown`, `formatQty`).
  - บิล: `GET /orders` (search, Bangkok day filter, 20 per page, "โหลดเพิ่ม"), detail `GET /orders/:id` full screen (items, discounts, VAT, payments, returns, void reason, status); phone back button closes it. No void/return/edit.
  - เพิ่มเติม: open shifts (cashier, sales, expected cash) and shifts closed today (difference) from `/shifts/history?limit=20`, receivables (dashboard), "เปิดหน้าจัดการเต็ม" (/dashboard), refresh, logout, last update, version.
  - Login / change-password / already-logged-in redirect: phones (width < 768 or coarse pointer without hover) of users who may open `/m` land on `/m`, everything else on `/pos` (`lib/mobile.ts homePathFor`). Sidebar item "มุมมองมือถือ" and a dashboard button. `manifest.ts` shortcut to `/m` (start_url stays `/pos`).
  - Security fix on the way: bill responses (`/orders/:id`, checkout, void, payment edit) included the seller's full `users` row with password and PIN hashes; now only id / username / fullName / role.
  - Verified: backend tsc + jest 115 + e2e 31/31 (new: lookup permissions + cost stripping + filters = dashboard counts, dashboard top/compare/hourly, no hashes in bills), frontend tsc + vitest 149 (new `lib/__tests__/mobile.test.ts`) + eslint 0 errors + next build, Playwright 13/13 on a fresh DB (new `06-mobile.spec.ts`, 390x844 @2x: phone login -> /m, today's net sales = dashboard = reports, stock search DRK-001 with pack breakdown and prices, Thai name search, bill list + detail, no writes from /m, no horizontal scroll at 360 px on every tab, desktop still -> /pos; screenshots with `E2E_MOBILE_SHOTS=<dir>`).
- 2026-11-14: Reports computed in the database (perf task 1; details and measurements in `docs/perf-notes.md`).
  - `backend/src/reports/report-sql.ts`: Sales (per Bangkok day `AT TIME ZONE 'Asia/Bangkok'`, VAT card, claim accounting), best sellers, inventory, payments + shift stats, customers + debt aging as GROUP BY queries; no bill is loaded into Node. `/reports/tabs` for thisYear / all no longer runs out of memory (was a heap OOM crash at 100k bills; now ~1.2 s for all tabs, peak RSS 0.7 GB instead of 4.8 GB + crash; thisMonth tabs 7-12 s -> 0.04-0.25 s).
  - API: best sellers / inventory / customers lists are paged: `page`, `limit` (default 50, max 500), `q` (server search), `sort` (bestsellers quantity|revenue|profit, customers spent|debt|orders|name), `list` (inventory all|deadstock|lowstock); counts and totals (`productCount`, `totals`, `listCounts`, `customerCount`, `totalSpentAll`) still cover every row. Removed from the response (never shown): `inventory.deadstockList` / `lowStockList` (use `list=`), `payments.shifts.list`, `customers.unpaidDebtsList`. Bad sort / list / page -> 400. Equal rows now have a deterministic order.
  - Dashboard stock position and the P&L claims / write-offs / ledger part are SQL sums too. `/reports/analytics` (legacy bulk download, used only by the parity test) refuses more than 5,000 bills (400, Thai message); report row guard `REPORT_MAX_ROWS` (50,000). Purchases tab is unchanged (Node, guarded).
  - Retail value rule made explicit: price level 1 when set (also 0), else base price (what the old code did through the Decimal/string truthiness).
  - Migration `20261123000000_report_indexes`: `audit_logs(action, created_at)`, `customer_claims(created_at)`. Best sellers query rewritten (FULL JOIN) so PostgreSQL no longer JIT-compiles it (1.5 s of 1.7 s).
  - Frontend Reports page: those three tabs show the server page, pagination uses the server total, new search box (server search), Excel/CSV export fetches every page (`fetchAllReportRows`, limit 500).
  - Verified: backend tsc + jest 115 + e2e 36/36 (parity test fetches every page for all 10 periods; new tricky dataset: midnight borders, PENDING / payment-less / zero-subtotal / voided bills, packs, returns without lines, DEBT_REDUCTION, same-name customers, string profile figures, debts of every age, oversold / zero-cost / inactive / bundle products, shifts, claims, ledger reversals, write-offs; P&L parts and dashboard stock position against the old loops; paging / search / 400s), frontend tsc + eslint 0 errors + vitest 154 (new `reports-service.test.ts`) + next build, Playwright 13/13 (04-reports checks paging + full CSV export).
- 2026-11-14: POS product catalogue: delta sync, photos by URL, lighter lists, gzip (perf task 2; measurements in `docs/perf-notes.md`).
  - GET /products returns catalogue rows: product fields, barcodes, packs, wholesale steps, category, supplier entries, bundle items (child id/name/sku/unit/prices), stock; no stock batch arrays (unbounded) and no base64 photos. Built by one SQL statement (`ProductsService.catalogRows`). 10k products: 2.0 s / 13.5 MB -> 0.4 s / 6.8 MB (72 kB compressed). GET /products/:id is unchanged (full product with batches and photo data).
  - Delta sync: `GET /products/sync?since=<cursor>` -> `{ cursor, full, products, deleted }`. Migration `20261124000000_product_sync`: append-only `product_changes` filled by triggers on products, stock_batches (sales, receiving, adjustments, returns, claims), barcodes, packaging units, images, wholesale prices, product suppliers, bundle items, category and supplier renames. Cursor = PostgreSQL snapshot of the read (REPEATABLE READ): exact, no clock races; bundles of changed children are included; deleted ids reported. Bad / foreign-database / older than 7 days cursor -> full load. Log rows older than 14 days pruned hourly.
  - Frontend product store: full load once per login (cursor keyed by the token, since cost fields differ per user), then deltas every 15 s (ClientDbSync + POS refresh): ~100 bytes when nothing changed and no React state change; changed rows merged in place (`lib/product-delta.ts`). Offline IndexedDB cache: replaced on a full load, `applyCachedProductDelta` on a delta (failure -> full load next time); after an offline fallback the next online call is a full load.
  - Photos: `GET /api/product-images/:id[?size=thumb]` (public: img tags cannot send the token; uuid ids; cache immutable; only image data URLs are served). `product_images.thumb_data_url`: 240 px JPEG made by the browser on upload; older photos serve the full image as thumb. Saving a product sends saved photos by id only (the server keeps their data; old clients that send data still replace the list). POS cards and the products table use the thumb URL, PO preview and the form the full URL.
  - /inventory/stock and /inventory/low-stock: product rows + computedStock from one SQL sum, no batch rows (no frontend consumer; 10.7 MB -> 4.7 MB, 1.1 s -> 0.34 s). /products/lookup (mobile search) candidates from one SQL query (0.29-0.35 s -> 0.06-0.15 s; responses byte-identical). Scanner lookup (GET /products/barcode/:code) already used unique indexes.
  - Backend `compression` middleware (brotli/gzip, SSE excluded); passes through the Next.js /api rewrite.
  - Verified: backend tsc + jest 119 (new `product-catalog.spec.ts`) + e2e 46/46 (new: sync full / empty / every kind of change / full+deltas == fresh full / bad cursors / cost stripping; photos bytes / thumb / 304 / 404 / keep-by-id; catalogue row == full product; stock list), parity of old vs new build on a 10k-product DB with photos, packs, suppliers and bundles (all rows equal minus intended removals, same order), frontend tsc + eslint 0 errors + vitest 165 (new `product-delta.test.ts`, `product-images.test.ts`) + next build + Playwright 14/14 (new `07-product-photos.spec.ts`). Desktop untouched.
- 2026-11-14: Management lists paged, searched and sorted by the server (perf task 3; measurements in `docs/perf-notes.md`).
  - Search = case-insensitive substring (ILIKE, `%`/`_` literal). Migration `20261125000000_trigram_search`: `pg_trgm` (contrib, trusted; created in a DO block that only logs a NOTICE if the extension is missing, so installs without contrib still migrate) + GIN trigram indexes on products name/sku, product and pack barcodes, customers name/phone, orders order_number (e.g. bill-number search 75 -> 1 ms on 100k bills).
  - Products page: `GET /products/page?page&limit(<=500)&q&categoryId&supplierId&stock=all|low|out|normal|negative|reorder&sort=name|stock|basePrice|priceLevel1-5&dir&stats=1` returns catalogue rows (same JSON as GET /products, cost only with VIEW_COST) + `meta.total/allCount/lowStockThreshold` (+ inventory `stats`). Same filters / sort rules / tie order as the old in-browser table (e2e compares them case by case); name sort uses an ICU collation when the server has one. Export, import diff and the bundle picker load the catalogue on demand; size / colour filters removed (no such columns). 10k products: page 0.05 s / 36 kB instead of the 6.8 MB catalogue.
  - Inventory page: stock table, cards (items, units, value, low / out / negative) and reorder list (first 500 + note) from the same endpoint; adjust dialog loads the catalogue when opened.
  - Customers: `GET /customers?page=` paged mode (`search`, `type` INDIVIDUAL|COMPANY|credit|hasDebt, `priceLevel`; `stats` incl. `nextCode`, rows carry `listIndex`). Without `page` the full list is returned as before but without the `debts` arrays (currentDebt summed in SQL; 2.1 MB -> 1.2 MB, still refreshed by ClientDbSync every 15 s); rows in creation order. Customers page shows 50 per page.
  - Debts page: one request per view: `GET /debts` + `statusGroup` (unpaid / overdue / paid), `customerId`, `customerType`, search also on customer code / company / tax id, `stats=1` (cards over every debt). The list includes `customer.profile` (the type filter and code search never matched before). Was 34 sequential requests on 3.3k debts.
  - Orders page: bug fix — it called `GET /orders` without a limit and showed only the newest 50 bills of the range (cards too). Now paged on the server: `statusGroup` (completed = not voided / voided), search also in note and item product name / SKU, `counts=1` -> `meta.counts {all, completed, voided, revenue}` over the date range. No more GET /products download (item names come with the order). Orders sorted createdAt desc, id desc.
  - Purchase orders page: bug fix — asked for 1,000 POs, the server caps at 500; now 50 per page with the status tab on the server and `meta.counts` per status (`counts=1`).
  - Not done: payables page (bills built in the browser from at most 500 POs / 200 vouchers), supplier returns PO list (same cap), POS debt modal (all debts). See follow-ups in `docs/perf-notes.md`.
  - Verified: backend tsc + jest 119 + e2e 51/51 (new: products page vs the old table for 24 filter / sort / search cases, inventory cards, customers paging / stats / next code, orders pages / tabs / item search / counts, debts groups / stats, PO counts), fresh migrate deploy + empty schema diff, frontend tsc + eslint 0 errors + vitest 169 (new `paged-lists.test.ts`) + next build + Playwright 15/15 (new `08-paged-lists.spec.ts`). Desktop untouched.
- 2026-11-14: Payables / supplier returns / debts / customers no longer cut off or download everything (perf task 4; measurements in `docs/perf-notes.md`).
  - Payables page: bills are computed on the server. `GET /payables/bills?page&limit&search&supplierId&paymentStatus&open=1&slim=1` returns the rows the page used to build in the browser (`payable-bills.ts`, port of the old mapping over EVERY payable PO and EVERY active voucher; the browser used the newest 500 POs and 200 vouchers, so bills / paid amounts / cards were wrong beyond that) + `summary` over every bill (cards, per-supplier open bills / debt / credit notes). One correction: the received value of VAT / discounted lines is the gross per unit (as settlement accepts). e2e parity test against a frozen copy of the old browser code (`test/legacy/payables-client-legacy.ts`). 50 bills per page, selection kept across pages, the settle-several-bills dialog loads every open bill (slim rows, up to 5,000 per request), voucher history paged, every credit note with credit left (`GET /supplier-returns?available=1`). Settlement / discount (lowers the amount paid, no income entry) / printing unchanged.
  - Supplier returns: the create dialog loads every PO of the chosen supplier; claimed products without a supplier use `GET /purchase-orders/product-suppliers?ids=` (supplier of the newest PO with the product); the page loads every return note (was newest 200).
  - Debts: `GET /debts` gains `statusGroup=owing` and `orderIds=`. The POS debt picker asks for the chosen customer's owing bills (or the newest 100 / a search); the orders page asks for the debts of the credit bills on its page. No more background download of every debt.
  - Customers: `GET /customers/sync?since=<cursor>` delta (migration `20261126000000_customer_sync`: `customer_changes` log by triggers on customers and on debt amounts; same snapshot cursor as the product sync; a deletion sends the full list). The 15 s refresh on every screen and the POS customer picker use it: 1.2 MB every 15 s -> ~100 bytes.
  - Verified: backend tsc + jest 122 + e2e 55/55, fresh migrate deploy + empty schema diff, frontend tsc + eslint 0 errors + vitest 178 + next build + Playwright 17/17 (new `09-payables.spec.ts`, debt-picker step in `02-shop-day`). Desktop untouched.
  - Not done: claims lists still read the newest 500 claims (`/claims?limit=500`); see `docs/perf-notes.md`.
- 2026-11-14: Complete claims queries for the orders badge and supplier returns; payables bills in SQL (perf task 5; measurements in `docs/perf-notes.md`).
  - Claims: `GET /claims/claimed-orders?orderIds=` (<= 500) returns which of those bills have a claim, by order id or by the bill number kept in the claim's CLAIM_META audit log, over every claim; the orders page asks it for the bills of each page (was the newest 500 claims, loaded once). `GET /claims/returnable` returns every claim not on a return note and not scrapped (the supplier returns page's rule; was the newest 500); the supplier returns page and the create-return dialog (also from the purchase-orders page) use it. Migration `20261127000000_claim_lookups`: index on customer_claims.order_id and a partial expression index on audit_logs `(details->>'orderNumber')` for CLAIM_META rows (SQL only; the schema diff ignores it). Claims page, dashboard, claim inventory, POS history and the claim modal still use `/claims?limit=500` (unchanged).
  - Payables: `GET /payables/bills` figures, filters, search, paging and summary computed in one SQL statement (exact decimals). Migration `20261128000000_po_item_totals`: `purchase_order_item_totals` (line count and received value per PO) kept by statement triggers on purchase_order_items (exact numeric deltas). 50k POs: 1.4-1.9 s / 1.36 GB peak RSS -> 0.18-0.22 s / 0.20 GB; 5k POs: 0.16-0.21 s -> 0.04-0.08 s.
  - Verified: backend tsc + jest 122 + e2e 58/58 (new: claims parity under and above the 500 cap vs a frozen copy of the old page logic, payables SQL vs billFigures on edge bills, totals table consistency; payables parity tests unchanged), fresh migrate deploy + empty schema diff, frontend tsc + eslint 0 errors + vitest 180 + next build + Playwright 17/17. Desktop untouched.
  - Not done: `/claims/returnable` is one unpaged response (all returnable claims; completed claims without a return note count as returnable under the existing rule); other claims screens keep the 500 cap. See `docs/perf-notes.md`.
- 2026-11-14: Every claims screen complete over every claim, computed on the server (perf task 6; measurements in `docs/perf-notes.md`).
  - Migration `20261129000000_claim_records`: `claim_facts` (model `ClaimFact`) = each claim merged with its CLAIM_META / EXCHANGE logs and mapped like the frontend's `mapServerClaim` (status, resolution, quantities, value, names, supplier, cost), kept by row triggers on customer_claims and audit_logs (locks the claim row; backfilled); view `claim_records` adds the product / customer / bill fallbacks; JS-rule helper functions (`claim_js_*`). Logs are merged in (created_at, id) order everywhere (Prisma reads got the id tie-break).
  - `ClaimScreensService` (all reads with `SET LOCAL jit = off`): `GET /claims/list` (claims page: page / search / resolution / dates / sort + summary cards over every claim), `GET /claims/refund-summary?from=` (dashboard), `GET /claims/by-orders?orderIds=` (eligibility: claims of the bills searched), `GET /claims/returnable/summary` (supplier returns cards per resolved supplier), `GET /claims/returnable/groups?supplierId&scope=supplier|other&search&page` (create-return dialog, grouped by product, paged), `GET /claims/claim-stock` + `/claim-stock/claims` (claim inventory: stats, categories, product / supplier summaries, records, product detail). Supplier / cost resolution = the old browser rule (claim's supplier, first product supplier entry, newest PO supplier when the user has purchase rights, first active supplier; cost visible only with VIEW_COST).
  - Frontend: claims page, dashboard, claim inventory, supplier returns page + dialog (also from purchase orders), POS history (`claimed-orders`), claim modal eligibility and `updateClaimStatus` (reads the claim first) no longer read `/claims?limit=500`; the provisional client claim number is gone (the server numbers claims inside the global business lock: unique under concurrency, e2e).
  - Verified: backend tsc + jest 122 + e2e 62/62 (new: every screen vs a frozen copy of the old page logic `test/legacy/claims-screens-legacy.ts`, under the cap and with 700 more claims above it; concurrent claim numbers; bad parameters), fresh migrate deploy + empty schema diff, frontend tsc + eslint 0 errors (312 warnings) + vitest 181 + next build + Playwright 18/18 (new `10-claims.spec.ts`). Desktop untouched.
  - Not done: claim eligibility still searches the newest 500 bills (`/orders?limit=500`, an orders cap); the claims page has no export (none existed). See `docs/perf-notes.md`.
- 2026-11-15: Claim search over every bill + screens / button placement (owner: "tidy the screens, remove the install-app button, low-stock setting in the wrong place, dangerous buttons together under ระบบ"). Details, change table and open questions in `docs/ui-notes.md`.
  - Claims: the claim dialog, POS "สิทธิ์เคลม" and the cart-line claim quota searched the newest 500 bills (`/orders?limit=500`); now `GET /orders?scope=claim&statusGroup=completed&search=` (+ `customerId`) over every bill, newest 1,000 matches; `scope=claim` also matches bundle parts (bill-line snapshot and current parts) and the walk-in name. Eligibility rules unchanged. Claim dialog search waits 300 ms after typing.
  - Settings page in tabs (`?tab=`): ข้อมูลร้าน / การขายและใบเสร็จ (VAT, decimal qty, receipt options, texts, preview) / สินค้าและสต็อก (low-stock threshold) / การเงิน (cash approval limit, link to bank accounts) / เครื่องพิมพ์และลิ้นชัก / ผู้ใช้และสิทธิ์ (links) / ระบบ (ADMIN only: version, backups, danger zone "ลบสินค้าทั้งหมด" and "ล้างข้อมูลทั้งหมด", each needs a typed word). Users page no longer has the clear-products button.
  - Removed the sidebar "ติดตั้งโปรแกรม (Desktop App)" PWA button (desktop app and its update path unchanged). Sidebar ordered by daily use (sales, products, purchasing, reports, finance, settings & system). Row deletes (customers, suppliers, categories, bank accounts) behind a ⋮ menu; bank account delete now asks. POS back button goes to the first back-office page the user may open (hidden if none), logout last on the classic toolbar. No API, calculation, print or data change.
  - Verified: backend tsc + jest 122 + e2e 63/63 (new claim-search test), frontend tsc + eslint 0 errors (304 warnings) + vitest 181 + next build, Playwright 21/21 on a fresh DB (new: old-bill claim search in `10-claims`, `11-settings-system`). Desktop untouched.
- 2026-11-15: Owner answers to the UI round's 7 questions (details in `docs/ui-notes.md`).
  - Removed pos-neo (`/pos-neo` page + layout, `components/pos/neo/*`, `PosNeoListLayout`, `NEO_POS`) and Master Control (`/master-control` page, sidebar item, route permission, desktop-app menu item). `next.config.ts` redirects `/pos-neo[/...]` -> `/pos` and `/master-control` -> `/monitor` (old bookmarks / old desktop apps get no 404). No backend endpoint removed: `/server-control/telemetry` is used by the monitor. Monitor kept.
  - Delete all products (`DELETE /products`, ADMIN) backs up first like the full reset and deletes nothing when the backup fails (400); shared helper `ServerControlService.backupBeforeWipe`. Dialog text updated.
  - Managers can back up: ตั้งค่า > ระบบ shown to ADMIN + MANAGER (version + backups); the danger zone stays ADMIN only. `POST /server-control/backup` and `GET /server-control/backups` allow MANAGER (list no longer needs VIEW_REPORTS); download and off-site folder stay ADMIN.
  - POS: removed the claim dialog nothing opened (`ProductClaimModal` stays on the claims page). Products "ลบที่เลือก" and loyalty settings unchanged (owner).
  - Verified: backend tsc + jest 122 + e2e 65/65 (new: manager backups, delete-all backup first / no backup no delete), frontend tsc + eslint 0 errors (274 warnings) + vitest 181 + next build, Playwright 22/22 on a fresh DB (11-settings-system: manager backup; new redirect test). Desktop: `node --check main.js` (menu item removed).
- 2026-11-15: Tester report on v1.5.3 - BUG-01/02/03/04/05/06/10/12 fixed (causes, files and tests per bug in `docs/bugfix-v1.5.3.md`).
  - POS payment: cash footer always inside the dialog (it slid under the dialog edge on short windows, e.g. 1366x768 at 125% scaling: pale, unclickable "ยืนยันรับเงินสด"); amount typed + Enter confirms; the dialog says why it cannot save (short amount, no shift, server error); a sale no longer waits forever for the outbox lock (20 s) or IndexedDB (8 s). A double click on "ย้อนกลับ" no longer picks the payment method under the pointer; Escape over the numpad closes only the numpad.
  - POS card always shows stock left; stock / product changes reach open screens at once through the existing SSE stream (`/api/events/stream`, now used by ClientDbSync; throttled, no refresh on 'shift' events). Server note: PrismaService re-emits recent writes on every COMMIT (also read-only transactions).
  - Shift survives an app restart: the desktop app keeps the terminal id in its config (`terminal-id-get/set` IPC, preload `getTerminalId/setTerminalId`) and flushes page storage every 10 s / on close; the POS offers to continue the user's shift left under a lost terminal id (`GET /shifts/mine-elsewhere`, refused when that terminal is alive at another IP). **Desktop app changed (main.js, preload.js): ship a new client installer.**
  - Shift counts typed from the keyboard (open / close). Cost columns and the inventory value use the recorded cost (`/products/page` rows `unitCost` = FIFO pool of the stock on hand else cost_price, `sort=cost`; `stats.totalValuation` = stock x that cost, bundles excluded) - never the selling price. Product supplier rows saved (`supplierEntries` in the product DTO + form). Stock adjustment reason must be chosen.
  - Verified: backend tsc + jest 122 + e2e 67/67 (new: BUG-03 mine-elsewhere, BUG-06 supplier rows, valuation at cost), frontend tsc + eslint 0 errors (271 warnings) + vitest 183 (new `checkout-no-hang.test.ts`) + next build + Playwright 31/31 on a fresh DB (new `12-tester-v153.spec.ts`, 9 tests, viewports 1093x614 / 1280x720 / 1366x768 / 1920x1080); desktop `node --check main.js preload.js`; Electron run (SIGKILL right after opening a shift -> relaunch keeps terminal id and shift).
- 2026-11-15: Tester report v1.5.3 round 2 - BUG-07/08/09/11 + keyboard / no-horizontal-scroll audit (details per bug in `docs/bugfix-v1.5.3.md` "Round 2").
  - Owner rules now tested on every main page at 1366x768, 1920x1080 and 1093x614 (Windows 125 %): no horizontal scroll (document or inner), buttons >= 8 px apart and >= 16 px from the window edge (`e2e/layout.ts`, `e2e/13-keyboard-layout.spec.ts`). Spacing tokens `gap-btn` / `gap-btn-lg` / `p-edge` in `globals.css`.
  - Products table fits (SKU / barcodes under the name, prices 2-5 behind "แสดงราคา 2–5", category column >= 1280 px); shared row pattern `lib/use-row-nav.ts` (click / ↑↓ / Enter opens) on products, orders, customers, suppliers, debts, POs, supplier returns, payables, users, categories, inventory. Shared table cells wrap and are tighter below 1280 px; low-priority columns hidden there (row numbers, payables deductions, claim-stock category / last date).
  - Product form: "+ สร้างหมวดหมู่" / "+ เพิ่มผู้จำหน่าย" small dialogs (permission-gated, new item selected, input kept); Ctrl+Enter saves. Row button renamed "เพิ่มแถวผู้จำหน่าย".
  - Keyboard: only the topmost dialog closes on Escape / backdrop (`lib/dialog-stack.ts`, also the hand-made claim windows), visible focus everywhere, POS product cards reachable from the search box (↓, arrows, Enter), POS categories / report tabs wrap, sidebar groups expose aria-expanded (closed mobile drawer inert).
  - Server: change events only for committed writes (read-only commits / rollbacks send nothing), product events only when `product_changes` got rows; reset database announces the truncated entities and the delta-sync epoch includes the change log's file node, so other terminals reload the catalogue without F5.
  - Verified: backend tsc + jest 128 + e2e 68/68 (fresh DB), frontend tsc + eslint 0 errors (271 warnings) + vitest 183 + next build, Playwright 37/37 on a fresh DB (new `13-keyboard-layout.spec.ts`, 6 tests). Desktop untouched (`node --check main.js preload.js`). No calculation, print or data change.
- 2026-11-16: PromptPay QR with the amount locked (owner request; details and test vectors in `docs/promptpay-qr.md`).
  - Bank account: optional PromptPay ID (`bank_accounts.promptpay_type` enum MOBILE / NATIONAL_ID / EWALLET + `promptpay_id`, both or neither, migration `20261130000000_bank_promptpay` with a CHECK). Validated by the shared rules (mobile 06/08/09 + 8 digits, +66 accepted; 13-digit ID / tax ID with its check digit; 15-digit e-wallet). The account form shows a live ฿1.00 preview QR; the uploaded QR image stays as the fallback for merchant QRs (K Shop etc.).
  - `shared/src/promptpay.ts` (no dependencies): EMVCo / Thai QR payload (000201, 010212, tag 29 AID A000000677010111 + 01/02/03, 5303764, 54 amount, 5802TH, 6304 CRC16-CCITT-FALSE), used by the server (validation) and the screens. Rendered as SVG with `qrcode-generator` 2.0.4 (MIT, exact pin), offline.
  - POS QR payment (bill total, follows the numpad amount), split payment (transfer part only) and the debt payment dialog (amount being paid; reloads bank accounts when opened) show the generated QR with the amount, account name and masked ID; accounts without an ID show the uploaded image as before. Payment is still confirmed by the cashier; recorded amounts unchanged. Not on printed documents.
  - Verified: backend tsc + jest 139 + e2e 69/69 (fresh DB), fresh migrate deploy + empty schema diff, frontend tsc + eslint 0 errors (270 warnings) + vitest 198 (QR decoded with `jsqr` 1.4.0, dev only) + next build, Playwright 41/41 on a fresh DB (new `14-promptpay.spec.ts`: screenshots of the QR decoded, amount in the payload, layout at 1366x768 / 1920x1080 / 1093x614). Debt dialog method buttons now 8 px apart. Desktop untouched.
- 2026-11-16: Online shop opened from LINE (LIFF) + back-office online orders (owner request; plan, decisions and file map in `docs/online-shop.md`, Thai setup guide `Installer/Server/คู่มือร้านออนไลน์ LINE (Cloudflare Tunnel).txt`).
  - Customers tap "🛒 สั่งของ" in the shop's LINE OA rich menu -> `https://<shop domain>/shop` (LIFF, no signup). Mobile-first big UI (18 px+ text, 48 px+ targets): home with category tiles (product photo) + search, product list (photo, unit chooser ชิ้น/แพค/ลัง with price, มีของ / หมด - out of stock cannot be added, − qty +, ใส่ตะกร้า), floating cart bar, cart (server-checked prices via `/quote`), checkout (รับเองที่ร้าน / ให้ร้านไปส่ง, name / phone / address remembered per LINE account, note), confirmation, ออเดอร์ของฉัน with status, PromptPay QR (amount locked) once accepted, member link request. Server search / paging (20 per page), thumbnails through `/api/public/shop/images/:id`.
  - Prices always computed by the server (`shared/src/online-shop.ts`): guests price level 1; a LINE account linked to a member gets the member's level (pack = pack level price, else base level x factor, never above retail). Linking only after staff approval (ADMIN / MANAGER / POS_DISCOUNT); never by phone alone.
  - Delivery fee: `customers.profile.deliveryFee` ("ค่าส่ง" on the customer form, 0-10,000); pickup 0; guest / member without fee = "ร้านจะแจ้งค่าส่ง", staff must set it before accepting and may change it. On the bill it is a line of the system service product "ค่าส่ง" (SKU `SYS-DELIVERY-FEE`, new `products.is_service`): checkout / void / returns never touch stock for service products; they are left out of stock filters, low / out counts and valuation. Receipts and reports show it as a normal line (revenue, cost 0).
  - Back office `/online-orders` (POS_SELL; sidebar under งานขาย & ลูกค้า with a badge; toast + chime on new orders through realtime entity `onlineOrder`): list by status, detail with item / qty / price / fee / member edits (pick or create), accept, reject with reason, status ใหม่ -> รับแล้ว -> กำลังเตรียมของ / กำลังไปส่ง -> เสร็จแล้ว / ยกเลิก (closing unpaid needs a confirmation). Accepted orders appear in the POS held-bills sheet (all terminals; classic POS "บิลพัก (n)" when the cart is empty); "เปิดบิล" loads the agreed prices + ค่าส่ง + member; payment as usual links the POS bill (`online_orders.pos_order_id`); pickup orders finish on payment; voiding the bill reopens the order. Tab "คำขอผูกสมาชิก" with phone matches / create member / reject.
  - LINE: settings tab "ร้านออนไลน์ (LINE)" (ADMIN): enable, pickup / delivery, LIFF ID, LINE Login channel ID, Messaging API token (write-only, never returned), public https URL, notice, level names. LIFF ID tokens verified with LINE's verify endpoint -> shop session token (HMAC, 7 days). Without LINE login configured the page offers a test profile on the LAN only. Pushes (when a token is set): received, accepted (total + PromptPay QR PNG rendered server-side at a signed `/api/public/shop/qr/...png` link + order link), rejected with reason, preparing, delivering, done; result shown on the order ("ไม่ได้ส่ง LINE (ยังไม่ได้ตั้งค่า…)" otherwise).
  - Tunnel isolation (3 layers, shared rules `shared/src/public-exposure.ts`): (1) backend gateway port `127.0.0.1:3080` (`SHOP_GATEWAY_PORT`, 0 = off) forwards only `/shop`, `/api/public/shop/*`, `/_next/static/*`, icons to Next with `x-purim-public`; cloudflared points there; (2) Next `proxy.ts` (now every request) 404s any public request (gateway mark, any `cf-*` / `cdn-loop: cloudflare` header, or Host = `SHOP_PUBLIC_HOST`) outside that list; (3) backend middleware (AppModule + first `app.use`) lets public requests reach only `/api/public/shop/*`; no CORS for the shop API; test profiles refused from the internet. Rate limits on the public API; order limits (60 lines, 9,999 per line, ฿500,000, 5 waiting orders per account).
  - Layout: the root layout is minimal; back-office chrome moved to `app/(backoffice)/layout.tsx` (routes moved into the group, URLs unchanged) so the shop loads none of it.
  - Installer: `Installer/Server/setup/setup-cloudflare-tunnel.ps1` (cloudflared via winget, Windows service from the dashboard tunnel token, SHOP_PUBLIC_HOST, gateway self-check, `-Uninstall`); `purim-server.js` passes SHOP_PUBLIC_HOST to Next. Migration `20261201000000_online_shop`; backend dependency `qrcode-generator` 2.0.4 (exact, MIT).
  - Verified: backend tsc + jest 159 (new `public-exposure.spec.ts`, shared `online-shop.spec.ts` / `public-exposure.spec.ts`) + e2e 79/79 on a fresh DB (new block "online shop (LINE LIFF)": tunnel isolation for cf-* / gateway mark / public host, closed by default, ADMIN-only settings with write-only token, test profile LAN-only, catalogue fields (no cost / stock / service / inactive), server prices per linked level, order checks, link approval rights, fee rules, accept / reject / status, POS payment with the ค่าส่ง service line (no stock rows) + void unlink, LIFF ID-token verify + LINE pushes + signed QR PNG against a mock LINE API, customer cancel + rate limit), fresh migrate deploy + empty schema diff, frontend tsc + eslint 0 errors (270 warnings) + vitest 213 + next build, Playwright 45/45 on a fresh DB (new `15-online-shop.spec.ts`: phone 390x844 browse / search / unit / cart / delivery checkout, back office at 1366x768 / 1920x1080 / 1093x614 without sideways scroll and with 8 px gaps, keyboard open, accept with fee, customer QR, POS held bill -> cash -> paid). Desktop untouched. Backend now keeps idle keep-alive sockets 65 s (a Playwright run hit ECONNRESET through the /api rewrite).
- 2026-11-16: Online orders claim lock + picking slip "ใบจัดของ" (owner: two cashiers picked the same order; staff need a pick list without prices). Details in `docs/online-shop.md` "Claim lock + picking slip".
  - Claim lock: `online_orders.claimed_by_id / claimed_at` (+ `pos_terminal_id`, `pos_opened_at`, `picking_print_count`, `picking_printed_at`; migration `20261202000000_online_order_claim`). Claim = one conditional UPDATE (only when unclaimed or already mine), so of two simultaneous claims one wins and the other gets 409 `ONLINE_ORDER_CLAIMED` with the holder's name and time. New `POST /online-shop/orders/:id/claim` (`takeover` for ADMIN / MANAGER, audit `ONLINE_ORDER_TAKEOVER`), `/release` ("ปล่อยงาน"), `/picking-slip`; `/pos` is now POST. Edit / accept / reject / status / open as bill / picking slip claim automatically and are refused for anyone else; reject / done / a pickup order paid release it; the customer cannot cancel from LINE once claimed.
  - One POS bill per online order: open-as-bill records the terminal (another terminal is asked before moving it); checkout refuses an order held by someone else, moved to another terminal, or already paid, and links with `UPDATE ... WHERE pos_order_id IS NULL` (two simultaneous checkouts -> one bill, the other 409; the same bill retried returns it).
  - UI: online orders page claim bar ("รับจัดออเดอร์นี้" / "ปล่อยงาน" / "ปลดล็อก/โอนมาที่ฉัน" with confirmation), badge "กำลังจัดโดย <ชื่อ> · เวลา" on rows + detail updated live, unclaimed new orders highlighted, actions disabled for others with the reason; POS held-bills sheet shows the holder and disables "เปิดบิล".
  - Picking slip (did not exist): `components/pos/PickingSlipView.tsx` (same slip width / pipeline as receipts; desktop raster 80 / 58 mm, browser print preview as a picture). Names (wrap), units, quantities (large), tick boxes, bundle parts, customer, delivery phone / address / ส่ง or รับเองที่ร้าน, note, line count, ผู้จัด / ผู้ตรวจ; no prices, totals, VAT or ค่าส่ง. Buttons: POS cart (touch header / list bottom bar) + F8, held bills, POS sales history, orders page bill detail (reprints marked "พิมพ์ซ้ำ"), online order detail (claims, server counts prints). Setting "พิมพ์ใบจัดของอัตโนมัติหลังขาย" (slip receipt options, default off).
  - Verified: backend tsc + jest 159 + e2e 82/82 on a fresh DB (new block "claim lock + one POS bill per online order": concurrent claim, refusals, manager takeover audit, reprint count, other-terminal refusal, concurrent checkouts; fixed a flaky catalogue assertion that failed when a uuid started with "50"), fresh migrate deploy + empty schema diff, frontend tsc + eslint 0 errors (270 warnings) + vitest 217 (new `picking-slip.test.tsx`) + next build, Playwright 50/50 on a fresh DB (new `16-claim-picking.spec.ts`: two cashiers in two browsers, live badge + disabled buttons, layout at 3 sizes, picking slip jobs rendered at 80 / 58 mm, F8 with bundle parts, history / orders reprint, browser picture path, 40-line order; `15-online-shop` now releases the claim before the cashier takes payment). Slips also rendered with the desktop app's own `escpos-raster.js` in Electron (ESC/POS bytes decoded back to PNG). Desktop untouched (`node --check`, print-route test).
- 2026-11-17: Online orders: the claim lock covers picking only (owner: "Picking is for the picker. Once picking is done, every cashier can take payment and hand the goods to the customer."). Details in `docs/online-shop.md` "Claim lock" + "Round 3".
  - Picking actions (claimed automatically when nobody holds the order, 409 for others; ปล่อยงาน / manager takeover unchanged): edit items / qty / price / fee / member, accept, reject, picking slip, "เตรียมของ", new "จัดของเสร็จ" (`POST /online-shop/orders/:id/picked`).
  - "จัดของเสร็จ": new status `READY` ("จัดเสร็จ รอรับเงิน/รอส่ง") + `online_orders.picked_by_id / picked_at` (migration `20261203000000_online_order_picked`); records the picker (shown "จัดโดย X · เวลา", kept after done), ends the claim; LINE push (when configured): pickup "ของพร้อมแล้ว มารับที่ร้านได้เลย" (+ amount if unpaid), delivery "จัดของเสร็จแล้ว รอนำไปส่ง". Flow: ใหม่ -> รับแล้ว -> (เตรียมของ) -> จัดเสร็จ -> (กำลังไปส่ง) -> เสร็จ / ยกเลิก. Items edited after READY send the order back to รับแล้ว (pick again). Shared `ONLINE_PAYABLE_STATUSES` / `ONLINE_OPEN_STATUSES` / `ONLINE_PICKABLE_STATUSES`.
  - Not claimed any more: open as a POS bill (`/pos`) and checkout (any POS_SELL cashier, picked or not; the payment never claims), กำลังไปส่ง (ends the claim) / เสร็จ. Kept: one POS bill per online order (conditional link, idempotent retry), "moved to another terminal" confirmation, no edits after payment.
  - UI: claim bar "จัดของเสร็จ" for the holder / unclaimed (auto-claims; disabled with the reason for others), "รับเงินที่หน้าขาย" and กำลังไปส่ง / เสร็จ enabled for everyone; POS held-bills sheet "เปิดบิล" enabled for everyone with a note "✓ จัดโดย X · เวลา" or yellow "ยังไม่ได้จัดของ · กำลังจัดโดย X"; the POS cart banner shows the same note live; online orders filter "จัดเสร็จ"; customer page READY wording.
  - Verified: backend tsc + jest 159 + e2e 84/84 on a fresh DB (2 new tests in "claim lock + one POS bill per online order" > "picking is for the picker, payment for every cashier"; existing tests now expect B may open the bill), fresh migrate deploy + empty schema diff (enum order NEW, ACCEPTED, PREPARING, READY, DELIVERING, DONE, CANCELLED), frontend tsc + eslint 0 errors (270 warnings) + vitest 217 (shared status-flow test extended) + next build, Playwright 51/51 on a fresh DB (`16-claim-picking`: new two-cashier test, layout at 1366x768 / 1920x1080 / 1093x614 without sideways scroll and 8 px gaps; `15-online-shop`: ปล่อยงาน workaround removed, cashier pays an order the admin is still picking with the "ยังไม่ได้จัดของ" note). Desktop untouched.
- 2026-11-17: POS cart "last added line" (owner: after 20 scanned lines a rescan of line 1 only raised its quantity far up the list, the cashier could not tell the scan registered).
  - Cart store `lastTouched` {productId, unitId, seq, delta} (`frontend/src/lib/store/cart-last-touched.ts`, not persisted): set by every add (scan, product card, search Enter / dropdown, unit dialog), +/- and quantity edits (buttons, numpad, keyboard), unit change; follows the line when the smart rollup re-orders or re-keys it (pieces rolled into a pack); cleared when that line is removed (also quantity 0) and on clear / payment (clearCart) / hold / recall / online order load. `seq` grows on every touch, also for the same line.
  - Both cart renderers (touch `classic/ClassicCartPanel.tsx`, list `PosListLayout.tsx`): the row carries `data-last-added="true"`, emerald-50 background + 5 px emerald-600 accent bar (pseudo-element, so it still shows on a selected sky row; errors / warnings stay rose / amber), a 700 ms flash (Web Animations, no React re-render) and a "+1" (or "+N" / "−N") bump on the quantity cell on every touch; scrolled into view with `scrollIntoView({ block: 'nearest' })` (smooth; instant under prefers-reduced-motion, which also drops the flash and keeps "+1" as a static badge) inside a `scroll-py-4` list; the keyboard focus stays on the scanner / search input. Non-touch cart changes keep the old scroll to the end of the list (`lib/pos/use-last-touched-row.ts`, replaces the scroll effects of `use-cart-selection.ts` / PosListLayout).
  - "ล่าสุด: <ชื่อ> × <จำนวนในบิล> <หน่วย> (รายการที่ N)" (`components/pos/LastAddedLine.tsx`, role=status): touch screen above the bill totals, list view as a strip above the table. No extra clicks; nothing printed or saved changes.
  - Verified: frontend tsc + eslint 0 errors (270 warnings) + vitest 227 (new `cart-last-touched.test.ts`: add / rescan among 22 lines / qty / unit / rollup / reorder / remove / clear-hold-recall, 500 scans over 100 lines) + next build, Playwright 54/54 on a fresh DB (new `17-last-added.spec.ts`: 25 different barcodes in one burst then item #1 again -> row 1 highlighted, in view, qty 2, "+1", "ล่าสุด:", focus on the scanner input, flash on a repeat scan, +/- moves it, delete clears it, touch + list layouts, reduced-motion variant, no sideways scroll at 1366x768 / 1920x1080 / 1093x614 and 8 px spacing in the cart; the list view's bottom shortcut bar keeps its existing sideways scroll at 1093 px). Burst of 25 scans: 5.1-5.6 s touch / 3.7-4.1 s list (base build 5.1-5.4 s touch; the time is the typed keystrokes). Backend untouched (tsc + jest 159 + e2e 84/84 on a fresh DB). Desktop untouched.
- 2026-11-17: POS list view bottom bar no longer scrolls sideways at 1093x614 (1366x768 at Windows 125 %; owner: horizontal scroll is never allowed). The exclusion in `e2e/17-last-added.spec.ts` is removed (no other exclusion existed). `PosListLayout.tsx` bar (`data-testid="pos-list-action-bar"`): flex-wrap instead of `overflow-x-auto` (wraps to a second row only if it ever needs to), icons shown from xl (1280 px), logout icon-only below 2xl (aria-label + title), shortcut tooltips (Ctrl+H / Ctrl+M / Ctrl+E / Ctrl+P / F10); every button and F-key unchanged, still one row at 1093 px, ชำระเงิน one press. Other POS findings at the 3 sizes (touch + list, dialogs from the POS): no other sideways overflow; F3 document search filter pills wrap instead of a hidden sideways scroll; 8 px gaps in the F9 cash drawer presets / chips, the history dialog tabs and pager. `e2e/layout.ts` spacingIssues clips rects to scrolling ancestors (a half-scrolled cart row made 17-last-added flaky).
  - Verified: frontend tsc + eslint 0 errors (270 warnings) + vitest 227 + next build, Playwright 54/54 on a fresh DB (17-last-added list view: no sideways scroll, bar spacing 8 / 16 px, all bar buttons + ชำระเงิน visible at 1366x768 / 1920x1080 / 1093x614, F9 + F12 at 1093x614). Backend and desktop untouched.
- 2026-11-17: Online order cancel reason could not be typed (owner, desktop app). Details: `docs/bugfix-reject-reason.md`.
  - Root cause: native browser dialogs. In the Electron desktop app, after any `window.confirm()` / `window.alert()` (online orders "เสร็จแล้ว" on an unpaid order, "move the bill to this terminal", LINE unlink, and ~12 more in the back office) the window passes no keystrokes to the page until it is re-focused (alt-tab); the field shows focus but stays empty, clicking it does not help. Reproduced with real X key events in Electron 33 under Xvfb; Chromium, the reject dialog itself, the dialog stack, row-nav, realtime refresh and the pickers were fine. `window.prompt()` throws in Electron ("prompt() is not supported"), so the prompt-based reasons never worked in the desktop app.
  - Fix: shared in-page `components/common/ReasonDialog.tsx` (focus in the field, default text selected, Enter confirms, Escape closes only this dialog, confirm disabled while blank when required, Enter does not leak to row-nav lists / outer dialogs) and `lib/ask-dialog.ts` `askReason()` / `askConfirm()` rendered by `AskDialogHost` (Providers). Replaced prompts: link request reject (default text kept, may be blank as before), recurring skip, finance cancel ledger row / cancel expense, payables cancel voucher (confirm + prompt merged, same warning + default) / cancel bill, debts cancel receipt; the online order reject dialog uses ReasonDialog. Replaced confirms: online order unpaid done, move bill (`fetchPosPayload`), LINE unlink, LINE token delete, bulk product delete, customer delete, supplier duplicate / delete, supplier return cancel / restore, bank account delete, payable rollback (page + bill detail). Same API calls and validation. eslint now errors on prompt / confirm / alert in `src/` (customer shop `/shop` exempt). Desktop untouched (the UI comes from the server).
  - Verified: backend tsc + jest 159 + e2e 84/84 on a fresh DB, frontend tsc + eslint 0 errors (270 warnings) + vitest 230 (new `ask-dialog.test.ts`) + next build, Playwright 59/59 on a fresh DB (new `18-reason-dialogs.spec.ts`: reject unclaimed by keyboard only + customer API shows the reason, claimed-by-me after the in-page confirm with Escape keeping the order, link request reject with default text, expense cancel, debt receipt cancel over the history dialog opened from the row-nav list with Escape closing only the top dialog; every test fails on a native dialog; reason dialog without sideways scroll and with 8 px gaps at 1366x768 / 1920x1080 / 1093x614). Electron desktop app with real keys: in-page confirm, Escape, reason typed, order cancelled with the reason, no native dialog.
- 2026-11-18: LINE shop: a customer linked to a level-2 member still saw ราคา 1 (owner, v1.5.7; link approved while the shop page was open). Details: `docs/bugfix-member-price.md`.
  - Root cause (reproduced): the server answered level 2 at once with the same session (products / me / quote; customers page `profile.priceLevel` read back immediately; no level in the session token), but the shop page loaded the visitor (`me`) once per page load and the cart on the phone kept retail prices: after approval the open page kept saying "เป็นลูกค้าประจำ? กดผูกบัญชี", the link page never switched, and the cart bar showed ฿200 instead of ฿180 even after a reload. Second, data: products without ราคา 2 are sold to level-2 members at ราคาปลีก (rule unchanged), silently.
  - Fix (shop): `refreshMe` on every page change, on visibilitychange / focus / pageshow (LINE reopened), every 10 s while a link request is pending, and when the catalogue / quote was priced at another level (`level` in both answers); a level change re-prices the cart (`repriceCart`, also when the shop opens); `useQuote` re-runs on a level change. Strip "ราคาสำหรับสมาชิก: <ชื่อราคา>" under the header; "ราคาปลีก · สินค้านี้ยังไม่มี<ชื่อราคา>" on a unit without a member price (new unit field `levelPrice`, members only, from shared `shopUnits().atLevel`; prices / fallback / cap unchanged).
  - Fix (server / back office): shop JSON answers `Cache-Control: private, no-store` + `Vary: Authorization` (photos stay public); LINE push when a link is approved (member name + level name + shop link, when a Messaging token is set); link requests show the member's level and shop name on the "ผูกกับ…" buttons; new `GET /api/online-shop/level-coverage` (any staff, counts only) -> customers page credit tab note: what a linked LINE customer sees, products without a price at this level use ราคาปลีก, how many products have none. Guide (`Installer/Server/คู่มือร้านออนไลน์ LINE…txt`) explains it.
  - Verified: backend tsc + jest 160 + e2e 85/85 on a fresh DB (new test: same-session level change 2 / "2" / 3, no-store + Vary, photos public, levelPrice, level coverage counts, match level; LIFF test: LINE push on link approval), frontend tsc + eslint 0 errors (270 warnings) + vitest 235 (new `shop-member-level.test.ts`, shared atLevel cases) + next build, Playwright 61/61 on a fresh DB (new `19-member-price.spec.ts`: approve by keyboard choosing the level-2 member with the phone page open -> link page switches by itself, strip + cart bar ฿180 without reload, next navigation ฿180 / pack ฿1,700, retail note, cart + order at 180, reload; linked at ราคาปลีก then changed on the customers page -> the open page follows on navigation and on visibilitychange; back office at 1366x768 / 1920x1080 / 1093x614 without sideways scroll and 8 px gaps, phone 390 px without sideways scroll, strip 18 px). No migration. Desktop untouched.
- 2026-11-18: Back-office sidebar groups in the owner's order: ภาพรวม & รายงาน, สินค้า & คลังสินค้า, งานขาย & ลูกค้า, จัดซื้อ & ผู้จำหน่าย, divider (line + extra space), การเงิน, ตั้งค่า & ระบบ; "หน้าขายหน้าร้าน (POS)" stays on top. Items / their order, permissions, role hiding, aria-expanded groups, mobile drawer and the online orders badge unchanged; the divider shows only when a group is visible above it. POS "เมนูหลัก" (`BACK_OFFICE_HOMES`) follows the same order (admin -> dashboard, seed cashier -> /orders as before, stock staff -> products). Desktop menu (page shortcuts, not the groups) and README (no sidebar table) unchanged. Details: `docs/ui-notes.md` "Sidebar order (2026-11-18)".
  - Verified: frontend tsc + eslint 0 errors (270 warnings) + vitest 240 (new `back-office-home.test.ts`) + next build, Playwright 62/62 on a fresh DB (new `13-keyboard-layout` test: group order with the divider, POS button on top, groups open, sales items in order, cashier sees only งานขาย & ลูกค้า and เมนูหลัก opens /orders). Backend and desktop untouched.
- 2026-11-18: Products: the product code (SKU) is the permanent system ID; the products table name column is narrower (owner request, สินค้า > รายการสินค้า & ราคา). Notes: `docs/perf-notes.md` Task 9.
  - SKU: always generated by the server on create (`backend/src/products/product-sku.ts`): the same internal EAN-13 format the form used to make in the browser ("200" + 9 random digits + check digit, e.g. 2006893237927), unique against product SKUs, product barcodes and pack barcodes. A `sku` sent to `POST /products` is ignored. `PATCH /products/:id` with a different `sku` (including blank) = 400 "รหัสสินค้า (ระบบ) เปลี่ยนไม่ได้…" and nothing is saved; the same value or no `sku` is fine. Packs have no code of their own (only barcodes); bulk actions only delete; the only other writer is the fixed online-shop delivery-fee product (`SYS-DELIVERY-FEE`).
  - Import (`POST /products/bulk-upsert`): SKU stays the matching key (id -> SKU -> barcode). A row matched to a product with another SKU never renames it (`skuKept` count in the answer; preview shows "SKU ในไฟล์ … ไม่ถูกใช้ (คงรหัสเดิม …)" as a note, not a change; toast after import). New product: the file's SKU is kept when given (re-importing the same / a legacy file must update, not duplicate), otherwise one is generated in the EAN-13 format (replaces `AUTO-…-0001`). Export still has the SKU column; export -> import round trip only updates.
  - Form: "รหัสสินค้า (ระบบ)" read only (greyed, `readonly`, `tabIndex=-1`) with a copy button on edit; "ระบบสร้างให้อัตโนมัติเมื่อบันทึก" on add; the save payload never carries `sku`.
  - Table: the name column (~1/3) shows only name + barcodes (3 + "+N" with all in the tooltip; long names clamp to 2 lines with the full name as tooltip) and "N ขนาดบรรจุ"; the SKU line is gone (search by SKU still works); every column has a width so cost / prices no longer sit at the far right. Row click, ↑/↓ + Enter, sort headers, price 2–5 toggle, checkbox and the expand chevron unchanged.
  - SKU still shown (read only, unchanged): POS classic product panel + classic cart lines (`ClassicCartPanel`), list-layout search results ("SKU: …"), unit picker (`SelectUnitModal`), inventory page (list, adjust picker, movements, stock card), mobile stock tab, online order detail (staff), PO screens / PO PDF, claims and supplier-return screens/PDFs, claim receipt PDF, reports, dashboard. Not on the picking slip, receipts or the public online shop.
  - Verified: backend tsc + jest 163 (new `product-sku.spec.ts`) + e2e 89/89 on a fresh DB (new: create ignores a client SKU and generates a unique EAN-13; PATCH with another / blank SKU = 400 and nothing saved, unchanged / absent OK; import never renames (by id / by barcode), keeps file SKU for new rows, generates one otherwise, export -> import round trip only updates; search by full / part SKU in the list page and lookup). Existing e2e/specs no longer rely on client-chosen SKUs (fixed codes for search tests set in the DB as legacy products). Frontend tsc + eslint 0 errors (270 warnings) + vitest 243 (new `product-sku.test.ts`) + next build, Playwright 66/66 on a fresh DB (new `20-product-sku.spec.ts`: table without SKU text, barcodes + "+N" tooltip, pack count, no sideways scroll at 1366x768 / 1920x1080 / 1093x614 also with prices 2–5, chevron / checkbox / sort / ↓ + Enter, search by SKU; edit form read-only code skipped by Tab, copy, unchanged after save; add form generates). No migration. Desktop untouched.
- 2026-11-18: UI round 3 (owner): products price levels as columns, collapsible back-office sidebar, back-office table survey. Details + per-page table: `docs/ui-notes.md` "Round 3".
  - Products table: "ราคา 1".."ราคา 5" as own columns chosen by the table's width (`components/products/product-columns.ts`): 1-5 at 1366x768 / 1920x1080 / 1093x614 with the sidebar collapsed, 1-3 at 1093x614 with it open (+ "แสดงราคา 4–5" switch only then); headers carry the shop's level names (online shop `levelNames`, via `GET /online-shop/level-coverage`) and sort; quantity + unit in one column; category column only on wide tables (chip under the name otherwise); cost only with VIEW_COST; compact cells. Row keys / sort / selection / chevron / barcodes / pack count / search / filters / paging kept. Old "แสดงราคา 2–5" removed.
  - Sidebar: button + Ctrl+B fold the menu into a 64 px icon rail (POS launcher, F3 search, one icon per group with a keyboard flyout, online orders badge, user / logout), remembered per device (`purim_sidebar_collapsed`), content takes the freed width; mobile drawer unchanged.
  - Tables: one shared density (`ui/table`, `.tbl` for plain tables), the table box is a size container with `data-mid` / `data-narrow` hide / wrap and `data-act-label` (icon-only actions) rules, `ui/table-cells` helpers; document numbers / dates / money on one line, names clamped with a minimum width, action buttons side by side on orders, debts, PO, payables, supplier returns, claims (new product column), claim stock, inventory, customers, suppliers, shifts, reports; payables / claim stock / shifts no longer scroll sideways at 1366x768. Finance range buttons 8 px apart.
  - Verified: frontend tsc + eslint 0 errors (270 warnings) + vitest 248 (new `product-columns.test.ts`) + next build, Playwright 71/71 on a fresh DB (new `21-table-layout.spec.ts`: price columns 1-5 / 1-3 at the 3 sizes in both sidebar states, level-name subtitles, price sort, keyboard + chevron; sidebar button / Ctrl+B / reload / rail by Tab / flyout Enter-↓-Escape / phone drawer; 24 table pages without sideways scroll and with 8 / 16 px spacing at 3 sizes in both sidebar states; `13-keyboard-layout` and `20-product-sku` follow the price columns). Screenshots before / after with seeded realistic data in the session scratchpad `ui-round3/`. Backend and desktop untouched.
- 2026-11-18: UI round 4 (owner): products row, payables bills table, document number standard, list dates. Details: `docs/ui-notes.md` "Round 4", numbers: `docs/document-numbers.md`.
  - Products table: name only (no photo / icon, no barcodes; search by barcode / SKU / pack barcode unchanged), "N ขนาดบรรจุ" link folds the pack rows, category a narrow truncated chip column (104 / 128 px) from 1000 px tables (chip under the name below), quantity + unit on one line with numbers and units in straight columns in both sidebar states.
  - Payables bills: เลขที่เอกสาร / วันที่ / บริษัท / ยอดเอกสาร with a paid progress bar (unpaid / partial / paid / "รอรับของ" colours, "จ่ายแล้ว ฿x / ค้าง ฿y", breakdown tooltip); one keyboard "⋯" menu per row (`components/common/RowActionsMenu.tsx`: details, pay, supplier bill number, PO PDF (new), last voucher, rollback..., cancel bill... with the same conditions / confirmations); row click / Enter = details (new facts box with what left the table). Vouchers tab: ⋯ menu + row click opens the voucher.
  - Document numbers `<PP><YYMM>-<NNNN>`, 2-letter prefixes, Christian-era YYMM, monthly 4-digit counter: IN (sales bill / receipt / tax invoice), CN (sales return), RC (debt receipt), PO, PV, SR (supplier return / credit note), CL (claim), SH (shift), EX (expense), WB (online order). Counter table `document_counters` (migration `20261204000000_document_counters`, upsert row lock per type + month inside the creating transaction). Bill numbers are server-only (also offline sales on sync, in the sale's month; a terminal's number is ignored); offline slips show `OFFLINE-<8 chars of clientOrderId>`, which the F3 search still finds. Old numbers kept and searchable.
  - Dates: shared `listDate` / `listDateTime` (`shared/src/thai-date.ts`, "18 พ.ย. 69"); tables / lists / mobile without time; time kept on orders, online orders, POS bill history, dashboard recent bills, held bills, document search, backups, shifts, detail views, receipts / slips; A4 PO date only.
  - Verified: backend tsc + jest 163 + e2e 94/94 on a fresh DB (new: every type's format, 12 parallel sales unique + consecutive + counter, monthly reset + rollback gives the number back, offline sync (sale month, ignored client number, same number on retry, provisional reference search), old ORD- numbers searchable), fresh-DB migration diff empty, frontend tsc + eslint 0 errors (268 warnings) + vitest 257 (new `thai-date.test.ts`, `doc-number.test.ts`) + next build, Playwright 74/74 on a fresh DB (new `22-round4.spec.ts`; `20-product-sku` round 4 row checks in both sidebar states + barcode search). Desktop untouched.
- 2026-11-19: Product names (owner option ข): ชื่อร้าน + ชื่อผู้ผลิต, supplier product name / code per supplier row, searched everywhere, "ใช้ชื่อร้าน / ใช้ชื่อผู้ผลิต" on supplier documents. Details, rules and the invoice-matching plan: `docs/product-names.md`.
  - Migration `20261205000000_product_names`: `products.manufacturer_name` (200), `product_suppliers.supplier_product_name` (200), `supplier_sku` now VARCHAR(100) (trimmed; an old "หมายเหตุ" longer than 100 moves to the supplier product name), `purchase_orders.doc_name_mode` / `supplier_return_notes.doc_name_mode` (SHOP / SUPPLIER, existing = SHOP), `store_settings.supplier_doc_name_mode`; pg_trgm GIN indexes on the three new name / code columns (skipped without pg_trgm). Rules shared by backend and frontend: `shared/src/product-names.ts`.
  - Product form: "ชื่อผู้ผลิต" under the name; each supplier row has "ชื่อสินค้าของผู้ขาย" + "รหัสสินค้าของผู้ขาย" (was "หมายเหตุ"). Excel template / export / import: column "ชื่อผู้ผลิต" (blank = unchanged); supplier names / codes are not in the file (the import has no supplier columns). SKU rules unchanged.
  - Search: POS (both layouts), products, inventory, PO item picker + supplier catalogue, supplier returns, claim replacement search, mobile /m and `GET /products?search=` also match the manufacturer name and supplier names / codes; results keep the shop name with a small "ผู้ผลิต: … / ชื่อผู้ขาย: … / รหัสผู้ขาย: …" line.
  - Documents: default in ตั้งค่า > สินค้าและสต็อก; per document on PO create / detail / GRN / A4 PDF and supplier return create / A4 (`PATCH /purchase-orders/:id/doc-name-mode`, `PATCH /supplier-returns/:id/doc-name-mode`), stored on the document. SUPPLIER mode per line: that supplier's product name / code → manufacturer name → shop name; the A4 PO adds a "รหัสผู้ขาย" column when a line has a code. Lines come resolved from the server (`docName` / `docCode`), also in payables bills and the F3 search. Receipts, slips, online shop, picking slips and reports keep the shop name.
  - Invoice matching groundwork (no OCR): `GET /purchase-orders/match-line?supplierId=&text=&poId=` ranks the supplier's products (or the PO's lines) by supplier-code exact match, then SKU / barcode, then pg_trgm name similarity (JS fallback without pg_trgm).
  - PO create screen: the search scope radio no longer repeats the supplier name (a long name squeezed the item search box).
  - Verified: backend tsc + jest 173 + e2e 100/100 on a fresh DB (new block: fields on create / edit, limits, import + round trip, searches, PO / return name mode stored / switched / reprinted / receive / F3, matching helper), fresh-DB migration diff empty, frontend tsc + eslint 0 errors (268 warnings) + vitest 266 + next build, Playwright 78/78 on a fresh DB (new `23-product-names.spec.ts`: form fields + keyboard, POS search by manufacturer name / supplier code, PO in supplier-name mode on screen + A4, switching, reprint, settings default, no sideways scroll at 3 sizes in both sidebar states). Desktop untouched.
- 2026-11-19: Products: delete / disable fixed (owner: a never-sold product could not be deleted, no disable button). Details: `docs/product-delete.md`.
  - Cause: `DELETE /products/:id` refused any product with a stock batch; the opening stock adjustment creates one (and `stock_batches` has no cascade). Product suppliers, packs etc. were never the problem.
  - Delete now allowed while no business document names the product (sale / return / online order / PO / goods receipt / supplier return / claim / claim stock / warranty / bundle component); removes its stock batches and own data in one transaction, needs `?confirmStock=1` when stock is on hand, writes `PRODUCT_DELETE` (+ `STOCK_PRODUCT_DELETE` movement), POS drops it through the delta sync; movement history kept. Otherwise 409 `PRODUCT_IN_USE` with the documents counted ("บิลขาย 3 ใบ, ใบสั่งซื้อ 1 ใบ"). New: `GET /products/:id/delete-check`, `POST /products/delete-check`, `POST /products/bulk-delete`, `POST /products/set-active` (MANAGE_INVENTORY), `GET /products/page?status=active|inactive|all` (+ `meta.inactiveCount`). Shared texts `shared/src/product-delete.ts`.
  - Disabled products (`is_active`, no migration) leave the POS (grid, search, scanner hint) and the pickers (PO, adjust stock, claim replacement, supplier return, bundle items), the online shop / lookup / checkout already refused them; they stay in documents and reports; the delta sync carries `isActive`.
  - Products page: "⋯" row menu replaces the pencil (แก้ไข, สต็อกการ์ด, ปรับสต็อก, สร้างสินค้าคล้ายกัน, ปิด/เปิดใช้งาน, ลบสินค้า), refusal dialog offers ปิดการใช้งาน, status filter ใช้งาน / ปิดใช้งาน / ทั้งหมด on the summary line, greyed row + chip, bulk bar: เปิดใช้งาน / ปิดการใช้งาน / ลบรายการที่เลือก (deletes the allowed ones, lists the rest, offers to disable them). Inventory page opens a product's stock card / adjust dialog from `?product=&open=`.
  - Verified: backend tsc + jest 176 (new `product-delete.spec.ts`) + e2e 104/104 on a fresh DB (new block: never-sold product with opening stock + supplier + barcode + pack + wholesale deleted with its rows gone, stock confirm, audit + movement, delta sync `deleted`; sold product / PO line / bundle component refused with the documents; disable / enable in the delta sync, page status filter, lookup, checkout; bulk mixed + disable the blocked), no migration, frontend tsc + eslint 0 errors (268 warnings) + vitest 266 + next build, Playwright 82/82 on a fresh DB (new `24-product-delete.spec.ts`: ⋯ menu by keyboard, edit / duplicate / stock card from it, delete with "ยังมีสต็อก 24 ชิ้น มูลค่าทุน ฿288", refusal offering ปิดการใช้งาน, status filter + greyed row + chip, no sideways scroll / 8 px at 3 sizes in both sidebar states, POS search hides / shows; 07 / 12 / 13 / 20 / 23 use the ⋯ menu instead of the pencil). Desktop untouched.

- 2026-11-19: Back office without the POS catalogue / customer list / offline cache (perf round 2 "Task 8", owner's low-RAM back-office laptop over Tailscale; details + numbers in `docs/perf-notes.md`).
  - `frontend/src/lib/pos-data-policy.ts`: `posDataPlan` = keep the product catalogue (product store + IndexedDB offline copy) and the customer list on /pos, on a selling device (every screen), or while a screen that needs the whole list is open (`usePosDataDemand`: PO page, inventory adjust dialog, claim modal, supplier-return create dialog, online-order product picker); never on /m. ClientDbSync's 15 s tick and realtime refresh follow it and release both lists 1.5 s after the plan drops them (`useProductStore.release()`, `releaseCustomers()`; epoch guard so a running load cannot refill them).
  - Selling device (`decideSellingDevice`): per-device setting in Settings > เครื่องพิมพ์และลิ้นชัก "เครื่องนี้ใช้ขายหน้าร้าน (เก็บข้อมูลไว้ใช้ตอนออฟไลน์)" (อัตโนมัติ / ใช้ขาย / ไม่ใช้ขาย; localStorage `purim_selling_device`). Automatic: desktop app that opened the POS -> on; a browser that completed a bill here (`purim_sold_here`) or has offline bills waiting -> on; any other browser -> off (opening /pos is not enough: login always lands there).
  - Orders page A4 reprint reads the customer with GET /customers/:id (`ensureCustomer`) when the list is not in memory; edit / repeat bill and online-order "open in POS" load the catalogue on click; after-save refreshes only refresh lists that are in memory (`refreshIfLoaded`, `refreshCustomersIfLoaded`). Reports page reloads after a realtime data change or once a minute (was a full recompute every 15 s); outbox status no longer re-renders every 3 s; one /categories per tick.
  - perf_t10 (10k products, 5k customers, 100k bills), Chromium after GC: back-office screens 24-28 MB -> 12-15 MB JS heap, 37 -> 25 requests/min, no catalogue / customer downloads (430 kB per open -> ~60 kB); POS unchanged (23.7 MB, full + delta loads, scan, offline); selling device unchanged on back-office screens and returns to the POS in 0.1 s (back-office device: 1.5 s, catalogue loaded again).
  - Verified: frontend tsc, eslint 0 errors, vitest 279 (new `pos-data-policy.test.ts` 11, product / customer release), next build, Playwright 85/85 on a fresh DB (new `25-pos-data`: back-office browser makes no catalogue / customer requests for 60 s on /products, back office -> POS -> back office, selling device keeps syncing on /products and sells offline then syncs). Backend, shared and desktop untouched.

- 2026-11-20: Start screen, monitor back, dashboard credit card, back-office debt payment into a cashier shift (owner round; details + decisions in `docs/round-start-dashboard.md`).
  - Start screen `/start` ("หน้าขาย (POS)" / "หลังบ้าน", keys 1 / 2, ←/→ + Enter, shop / user / version / ออกจากระบบ) after login, after the password change, at `/` and when the desktop app opens (`desktop/start-url.js`: auto-connect and "เชื่อมต่อ" -> `/start`, F1 -> `/pos`, F2 -> `/start?go=backoffice`, menu "หน้าเริ่มต้น"). POS-only cashier (POS_SELL [+POS_DISCOUNT]) and users without POS go straight to their only option; an offline selling device goes straight to the POS (no server call before rendering; service worker redirects a failed `/start` to the cached POS shell); the "ใช้ขายหน้าร้าน" setting only pre-selects a button. Back-office target `firstBackOfficePage` = the POS "เมนูหลัก" home, else the first allowed page (settings first).
  - `/monitor` back button -> back office (dashboard / first allowed page) instead of the POS.
  - Dashboard: bottom shortcut row removed (repeated the credit and low-stock figures); credit-customer card from `GET /debts/credit-summary` (customers / bills owing, total, overdue) opens a list (`GET /debts/owing-customers`: phone, owed, bills, oldest bill, overdue, links to `/debts?customerId=…&status=unpaid`). `debtStats()` is the one rule for the debts page cards and the dashboard. Debts page accepts `?status=`.
  - Debt payments: migration `20261206000000_debt_payment_shift` (`debt_payments.shift_id`, backfilled). `POST /debts/:id/pay` takes `shiftId` (any OPEN shift; others' shifts / `noShift` need ADMIN, MANAGER, MANAGE_DEBTS or ALL) or `noShift: true`; into a shift = same drawer movement / ledger as a POS receipt (cash counts in expected cash, QR / transfer in `debtCollectionQrTransfer`, now counted by `shift_id`); no shift = ledger into the safe (cash) or the chosen bank, no shift effect; closed shift -> 409 `SHIFT_NOT_OPEN`, the dialog reloads and asks to pick again. `GET /debts/open-shifts`. Debts page receive dialog has the shift picker; POS keeps its current shift (now also for QR / transfer). Receipt / history show "เข้ากะ SH…".

- 2026-11-20: Round-start follow-ups (owner's answers; details + choices in `docs/round-start-dashboard.md`, "Follow-up round").
  - Start chooser always shown, also to a POS-only cashier; an option the user may not open is a disabled button with a lock and "ไม่มีสิทธิ์เข้าหลังบ้าน" / "ไม่มีสิทธิ์ใช้หน้าขาย" (choice: disabled, not hidden). Granting a right signs the user out (existing tokenVersion rule); after logging in again the button is active. Offline selling device still goes straight to the POS.
  - `POST /debts/:id/pay` requires `shiftChoice` (shift id / `'NONE'` / `'POS'`); missing -> 400 `SHIFT_CHOICE_REQUIRED`, nothing written; `noShift` removed. Back-office dialog: no default shift, "ยืนยันรับชำระ" disabled with a hint until a shift or "ไม่เข้ากะแคชเชียร์" is picked; POS sends `'POS'` + its current shift (unchanged). Card button removed from the (shared) debt payment dialog.
  - Dashboard: KPI cards "รายได้สุทธิ" / "คืนเงิน & ยกเลิกบิล" removed (banner repeats), row = ออเดอร์สำเร็จ + ลูกค้าเงินเชื่อ; no + / - / = before banner amounts.
  - Back-office sidebar: page-tall column with a sticky full-window panel (user box pinned at the bottom), accordion (current page's group open, user choices remembered per device in `purim_sidebar_groups`), compact items; whole menu fits 1366x768; shorter windows scroll the menu with a "เลื่อนดูเมนูเพิ่ม" hint and keep the current page in view. Rail mode unchanged.
  - Verified: backend tsc + jest 176 + e2e 112/112 on a fresh DB (new: pay without an explicit shift choice -> 400 SHIFT_CHOICE_REQUIRED for missing / shiftId-only / old noShift / blank / non-string, nothing written; mismatched shift id 400; card 400; existing tests send shiftChoice), frontend tsc + eslint 0 errors (268 warnings) + vitest 289 + next build, Playwright 95/95 on a fresh DB (new `27-round-start2.spec.ts`; `26` POS-only cashier chooser with disabled / granted หลังบ้าน; `13` accordion expectations). No migration (no schema change). Desktop untouched.

- 2026-11-22: Back-office style pass (owner: text size / colour / font / table borders and badges differ per page; no boxes around category and quantity; alignment and edge offsets; stock-card "(100)" with an empty list; enable / disable shows both; rail flyout on hover). Style guide + per-page checklist: `docs/ui-style.md`.
  - One design system: tokens in `globals.css` (type scale text-title 22 / text-section 16 / text-body 14 / text-th 13 / text-sub 12.5, colours fg / muted / subtle / danger / ok / warn / info), `.tbl` table rules outside any CSS layer (header 13 px medium muted on slate-50, body 14 px, 10 px cells, 16 px first / last column = card edge, ~44 px rows, dividers, no zebra), `.page-shell` / `.page-title` / `.page-subtitle`, `.doc-no` (tabular digits, no monospace); `components/ui/status-chip.tsx` (the one chip, status only); `Badge` in the chip shape; buttons / inputs / selects on one scale (ad-hoc sizes, radii, weights removed). Category, quantity, unit, price level, points, payment method, counts are plain text everywhere. Money: `formatCurrency` always 2 decimals (`฿4,798.00`), also the shop and /m `baht`.
  - Stock-card tab: the count was the length of the latest-100 list and the list was empty because the type / date filters started as `'ALL'` but were compared with `'all'` (type filter matched nothing). New `GET /inventory/movements/page?page&limit&q&type&from&productId` (`meta.total` / `meta.allCount`), the tab shows all movements, server paging + filters (also return / claim / delete types), the product stock-card dialog loads that product's own movements (`/inventory/movements?productId=&limit=1000`).
  - Enable / disable: the ⋯ menu already showed one; the bulk bar now shows ปิด only when all selected are active, เปิด only when all are inactive, both when mixed (`components/products/bulk-active.ts`).
  - Collapsed sidebar rail: hovering a group icon opens its flyout after 100 ms, it closes 250 ms after the pointer left icon + flyout; a click pins it; Enter / ↑↓ / Escape unchanged; group icons have no tooltip (the flyout heading is the title).
  - Verified (HEAD c20842e): backend tsc + jest 176 (stock warning money `฿288.00`) + e2e 113/113 on a fresh DB (new block: paged stock card total / allCount / pages / search / type / from / product / injection / literal % / cashier 403); frontend tsc + eslint 0 errors (99 warnings, unused imports removed from touched files) + vitest 293 (new `bulk-active.test.ts`) + next build; Playwright 100/100 on a fresh DB (new `28-style-pass.spec.ts`: computed header / body styles + 16 px edges + page title on 12 sampled pages, plain category / qty + 2-decimal prices, stock-card count = list + filters, ⋯ menu / bulk bar enable-disable, rail hover flyout with delays + click pin + keyboard; tests follow the 2-decimal money rule). No migration. Desktop untouched. Before / after screenshots (54 + 54, 1366x768 + 1920x1080, seeded long Thai names, 20 categories, prices 1-5, 27 inactive products, 260 movements) in the session scratchpad `style-pass/`.

- 2026-11-23: POS prices follow the member / bill price level + start-of-bill customer / price choice (owner bug + feature; findings, root causes, decisions in `docs/pos-price-level.md`).
  - Root cause: the POS never priced by level (cart took the unit's ราคา 1, the roll-up re-priced every line from ราคา 1, choosing a member stored no level and re-priced nothing); catalogue unit prices were wrong when ราคา 1 was empty (0 / pack = base price); checkout only checked against the lowest of ALL levels (walk-in at ราคา 3 by anyone, unpriced product at 0); the level could not survive a reload offline (customer list in memory only). Profile field names, customer sync / paged API, the light catalogue and the start chooser were checked and are fine.
  - One rule in `shared/src/price-level.ts` for the POS cart, checkout validation and the LINE shop: level L -> ราคา L, else ราคา 1, else first of ราคา 2-5, never 0; packs: own level price else base level x size (derived price capped at the pack's ราคา 1). A typed level price above retail is now used as typed (old shop cap removed).
  - Cart: bill `priceLevel` / `levelChosen` persisted and kept in held bills, per-line `levelPrices` + charged level (re-prices offline), re-price on member pick / change / clear, walk-in level, member level changed on the server; manual price and agreed online-order prices untouched. Every add goes through `lib/pos/pos-add.ts addToCart`: unpriced product -> "สินค้านี้ยังไม่ได้ตั้งราคา" (shared ask dialog, not added; "ใส่ราคาเอง" for users with the discount right). Indicator "ราคา: ส่ง" next to the member, "ราคา: ปลีก" on a line that falls back, "ราคาที่แก้เอง" on manual lines; product cards / unit picker show the bill-level price; receipts (slip + A4) and the orders detail show the level.
  - Checkout: expected price at the bill level (member's own level from the DB; walk-in `priceLevel` 1-5 from the payload), lowered by a wholesale step / agreed online price; below it or unpriced -> existing discount-right / approval path (BELOW_PRICE_FLOOR), 0 for an unpriced product refused; higher prices accepted; service lines not checked. Migration `20261207000000_pos_price_level`: `orders.price_level`, `store_settings.pos_ask_customer_at_start`, `store_settings.walk_in_level_needs_discount`. GET /settings also returns `levelNames` + `usedLevels` (offline mirror for the POS).
  - Feature: ตั้งค่า > การขายและใบเสร็จ "เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง" (default off): the first item of a new bill opens a keyboard dialog (member search with ↑/↓ + Enter; Enter on an empty search / Esc = ลูกค้าทั่วไป · ราคาปลีก; Alt+1..5 / big buttons per level the shop uses, shop level names); the scanned item(s) wait and go in after the choice. Always: walk-in level select on the cart and walk-in level buttons in the member window (Ctrl+M). Decision: every cashier may pick a walk-in level by default; setting "ขายราคาส่ง (ราคา 2-5) ให้ลูกค้าทั่วไป ต้องมีสิทธิ์ให้ส่วนลด" (default off) limits it (and giving members ราคา 2-5) to POS_DISCOUNT / managers, checked by the server too.
  - Fixed on the way: online-order lines were re-priced to ราคา 1 when another item was added; stray "0" in the list-layout member bar.
  - Verified (2026-11-24, after a container restart): backend tsc + jest 186 (new `shared/test/price-level.spec.ts`, `price-floor.spec.ts` -> expected price at the bill level, checkout-guards priceLevel) + e2e 118/118 on a fresh DB (new block: member level 2 / 3 incl. packs, walk-in level stored on the order, old client without a level = ราคา 1, walk-in setting + member level permission, unpriced product 0 refused / manual price with approval accepted / owner direct, settings flags + level names); fresh-DB `migrate deploy` vs schema = empty diff; frontend tsc + eslint 0 errors (99 warnings, same as before) + vitest 314 (new `cart-price-level.test.ts` 12) + next build; Playwright 116/116 on a fresh DB (new `29-pos-price-level.spec.ts` 16: reproduction paths (a)-(j) - all 10 fail on 421fea7 with wrong prices, log in docs - plus indicator, walk-in level, 0-price popup for cashier / manager, start-of-bill dialog on/off by keyboard, setting, list layout; no horizontal scroll at 1366x768 / 1920x1080 / 1093x614). Desktop untouched. Before / after screenshots in the session scratchpad `pos-level/before`, `pos-level/after`.

- 2026-11-24: POS keys + live data (owner: desktop F2 jumped to the back office; the POS did not pick up back-office edits). Details, measurements, root causes in `docs/pos-keys-refresh.md`.
  - F2 cause: the start-chooser round registered F1 / F2 as Electron **global** shortcuts and menu accelerators (fire before the page; global = also taken from every other program); the products accelerator Ctrl+Shift+P was the POS held-bills key. Now `desktop/menu-shortcuts.js`: menu accelerators only, no globalShortcut; Ctrl+Shift+H start, Ctrl+Shift+1 POS, Ctrl+Shift+2 back office, Ctrl+Shift+3 products, Ctrl+Shift+I inventory, Ctrl+Shift+R reports, Ctrl+Shift+S server, Ctrl+R reload, F11 fullscreen; F1-F10 / F12 belong to the page. `menu-shortcuts.test.js` (no F-key but F11, Ctrl+Shift+ rule, no page shortcut, main.js uses the map only). **Needs a new desktop client release** (old clients keep the global F2).
  - Live data cause: cart lines kept the price they were scanned at (catalogue deltas reached the POS in 0.4-2 s, but nothing re-priced the open bill); settings were poll-only (realtime `settings` ignored, level names never announced) -> up to 15 s; open bill kept a renamed member's old name. Fixed: catalogue change re-prices catalogue-priced lines (not manual / online-order / edited bill / held bills; never while the payment dialog is open) with "ราคาอัปเดต ฿x → ฿y" on the line + toast; `settings` event re-reads settings, `online_shop_config` announces `settings`, GET /settings `settingsVersion`; member name follows.
  - F5 in the POS = รีเฟรชข้อมูล (full catalogue, customers, settings, shift; unsent bills pushed first; cart / held bills / outbox kept; offline -> message, cache kept; works with a dialog open); button with F5 chip + last sync time in the touch status line / list action bar. Back office: F5 = browser reload; desktop app reloads non-POS pages on F5. README / client guide shortcut tables.
  - Verified: backend tsc + jest 186 + e2e 125/125 on a fresh DB (new block "POS live data", 7: ราคา 1-5, pack prices, name, manufacturer, barcode add / change, category, active, stock, new / deleted product -> product_changes row + next delta; member level / name -> customer_changes + customer delta; VAT / receipt options / level names -> realtime `settings` + new settingsVersion); no schema change (no migration); frontend tsc + eslint 0 errors (99 warnings) + vitest 320 (new `cart-catalogue-refresh.test.ts` 6) + next build; Playwright 120/120 on a fresh DB (new `30-live-refresh` 4; one earlier full run had a single timing flake in 29 "start-of-bill dialog" Alt+2, passed 2x alone and in the re-run); desktop npm test 13 (new `menu-shortcuts.test.js` 6) + node --check, menu built in Electron under xvfb.

- 2026-11-25: Round B (owner items 4, 6, 8, 10 + style leftovers; item 9 checked) and release v1.5.11 prepared (not tagged). Verified. Details, decisions and owner steps in `docs/round-b.md`; Thai release notes `docs/release-notes/v1.5.11.md`.
  - **SKU** typed by the user on create / edit ("รหัสสินค้า", blank = generated EAN-13 "200…"); unique vs every SKU, barcode and pack barcode; import renames only rows matched by the system id. Replaces the 2026-11-18 "permanent system ID" rule.
  - **Exports**: every data export (products Excel, 6 report tabs Excel / CSV, P&L CSV) needs an ADMIN / MANAGER PIN every time, enforced by the server (`backend/src/exports`: single-use approval in `approval_requests` type DATA_EXPORT, 2 min, bound to user + kind + filters; header `x-export-approval`; `audit_logs` DATA_EXPORT with approver, filters, row count). Product export filter dialog (categories, stock, status, supplier) applied by the server.
  - **Dashboard**: `GET /dashboard/obligations` (creditors = payables page rule, upcoming recurring expenses + supplier bills within `store_settings.dashboard_due_days` (default 7) + overdue); panels ลูกหนี้เกินกำหนด / เจ้าหนี้ / ค่าใช้จ่ายใกล้ถึงกำหนด with links.
  - **LINE staff group**: webhook `POST /api/public/line/webhook` (only extra public path; X-Line-Signature with the channel secret), group capture, settings card (secret, groups, test message, back-office link), alert on a new online order + reminder every 10 min while NEW and unclaimed (max 6), DB schedule (`online_orders.staff_alert_*`), quota check, log `online_order_line_logs` shown on the order. Owner steps: guide "ขั้นที่ 7".
  - Leftovers: PO status in Thai, stock card without "-:", stat tiles from tokens (`.stat-tile*`), shifts table fits 1093 px.
  - Migration `20261208000000_round_b` (additive). Release: version comes from the tag; `desktop/package.json` 1.5.11; `release.yml` publishes `docs/release-notes/<tag>.md`. **Client PCs must install the new desktop client.**
  - Verified: backend tsc + jest 187 + e2e 133/133 on a fresh DB (new blocks: SKU typed / unique / import rename, exports PIN + filters + audit + expiry + reports + P&L, dashboard obligations = payables card, LINE webhook signature / tunnel path / group pick / alert + 6 reminders with a fake clock + restart / claim stop / quota / no group); fresh-DB `migrate deploy` + `migrate diff` empty; migration applied on a copy of an older DB with data; frontend tsc + eslint 0 errors (99 warnings) + vitest 321 + next build; Playwright 123/123 on a fresh DB (new `31-round-b` 3; 04 / 08 / 20 / 27 updated); desktop npm test 13 + node --check. LINE API mocked everywhere (e2e backend `LINE_API_BASE` = local mock). Screenshots before (d46dc72) / after at 1366x768, 1920x1080, 1093x614 (deviceScaleFactor 2) in the session scratchpad `round-b-final/`; no horizontal scroll after (shifts page had 38 px before).

- 2026-11-25: POS keyboard + scanner (owner bugs: claim PIN pad mouse-only; POS not back on standby after a payment, scans lost / typed into other fields; Enter did not submit POS dialogs). Details, root causes, decisions, dialog table in `docs/pos-keyboard-scan.md`.
  - One PIN pad (`components/common/PinPad.tsx`, key map `lib/keyboard/pad-keys.ts`: digits by physical key so the main row works in the Thai layout, numpad, Backspace, Delete, Enter, Esc, focus on open) for the manager approval (payment / claim / cash drawer) and the export PIN; the numpad popup uses the same key map.
  - Global scanner detector on the POS page only (`lib/pos/scan-burst.ts`: >= 4 chars <= 35 ms apart + Enter / Tab <= 60 ms): wherever the focus is, the code goes to the add-to-cart flow, the field / numpad / PIN pad gets its previous value back and the scanner's Enter submits nothing; payment dialog open -> nothing added, notice "ปิดหน้ารับเงินก่อนสแกนสินค้า"; the hidden scan box keeps its own handling; older "nothing focused, no dialog" rule kept.
  - Standby: the payment dialog closes onto the scan box; the browser receipt print frame no longer keeps the focus; numpad digits no longer leak into the scan box; the scan box drops stray keys on blur.
  - Enter = primary action in the POS dialogs (`lib/keyboard/enter-submit.ts`: not during IME, not on auto-repeat, no double submit, textarea Ctrl+Enter, buttons keep their own Enter).
  - Verified: backend tsc + jest 187 + e2e 133/133 on a fresh DB; frontend tsc + eslint 0 errors (99 warnings) + vitest 343 (new scan-burst / pad-keys / pin-pad) + next build; Playwright 129/129 on a fresh DB (new `32-pos-keyboard-scan` 6; `29` member search typed at human speed); desktop npm test 13 + node --check. No migration, no backend change. Desktop untouched (no new client needed).

- 2026-11-25: Numpads by keyboard, product form stock + priority layout, bank logos (owner round). Details, root cause, decisions in `docs/product-form-bank-logos.md`.
  - Numpads: Base UI gave the first button the initial focus and overruled autoFocus, so typed digits went nowhere until the amount was clicked. Central fix (`lib/keyboard/pad-field.ts`): dialogs focus their `data-pad-field`; one document listener sends digits / . / Backspace typed outside the topmost dialog's fields into its pad field (scan-burst aware). Open / close shift, cash count, F9 drawer, F3 item, bill discount, claim qty, points, cash received, split, debt payment.
  - Product form: top = name, cost, prices 1-5 (shop level names), barcode, SKU, stock (Tab order, name focused, Enter = save); the rest in folding "ข้อมูลเพิ่มเติม" sections. Stock: `stockQuantity` / `expectedStock` on POST / PATCH `/products` -> `InventoryService.adjustStock` in the same transaction (opening stock / "ปรับจากหน้าแก้ไขสินค้า"), MANAGE_INVENTORY, 409 `STOCK_CHANGED` when the stock moved meanwhile.
  - Bank logos: `shared/src/thai-banks.ts` (banks, badge colours, logo check), migration `20261209000000_bank_logos` (`bank_accounts.bank_code`, `logo_url`, additive), `BankLogo` badge / own logo (PNG / JPEG / WebP redrawn to 128 px, SVG refused) in settings, POS transfer (explicit account choice with 1-9 / arrows + Enter when several) and the bill detail.

- 2026-11-25: Product cost shown in tables + POS search Enter with packs (owner).
  - Cost: the products and inventory tables (and the inventory adjust dialog) show the cost typed in the product form (`costPrice`, when > 0; 0 = not entered -> the stock cost); the FIFO cost of the stock on hand is a small second line "สต็อก ฿x" when it differs (`frontend/src/lib/product-cost.ts`). Pack rows = shown cost x pack size. Cost sort `COALESCE(NULLIF(cost_price,0), avg_cost, 0)`. Stock value (มูลค่าสต็อก), profit and COGS stay on the FIFO stock cost. Export already used `costPrice`. Inventory table: stock line wraps when tight, name column min 144 px below xl (1093x614 had a 17 px sideways scroll before).
  - POS search root cause (list layout): the highlighted row was never reset when the search text changed, so the next search started on the old row and the arrows landed on another item (often the first, by wrap-around); every row's default-unit pill looked like the chosen unit; an exact code match beat an arrow choice. Fixed: reset on new text / add / Escape, indexes clamped, once arrows were used Enter adds exactly the highlighted row + unit, only that row has the strong pill. Card layout: ←/→ go through a card's in-stock units, then to the next card. Without arrows Enter is unchanged (exact code = scan, else first result).
  - Verified: backend tsc + jest 190 + e2e 139/139 (fresh DB); frontend tsc + eslint 0 errors + vitest 351 + next build; Playwright full suite on fresh DBs (new `36-product-cost-display`, `37-pos-pack-arrows`).
