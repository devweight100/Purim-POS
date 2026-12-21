# Round 1: Dashboard Clarity Redesign & Reports Tabs 1–6 Completion

Owner round 2026-12-13 (`main`).

## Context & Owner Decisions
1. **Phased rounds ("ทำเป็นรอบโอเค")**:
   - **Round 1 (this round)**: Redesign `/dashboard` for instant comprehension (clear summary numbers + meaningful above-the-fold charts) and upgrade all 6 existing `/reports/*` tabs (`sales`, `bestsellers`, `inventory`, `payments`, `customers`, `purchases`).
   - **Round 2 (planned next)**: Operational & loss-prevention reports (staff/cashier performance & void/discount summary, returns/voids audit, reorder suggestions by supplier, online vs walk-in channel breakdown).
   - **Round 3 (planned later)**: Growth & expiry reports (expiring FIFO batches, promotion/price-level effectiveness, loyalty points movement).
2. **No formal tax submission reports ("ไม่ได้ส่งรายงานภาษีเลย")**:
   - Tax filing / accounting tax reports are permanently excluded from the roadmap. Existing operational VAT summary cards inside Tab 1 remain untouched for internal shop reference only.
3. **No schema migration & no `desktop/` client changes**:
   - All data required for Round 1 already exists in PostgreSQL (`bank_accounts`, `payments.bank_account_id`, `money_transactions`, `shifts`, `product_suppliers`, `purchase_orders`, `categories`). Server update only; client PCs do not need a desktop installer update.

---

## 1. Dashboard Redesign (`/dashboard` + `GET /api/reports/dashboard`)

### Root problems fixed
- Previously, the top of `/dashboard` showed a dense 4-column accounting equation (`Gross − Refunds = Net → Profit`) followed by action cards, pushing charts below the fold.
- On the default `"วันนี้"` view (`spanDays === 1`), the `AreaChart` plotted a single day bucket (1 dot), making the primary chart unreadable on the default view.
- `GET /api/reports/dashboard` did not mask cost/profit fields (`cogs`, `grossProfit`, `stockCostValue`, `topProducts.cost`) for users who hold `VIEW_REPORTS` without `VIEW_COST`.

### What changed
- **3 Hero Summary Cards** at the top (`data-testid="flow-amount"` preserved, no `+฿`/`-฿` prefixes):
  1. **รายได้สุทธิ** (Net Revenue after returns, with `% เทียบเมื่อวาน / ช่วงก่อนหน้า` `DeltaPill`, gross sales subtext, and link to `/reports/sales`).
  2. **กำไรขั้นต้น** (Gross Profit `netSales - cogs` + margin % and COGS subtext, with `%` comparison vs `previous.grossProfit`; automatically switches to **ยอดขายรวมก่อนหัก** when `!canViewCost`).
  3. **ยอดคืนเงินและยกเลิก** (Combined voided bills + partial returns + cash claim refunds with counts breakdown).
- **Primary Charts Above the Fold** (`lg:grid-cols-12`):
  - **Smart Sales `BarChart` (8 cols)**: On `"วันนี้"`, renders **hourly** Bangkok bars (`07:00`–`21:00`, auto-expanding if earlier/later sales exist) from `dash.hourly` and highlights the peak sales hour. On `"7 วันล่าสุด"` / `"30 วัน"` / `"เดือนนี้"` / `"ทั้งหมด"`, renders daily or monthly Bangkok bars from `dash.timeline` with average-per-day/month badge. Uses blue `#2563eb` (`--primary` back-office palette, zero indigo `#4f46e5`/`#6366f1`) and rose `#f43f5e` for refunds/voids.
  - **Payment Channels Donut + Progress Breakdown (4 cols)**: Donut chart with center net total + horizontal share bars and amounts for Cash, QR/Transfer, Credit (unpaid), Card, and Other.
- **2 Equal Action Cards (`kpi-cards`)**:
  - **ออเดอร์สำเร็จ** (`completedCount` bills, `%` delta pill, units sold net, average basket, link to `/orders`).
  - **ลูกค้าเงินเชื่อ (`credit-card`)**: keyboard-accessible (`role="button"`, `tabIndex={0}`, Enter/Space opens `CreditCustomersDialog`) showing total credit owed, owing customer count, and overdue customer count.
- **Top 5 Best-Selling Products & Customer-First Recent Bills** side-by-side (`lg:grid-cols-12`), **4 clickable Quick Stat Tiles** (`.stat-tile` linking to `/inventory?filter=low`, `/products`, `/customers`, `/reports/inventory`), and **`ObligationPanels`** (`panel-debtors`, `panel-creditors`, `panel-upcoming`).

---

## 2. Reports Tabs 1–6 Upgrades (`/reports/*` + `GET /api/reports/tabs` + `POST /api/exports/report`)

### Root bugs & gaps fixed
1. **Hardcoded `'ทั่วไป'` supplier bug on Tab 3 (`inventory`)**:
   - `report-sql.ts` previously selected `'ทั่วไป'::text AS supplier` instead of resolving the product's supplier.
   - Fixed in `inventoryCte` using the single shared supplier resolution rule `productSupplierCte` from `backend/src/claims/claim-supplier.ts` (preferred active `product_suppliers` entry → latest non-cancelled `purchase_orders` supplier → `'ไม่ระบุผู้จำหน่าย'`).
2. **`VIEW_COST` leakage in `report-sql.ts`**:
   - Previously, `inventoryCte` still computed `avg_cost` from `stock_batches` when `canSeeCost` was `false`, and `salesTabSql` / `bestSellersSql` returned `cogs`, `grossProfit`, and `profitMarginPercent` regardless of `VIEW_COST`.
   - Fixed across `salesTabSql`, `bestSellersSql`, `inventoryCte` / `inventoryTabSql`, `reports.service.ts`, and `ReportsView.tsx` (cost & profit cards/columns/sorts/exports are hidden when `!canViewCost`).
3. **Misleading date-range buttons on Tab 3 (`inventory`)**:
   - Stock valuation is a live point-in-time FIFO snapshot, so clicking `วันนี้` / `7 วัน` / `เดือนนี้` previously did nothing while making it look period-filtered.
   - Replaced the date filter bar on Tab 3 with a clear live-snapshot status banner (`data-testid="inventory-snapshot-banner"`) showing current Bangkok timestamp and FIFO rule explanation.

### Per-tab functional upgrades
- **Tab 1 (`sales`)**:
  - Server-computed `salesPrevious` period-over-period `%` badges (`เทียบช่วงก่อนหน้า`) for net sales, gross profit, and order count.
  - Clicking any date in the daily table drills straight into `/orders?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` (`/orders` now initialises `startDate` & `endDate` from URL query params when provided).
  - Sticky `<tfoot>` totals row summing orders, gross sales, discounts, net sales, COGS, gross profit, and margin %.
- **Tab 2 (`bestsellers`)**:
  - Added server-side `sort=margin` (`% กำไร`) alongside `quantity`, `revenue`, `profit`, exposed as 1-click sort buttons in the UI.
  - Added `categoryId` filter powered by `SearchableSelect` (`reportFilterOptionsSql`, usable with `VIEW_REPORTS` alone).
  - Product rows link to `/inventory?product=<sku>&open=card` (stock card); `<tfoot>` shows `filteredTotals` across all matching rows.
- **Tab 3 (`inventory`)**:
  - Live snapshot banner, real supplier column, `SearchableSelect` filters for both **หมวดหมู่** (`categoryId`) and **ผู้จำหน่าย** (`supplierId`, including `ไม่ระบุผู้จำหน่าย`), supplier name included in `q` search, product drill-down links to `/inventory?product=<sku>&open=card`, and `<tfoot>` `filteredTotals` row.
- **Tab 4 (`payments`)**:
  - Added `paymentDetailsSql` (100% SQL):
    - **Per-Bank Transfer / QR Breakdown (`payments-bank-breakdown`)**: resolves each QR/transfer sale payment, non-cash debt receipt, and transfer refund to its bank account (`payments.bank_account_id` / `order_returns.bank_account_id` → `money_transactions` ledger `BANK` account → default `bank_accounts` fallback) so the owner can reconcile total transfers against each bank statement (`KBank`, `SCB`, etc.).
    - **Per-Shift Cash Reconciliation List (`payments-shift-list`)**: lists shifts in the selected period with shift number, cashier, terminal, opened/closed timestamps, starting float, expected cash, counted cash, discrepancy badge, and link to `/shifts`.
  - Per-bank rows are also included in CSV/Excel exports of Tab 4, and `exports.service.ts` forwards `sort`, `list`, `categoryId`, `supplierId`, and `q`.
- **Tab 5 (`customers`)**:
  - Added 1-click sort buttons (`ยอดซื้อสูงสุด`, `หนี้ค้างมากสุด`, `จำนวนบิล`, `ชื่อ ก-ฮ`), drill-down links from owing customers directly to `/debts?status=unpaid&q=...`, and `<tfoot>` `filteredTotals`.
  - 2026-12-21: "เฉพาะสมาชิก" filter (`list=members`) and a per-member purchase detail opened from the member name (`MemberPurchasesDialog`, `GET /reports/member-purchases`): see `docs/member-purchase-report.md`.
- **Tab 6 (`purchases`)**:
  - Added supplier search box, `<tfoot>` totals row, and direct drill-down links from AP balances to `/payables`, pending POs to `/purchase-orders`, and claim counts to `/claim-inventory`.
- **Print Styling (`globals.css` + `ReportsView.tsx`)**:
  - Added `@media print` rules for `[data-report-print-root]` hiding the sidebar and mobile top bar, plus a clean paper header showing shop name, report title, selected period, and print timestamp.
