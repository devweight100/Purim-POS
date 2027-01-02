# Purim POS — Current Architecture & Codebase Map (Fast Onboarding for AI Agents)

> **สำหรับเจ้าของร้าน:** ไฟล์นี้คือแผนผังโครงสร้างโปรแกรมฉบับสมบูรณ์และกระชับ เพื่อให้ Claude หรือ AI ตัวถัดไปเข้าใจโครงสร้างไฟล์ ฐานข้อมูล หน้าจอ และกติกาทั้งหมดได้ในไม่กี่วินาทีโดยไม่ต้องไล่อ่านโค้ดใหม่ทุกไฟล์
>
> **For Claude / AI Agents:** Read [AGENTS.md](../AGENTS.md) first (non-negotiable shop rules), then read this file to orient yourself instantly, and read only the specific `docs/<feature>.md` for the area you touch. You do **not** need to read all 190+ KB of `PROJECT_STATUS.md` — section 8 below summarizes the latest state up to **2026-12-02**.

---

## 1. System Topology & Pinned Tech Stack

Purim POS is a **LIVE production** retail POS, inventory, purchasing, accounting, and LINE online-shop system running daily in a Thai shop (toys, construction & general goods).

```
[Shop LAN]
  ├── Server PC (Windows Service)
  │     ├── PostgreSQL 16 (single source of truth)
  │     ├── NestJS Backend API (:3001, /api/*)
  │     └── Next.js 16 Web App (:3000, App Router; rewrites /api/* -> :3001)
  │
  ├── Client PCs (1..N cashier / back-office terminals)
  │     └── Electron Desktop Shell (desktop/) -> loads http://<server-ip>:3000
  │           (bridges terminalId, silent ESC/POS 80mm raster printing, Windows/ES-9920 driver printing, cash drawer kick)
  │
  └── Mobile / Tablet (Owner & Staff over Wi-Fi)
        └── Browser PWA (/m mobile summary + responsive back-office)

[Internet — Strictly Isolated]
  ├── Cloudflare Tunnel shop.<domain> -> :3080 shop gateway -> ONLY /shop/* and /api/public/shop/* (+ /api/public/line/webhook)
  │     3-layer isolation: gateway + Next.js proxy.ts + Backend middleware (shared/src/public-exposure.ts)
  └── (opt-in, STAFF_REMOTE_HOST) Cloudflare Access (e-mail OTP) + Tunnel pos.<domain> -> :3090 staff gateway -> full app
        Access JWT (RS256, aud/iss/exp) verified in gateway + proxy.ts + backend middleware (shared/src/cf-access.ts);
        no valid JWT = 403. docs/staff-remote-access.md
```

| Layer | Folder | Stack & Pinned Versions |
|---|---|---|
| Shared Business Rules | `shared/src/` | Pure TypeScript imported by **both** `backend/` and `frontend/` (`@shared/*`) |
| Backend API & DB | `backend/` | NestJS + **Prisma `6.19.3` (PINNED — DO NOT UPGRADE)** + PostgreSQL 16 + Jest |
| Frontend Web App | `frontend/` | **Next.js `16.3.0`** (App Router, Turbopack), React 19, Zustand, Base UI, Tailwind CSS v4, Vitest, Playwright |
| Desktop Client | `desktop/` | Electron (`main.js`, `preload.js`) — **avoid modifying unless required**, because changes require reinstalling on every client PC |
| Windows Installers | `Installer/`, `.github/workflows/release.yml` | GitHub Actions builds 5 release assets when tag `vX.Y.Z` (no dot after `v`) is pushed on `main`; moving the server to a new PC: `Installer/Server/setup/migrate-export.ps1` / `migrate-import.ps1` (docs/server-migration.md) |

---

## 2. `shared/src/` — Single Source of Business Logic ("One Rule, One Place")

Never duplicate these formulas in `backend/src` or `frontend/src/lib`. Always import from `shared/src/` (`@shared/<file>` in frontend, relative `../../../shared/src/<file>` in backend):

| File | Responsibility |
|---|---|
| `money.ts` | Satang-accurate money rounding (`roundSatang` / `round2`) |
| `qty.ts` | Quantity math in hundredths (`toHund`, `fromHund`, `roundQty`, `addQty`, `subQty`, `mulQty`, max 2 decimals, `DECIMAL_QTY_DISABLED`) |
| `bangkok-date.ts` | `Asia/Bangkok` (`UTC+7`) day keys (`bangkokDayKey`, `bangkokDayStart`, `DAY_MS`) — never use UTC or local machine midnight |
| `thai-date.ts` | Thai Buddhist Era (`พ.ศ.`) date/time formatting |
| `price-level.ts` | Selling price resolution for Levels 1–5 (`ราคา 1..5`), walk-in vs member level, and packaging-unit level pricing |
| `pricing.ts` | Line discounts (per unit; `recordedLineDiscount` validates the stored per-unit value, `recordedLineDiscountNote` prints "฿5.00/หน่วย"), bill discounts, wholesale quantity-step tier pricing, VAT (inclusive/exclusive) |
| `po-calc.ts` | Purchase Order line totals, unit factors (`qty × unit_factor`), bill discounts, and purchase VAT |
| `loyalty.ts` | Customer point earning (`member rate > 0 ? member rate : shop rate`) and point redemption math |
| `doc-number.ts` | Document number formats (`IN`, `SH`, `PO`, `PV`, `SR`, `CL`, `OR`, `DN`, `BN`, `DP`, `DA` defect adjust, …) |
| `claim-stock.ts` | Defective (claim) stock adjust rule `claimStockAdjust` (ADD / SUB / SET in base units, never below 0) + preset reasons; server + adjust dialog preview |
| `product-names.ts` | Store name (`name`), manufacturer name (`manufacturerName`), supplier product name/SKU limits & search matching |
| `product-supplier-import.ts` | Supplier + cost + multi-barcode Excel import diffing, barcode splitting (`splitBarcodeList`), and duplicate `(product, supplier)` barcode row merging |
| `product-delete.ts` | Safe product deletion vs disable vs delete-with-replacement rules |
| `member-import.ts` | Customer/member Excel/CSV import normalization & validation |
| `online-shop.ts` | LINE LIFF online shop cart/order rules and public price visibility |
| `shop-catalog.ts` | Online shop grid request/address rules (`view` all / favorites / frequent, paging, search words, `?category=&view=&q=`) |
| `shop-home.ts` | Online shop home page: banner limits and links (`normalizeBannerLink`, `bannerHref`), popular search words (`normalizeShopKeywords`), home sections (`normalizeHomeSections`, `homeCategoryRows`) (docs/online-shop-home.md, docs/online-shop-photos-home-visibility.md) |
| `shop-card-layout.ts` | Online shop product card layout chosen by the owner (`DEFAULT_SHOP_CARD_LAYOUT` = old card, `normalizeShopCardLayout`, font px / photo ratio tables, `shopGridColumns`, `cardShowsQtyStepper`; docs/online-shop-card-layout.md) |
| `public-exposure.ts` | Allowlist of paths permitted through Cloudflare Tunnel (`/shop`, `/api/public/shop/*`, `/api/public/line/webhook`); `classifyRequest` = lan / shop / staff |
| `cf-access.ts` | Staff remote access: Cloudflare Access JWT rules (RS256 via injected verifier, iss/aud/exp/nbf, allowed e-mails), key cache, Thai 403 page |
| `promptpay.ts` | EMVCo PromptPay QR payload + CRC16 generation with locked amount |
| `bill-share.ts` | Bill picture payment choice (COD / TRANSFER / PAID), which QR goes with an account (`billQrKind`), what a closed bill still owes (`closedBillDue`), LINE text (`billShareText`), 12 lines per picture (`billImagePages`), text for the shop group (`billForwardText`); docs/pos-bill-image.md §5-6 |
| `receipt-options.ts` | Receipt & slip header/footer/visibility settings normalization |
| `thai-banks.ts` | Thai bank codes, colours, and bank logo validation |
| `option-sort.ts` | Picker order for data dropdowns (`compareOptions` / `sortOptions` / `sortByName`: date ↑, document number, then numbers → ก-ฮ → A-Z; docs/searchable-pickers.md) |
| `pos-change-screen.ts` | POS change / success screen time (`POS_CHANGE_SCREEN_CHOICES`, default 5 s, 0 = until Enter / Esc; docs/pos-switch-drawer-member-change.md) |

---

## 3. `backend/` — NestJS Modules, Cross-Cutting Infrastructure & SQL Hot Paths

### 3.1 Cross-Cutting Backend Infrastructure
- **Entry & Guards (`src/main.ts`, `src/auth/`)**:
  - Global `/api` prefix, `ValidationPipe({ whitelist: true, transform: true })` (**every new request field MUST be decorated on its DTO or `whitelist: true` strips it!**), `JwtAuthGuard`, `RolesGuard` (`@Roles(...)`, `@RequirePermissions(...)`).
  - Public-tunnel isolation middleware blocks any non-allowlisted route when `cf-ray` / tunnel headers are present; requests for `STAFF_REMOTE_HOST` need a valid Cloudflare Access JWT (`src/remote-access/staff-remote.ts`: verifier + staff gateway `:3090`; sets `req.staffRemote`, remote logins audited `LOGIN_REMOTE`, throttled per Access e-mail).
- **Quantity Serialization (`src/common/qty.ts`)**:
  - Global `QtyResponseInterceptor` walks JSON responses: any Prisma `Decimal` under keys in `QTY_KEYS` (`quantity`, `stock`, `minQuantity`, `lowStockThreshold`, `minStockAlert`, etc.) is converted to a JS `number`; also applies `snapshotName` / `snapshotSku` on historical document lines whose product was replaced (`applyLineSnapshot`).
- **Transactions (`src/prisma/business-transaction.ts`)**:
  - Wraps multi-step writes in `businessTransaction(this.prisma, async (tx) => ...)` with retry/timeout safety.
- **Document Sequences (`src/common/doc-number.ts` + `DocumentCounter` table)**:
  - Atomic `YYMM` server sequences (`IN2612-0001`, `SH2612-0001`, `PO2612-0001`, …). Picking slips / delivery notes NEVER consume a receipt number or deduct stock.
- **Realtime SSE (`src/events/`)**:
  - Broadcasts lightweight invalidation events (`products`, `customers`, `settings`, `online_orders`, `shifts`) to connected POS / back-office clients.

### 3.2 Backend Modules (`backend/src/*`)

| Module | Prefix | Key Files & Notes |
|---|---|---|
| `auth` | `/api/auth` | Login (throttled), forced default-password change, staff CRUD, PIN hashing, `tokenVersion` revocation |
| `approvals` | `/api/approvals` | Manager PIN single-use signed approval tickets (below-cost/floor override, high discount, cash drawer limit, data export) |
| `products` | `/api/products` | `products.service.ts`: `catalogRows` single-SQL JSON builder (`product-catalog.ts`), `sync` (`pg_current_snapshot` + `product_changes` xid delta sync), `page` (server-paged table + stock filters using `COALESCE(min_stock_alert, lowStockThreshold)`), `lookup` (`/m` stock search), `bulkUpsert` (Excel product import), `previewSupplierImport` / `importSuppliers` (`product-supplier-import.ts`), `photosOf` / `replacePhoto` (photo editor, docs/product-photo-edit.md), `replaceAndDelete` (`product-replace.ts`), `cost-visibility.ts` (strips cost fields unless `ADMIN` or `VIEW_COST`) |
| `categories` | `/api/categories` | Product categories CRUD |
| `inventory` | `/api/inventory` | `deductFIFO` (allows negative overdraft batch at product/last cost, never selling price), `adjustStock` (audited `STOCK_ADJUST_*`), `getMovementsPage`, `low-stock`; `bundle-parts.ts` = movements of a bundle act on its parts, `bundle-leftovers` (`docs/bundle-stock.md`) |
| `shifts` | `/api/shifts` | Open/close shift (max 1 open shift per user & per terminal), drawer `cash-movements` (`IN`/`OUT` integrated with `finance/ledger`), `getShiftSummary` & `getShiftHistory` (includes per-bank `transferAccounts` combining POS QR/transfer sales + shift debt collections, plus chronological `cashMovements`) |
| `orders` | `/api/orders` | `checkout` (idempotent via `clientOrderId`, server recomputes price floor/wholesale/discounts/VAT/points, FIFO stock deduction, ledger posting), bill `edit`, `void`, partial `returns` (`OrderReturn`), server-paged `/orders/page` |
| `customers` | `/api/customers` | Member CRUD, `customer_changes` delta sync, audited manual point adjustments, member Excel import |
| `debts` | `/api/debts` | Credit bills (`CustomerDebt`), idempotent debt receipts (`/debts/:id/pay` with `clientPaymentId`, optional `shiftId` assignment so cash/transfer receipts attach to a cashier's shift), receipt cancellation |
| `claims` | `/api/claims` | Customer claims (`CustomerClaim`), replacement stock / cash refund / credit note, `ClaimInventory`; `claim-supplier.ts` = the ONE claim supplier rule (own real id → product supplier entries → newest PO → UNKNOWN, no first-supplier fallback); `claim-stock-adjust.service.ts` = defective stock adjustments (`claim-stock/adjust`, `/adjustments`, `/current`, `PATCH claim-stock/supplier`, docs/claim-stock-supplier-and-adjust.md) |
| `suppliers` | `/api/suppliers` | Suppliers CRUD (`ProductSupplier` holds per-supplier `unitCost`, `supplierProductName`, `supplierSku`, and `barcodes: String[]`) |
| `purchase-orders` | `/api/purchase-orders` | PO CRUD, pack-unit lines (`unitName`, `unitFactor`), receiving into FIFO `StockBatch`, cost updates; over-receive needs `overReceive` ADJUST_PO / KEEP_PO (`shared/src/po-receive.ts`, `docs/po-over-receive.md`) |
| `payables` | `/api/payables` | Accounts payable (`PaymentVoucher`) grouping supplier PO bills + debit notes |
| `supplier-returns` | `/api/supplier-returns` | Returns/claims sent back to suppliers (`SupplierReturnNote`) & supplier credit deductions |
| `finance` | `/api/finance` | `ledger.ts` (`MoneyAccount`: `CASH_DRAWER`, `CASH_SAFE`, `BANK`, `CARD_CLEARING`; `MoneyTransaction`), `Expense`, `RecurringExpense`, P&L, `BankReconciliation` |
| `bank-accounts` | `/api/bank-accounts` | Receiving bank accounts, PromptPay IDs, bank logos |
| `reports` | `/api/reports` | **100% SQL-aggregated in PostgreSQL** (`report-sql.ts`: `sales`, `bestsellers`, `inventory`, `payments`, `customers`, `purchases`, `dashboard`). `report-tabs.ts` is the reference spec — **backend E2E parity tests assert `report-sql.ts` === `report-tabs.ts`!** |
| `exports` | `/api/exports` | Server-gated Excel/CSV data exports requiring a fresh single-use manager PIN token (`x-export-approval`), logged to `AuditLog` |
| `documents` | `/api/documents` | Global document search (`F3`) across receipts, shifts, POs, claims, returns, debt payments, online orders |
| `online-shop` | `/api/online-shop`, `/api/public/shop`, `/api/public/line/webhook` | LINE LIFF customer storefront (photo grid: `GET /public/shop/products?view=all\|favorites\|frequent`, `GET /public/shop/favorites`, `POST /public/shop/favorites/:productId[/remove]`, `GET /public/shop/frequent` (SQL over online orders + COMPLETED POS bills), `GET /public/shop/products/:id/images`, `GET /public/shop/images/:id?size=full`; docs/online-shop-catalog-redesign.md; home page `GET /public/shop/products/:id`, `products?sort=new`, `banners/:id/image`, `logo`, `config` with banners / keywords / logoUrl, owner `/online-shop/home*` in `shop-home.service.ts`; docs/online-shop-home.md), member linking (`LineLinkRequest`), staff claim-lock for picking, 1-to-1 POS checkout handoff, LINE Messaging API push notifications & staff group reminders |
| `quotations` | `/api/quotations` | ใบเสนอราคา (`Quotation`, `QuotationItem`, `QT…`): list / create / edit (OPEN only) / cancel / convert to a บิลสั่งของ (`OnlineOrder` source `BACKOFFICE`, `SO…`) via `OnlineShopService.createBackofficeOrder`; `POST /online-shop/backoffice-orders` makes one directly (docs/quotations-and-picking-check.md) |
| `settings` | `/api/settings` | `StoreSettings` (store profile, VAT, price-level names, loyalty rates, `lowStockThreshold`, receipt options, POS flow flags) |
| `customer-display` | `/api/customer-display` | iPad customer display (docs/customer-display-ipad.md): pairing codes in memory (`pairing-store.ts`), latest snapshot per terminal + SSE relay (`display-relay.ts`, `GET stream?t=` behind `display-token.guard.ts`), till `POST publish` (JWT), bank QR image for the display, back-office list / rename / unpair (ADMIN, MANAGER); LAN only (not in the tunnel allowlist); realtime entity `customerDisplay` |
| `server-control` & `version` | `/api/server-control`, `/api/version` | Terminal heartbeats (`/monitor`), database backup (`pg_dump`), full backup `.purimbak` + restore with maintenance mode (`docs/full-backup-restore.md`), client version check |

---

## 4. Database Schema Overview (`backend/prisma/schema.prisma`)

- **Applied migrations** in `backend/prisma/migrations/` (latest: `20270106000000_po_supplier_invoice_date` — `purchase_orders.supplier_invoice_date` (docs/payable-bill-details.md); `20270101000000_product_variant_options` — `products.variant_options`, `order_items.variant_picks`, `online_order_items.variant_picks` (colour / pattern picks, docs/product-variant-options.md); `20261231010000_store_line_friend_url` — `store_settings.line_friend_url` (LINE OA add-friend link, QR on the customer display idle screen); `20261231000000_customer_display_devices` — `customer_display_devices` (paired iPad displays, sha256 token hash, revokedAt); `20261228000000_order_doc_line_discount` — `discount_type` / `discount_value` on `quotation_items` and `online_order_items` (line discount of quotations / back-office orders); `20261227000000_quotations_backoffice_orders` — `quotations`, `quotation_items`, `online_orders.source` / `quotation_id`, nullable `line_user_id`; `20261226000000_order_item_line_no` — `order_items.line_no` bill line order (docs/order-item-line-order.md); `20261224000000_online_shop_home` — `online_shop_banners` + `online_shop_config.popular_keywords`; `20261223000000_pos_change_screen_seconds`; `20261222000000_online_shop_card_layout` — `online_shop_config.card_layout` JSONB; before it `20261220000000_customer_favorite_products` — online shop ♥ per member; `20261217000000_claim_stock_adjustments`, `20261216000000_order_item_line_discount_kind`).
- **Standing DB Rule**: Never edit an existing migration. New migrations must be **additive and safe for live rows** (`NULL` or safe `DEFAULT`). Run `npx prisma generate` and verify `prisma migrate diff` is empty against a freshly migrated DB. `backend/scripts/prepare-database.js` runs `prisma migrate deploy` automatically during server updates.
- **Core Model Groups (62 models)**:
  1. **Auth & Audit**: `User`, `ApprovalRequest`, `AuditLog`, `DocumentCounter`
  2. **Shifts & Drawer**: `Shift`, `CashMovement`
  3. **Catalog & FIFO Stock**: `Category`, `Product` (includes `priceLevel1..5`, `costPrice`, `minStockAlert`, `isBundle`, `isService`, `isActive`), `ProductBarcode`, `ProductPackagingUnit`, `ProductWholesalePrice`, `ProductImage`, `ProductBundleItem`, `ProductSupplier` (`barcodes String[]`, `unitCost`), `ProductReplacement`, `StockBatch`, `ProductChange` (trigger-populated for delta sync)
  4. **Sales & AR**: `Order`, `OrderItem` (keeps `snapshotName`/`snapshotSku`, display-only `lineDiscountType`/`lineDiscountValue`), `Payment`, `OrderReturn`, `OrderReturnItem`, `Customer`, `CustomerChange`, `CustomerDebt`, `DebtPayment`
  5. **Claims**: `CustomerClaim`, `ClaimInventory`, `ClaimFact`, `ReplacementWarranty`, `ClaimStockAdjustment` (DA numbers, signed base qty)
  6. **Purchasing & AP**: `Supplier`, `PurchaseOrder`, `PurchaseOrderItem`, `PurchaseOrderItemTotal`, `PaymentVoucher`, `PaymentVoucherItem`, `PaymentVoucherDebit`, `SupplierReturnNote`, `SupplierReturnNoteItem`, `SupplierReturnNoteDeduction`
  7. **Finance**: `BankAccount`, `MoneyAccount`, `MoneyTransaction`, `ExpenseCategory`, `Expense`, `RecurringExpense`, `BankReconciliation`
  8. **LINE Online Shop**: `OnlineShopConfig`, `LineGroup`, `ShopVisitor`, `LineLinkRequest`, `OnlineOrder`, `OnlineOrderItem`, `OnlineOrderLineLog`, `CustomerFavoriteProduct` (`customer_favorite_products`: ♥ per member + product, unique pair; moved to the replacement by `product-replace.ts`), `PosBillImage` (`pos_bill_images`: POS bill pictures sent to a member's LINE, kept 30 days; `docs/pos-bill-image.md`)
  9. **Devices**: `CustomerDisplayDevice` (`customer_display_devices`: iPad customer displays bound to a terminal id; `docs/customer-display-ipad.md`)

---

## 5. `frontend/` — Next.js 16 App Router, Screens & State

### 5.1 Route Map (`frontend/src/app/`)

1. **Auth & Launcher (`(backoffice)/`)**:
   - `/login`, `/change-password` — authentication
   - `/start` — role-aware launcher screen (`หน้าขาย POS` vs `ระบบหลังบ้าน`)
   - `/pos` — main cashier POS screen (new online order bar `PosOnlineOrderAlert`; `Touch Screen` card grid + `แบบรายการ` list layout; touch: one-row `PosCategoryBar` + category picker, phone floating cart button + full-screen cart, docs/pos-touch-categories-cart.md)
   - `/m` — owner/manager mobile summary (`ยอดขาย`, `สต็อก`, `บิล`, `เพิ่มเติม`)
   - `/monitor` — live store terminal monitor
   - `/customer-display` — iPad customer display (no login, display token; pairing / cart / QR / thanks / idle / closed; `?app=display` manifest)

2. **Back-Office Main Shell (`(backoffice)/(main)/` with `Sidebar.tsx`, group order fixed by owner)**:
   - **ภาพรวม & รายงาน**: `/dashboard`, `/reports` (`/sales`, `/bestsellers`, `/inventory`, `/payments`, `/customers`, `/purchases`), `/m`
   - **สินค้า & คลังสินค้า**:
     - `/products` — server-paged product & price-level table, `ProductFormDialog` (collapsible sections, 5-step wholesale, per-supplier barcodes & costs), Product Excel import/export, Supplier/Cost/Barcode Excel import/export (`SupplierExcelDialog`)
     - `/products/photos` — ปิดราคา / แต่งรูปหลายใบ (`components/photo-edit/`, `lib/photo-edit/`: blend, cover, crop, logo watermark, frames reused on many photos; also a dialog in the product form; docs/product-photo-edit.md)
     - `/barcode-labels` — **Thermal Barcode Label Studio** for `ES-9920` (`StickerCard.tsx`, `barcode-label-config.ts`: `BARCODE` vs `SKU`, retail + wholesale from `ราคา 2–5` / `ราคาส่งตามจำนวน` / both, font sizes, block ordering, live WYSIWYG preview, `@page` zero-margin print & PDF)
     - `/inventory` — stock levels, manual adjustments, paged stock-card movements
     - `/categories`
     - `/claim-inventory` — สต๊อกของเสีย: products / suppliers / claim records / ประวัติปรับสต๊อก tabs, `components/claims/ClaimStockAdjustDialog.tsx` (keyboard adjust), `ClaimStockSupplierDialog.tsx` (change a row's supplier), `ClaimStockAdjustHistory.tsx`, `lib/claim-stock-service.ts` (docs/claim-stock-supplier-and-adjust.md)
   - **งานขาย & ลูกค้า**:
     - `/online-orders` — full-screen step workflow for LINE orders (claim, picking slip, เช็คของ, handoff to POS); `OrdersBoard source="LINE"`
     - `/customer-orders` — **บิลสั่งของ (คีย์หลังบ้าน)** (tab of the menu item ใบเสนอราคา & บิลสั่งของ, `OrderDocTabs`): the same board / window for back-office orders (`source=BACKOFFICE`, `SO…`), "สร้างบิลสั่งของ" (docs/quotations-and-picking-check.md)
     - `/quotations` — **ใบเสนอราคา** (menu item ใบเสนอราคา & บิลสั่งของ, `NavItem.also` keeps it current on `/customer-orders`): list, full-page editor like the PO screen (`OrderDocEditor` + `OrderDocGrid`: PO-grid typing, shared `GridProductSearchDialog`, line discount), A4 print, เปลี่ยนเป็นบิลสั่งของ, ยกเลิก
     - `/online-shop-home` — **หน้าแรกร้านออนไลน์**: banners (picture cropped 2:1 in the browser, link to a category / search / product, order, hide) and popular search words; reached by a tab on `/online-shop-cards` (no own menu item, the sidebar must fit 1366x768); `MANAGE_SETTINGS`; `/api/online-shop/home*` (docs/online-shop-home.md)
     - `/online-shop-cards` — **การ์ดสินค้าร้านออนไลน์**: owner chooses what the LINE shop's product cards show and how big (photo size/fit, name/SKU/price sizes, hide badge/♥, cards per row; units and quantity are in the order sheet) with a live phone preview; `MANAGE_SETTINGS`; `GET/PUT /api/online-shop/card-layout` (docs/online-shop-card-layout.md)
     - `/orders` — server-paged sales bill history (**visual priority**: `ลูกค้า` → `ยอดสุทธิ` → `วันที่/เวลา`, with `เลขที่บิล` de-emphasized), A4 Receipt/Tax Invoice & 80mm slip reprint, returns & void
     - `/customers` — members, price levels, loyalty points, member Excel import
     - `/debts` — AR ledger, multi-bill A4 Billing Note (`ใบวางบิล`), itemized A4 Statement, debt payment into shift
     - `/claims` — customer product claims
     - `/shifts` — **`กะการขาย`** (open + closed shifts, active-shifts banner, `ShiftDetailDialog` with opening/closing cash, payment channels, bank transfers & `cashMovements`, and redesigned `ShiftSummaryPdfModal` 80mm slip)
   - *Divider*
   - **จัดซื้อ & ผู้จำหน่าย**: `/purchase-orders` (keyboard PO grid + pack units + multi-page A4 PO PDF), `/payables`, `/supplier-returns`, `/suppliers`
   - **การเงิน**: `/finance`, `/accounts`, `/approvals`
   - **ตั้งค่า & ระบบ**: `/settings`, `/users`, `/monitor`

3. **Public LINE Storefront (`app/shop/`, isolated for Cloudflare Tunnel)**:
   - `/shop`: home page laid out like the owner's reference shop — banner slider, search + popular words, category circles, สั่งบ่อย and category rows, newest grid (`components/shop/ShopHome.tsx`); `/shop/products`: category chips, ♥ โปรด / ↻ สั่งบ่อย toggles, search, photo grid (`ShopCatalog.tsx`); every card (`ProductCard.tsx`) opens one bottom order sheet (`ProductSheet.tsx`, `lib/shop/shop-sheet.ts`) with units, quantity and photo zoom (`ImageZoom.tsx`); shell with logo header, ☰ menu and floating bottom menu (`ShopShell.tsx`, colours `shop-theme.ts`) (docs/online-shop-home.md); `/shop/cart`, `/shop/checkout`, `/shop/orders`, `/shop/orders/[id]`, `/shop/link`

### 5.2 Key Frontend Subsystems (`frontend/src/lib/` & `components/`)
- **POS Controller & Scanner (`src/lib/pos/`)**:
  - `use-pos-controller.ts` orchestrates cart, shift gate, customer price level, keyboard shortcuts (`use-pos-keyboard.ts`), and scanner (`use-pos-scanner.ts`).
  - `scan-burst.ts` + `use-pos-scan-burst.ts`: global scanner detector (`>= 4` chars `<= 35 ms` apart + `Enter`/`Tab`) routes scans from *anywhere* on `/pos` into add-to-cart without polluting focused inputs or numpads (**Playwright tests typing human input must type slower than 35ms/char or use `.fill()`**).
  - `use-pos-focus-guard.ts`: idle POS + lost focus (body / iframe) -> scan box; the visible page without the keyboard (`document.hasFocus()` false) asks the desktop `ensurePageFocus` (`askDesktopForKeyboard`, docs/pos-scan-window-focus.md); `routeScan` in `use-pos-controller.ts` is the one place a scan is routed (payment success screen, start dialog, member picker, cart).
  - `use-product-filter.ts`: `posProductMatches` / `filterPosProducts` = the POS search rule for both screens (whole text or every word, any order; name / SKU / unit barcode / unit name / other names; never capped). List screen draws 30 rows at a time with a count footer; both screens have an ✕ clear button (`pos-search-clear`).
  - `PosUnknownScanAlert.tsx` + `unknown-scan-store.ts`: centered `role="alert"` (`pointer-events-none` backdrop, **never** `role="dialog"`) + Web Audio buzzer so missed scans stay visible on screen while subsequent valid scans keep adding to the cart.
  - Phone camera (`components/camera/CameraScanDialog.tsx`, ZXing, https only): POS camera button -> `routeScan` (`lib/pos/pos-camera-scan.ts`), เช็คของ (`pickingCheckCameraScan`), `CameraSearchButton` on /products, /inventory, /m stock (`docs/camera-barcode-scan.md`).
- **Keyboard-First Helpers (`src/lib/keyboard/`, `src/lib/use-row-nav.ts`)**:
  - `pad-field.ts`, `pad-keys.ts`, `PinPad.tsx`: physical-key digit mapping (works even when Windows is set to Thai Kedmanee layout!).
  - `enter-submit.ts`: safe `Enter` submission in dialogs (ignores IME composition & key repeat).
  - `use-row-nav.ts`: `↑/↓` + `Enter` keyboard navigation across back-office `.tbl` tables.
- **A4 documents (`docs/a4-fixed-layout.md`)**: `src/lib/a4-layout.ts` (fixed header / table / footer bands, `paginateA4` with ยอดยกไป) + `components/common/A4PagedDocument.tsx` (`A4PagedDocument`, `A4Clamp`, `A4CarriedForward`, `a4WordsText`): every A4 document (receipt / tax invoice / itemized billing note, billing note, PO, supplier return, payment voucher, claim, delivery note) repeats the full header and footer at the same place on every `.a4-page`, "หน้า X/Y" on each.
- **Reprint line discounts**: `receipt-mapper.ts` `orderLineDiscountNote` + `components/common/LineDiscountText.tsx` show "(฿5.00/หน่วย)" on every reprint and in bill history.
- **Data Storage Policy**:
  - **PostgreSQL** is the single source of truth.
  - **IndexedDB (`offline-db.ts`)**: ONLY offline POS product catalogue cache + offline sales outbox (flushed only when the shift's owner is logged in).
  - **`localStorage`**: ONLY UI preferences (sidebar state, POS view mode, thermal barcode label layout config `purim_barcode_label_config_v1`, terminal ID fallback).

---

## 6. `desktop/` — Electron Client Bridge

- `main.js` + `preload.js` expose `window.electronAPI` (`getTerminalId`, `setTerminalId`, `getPrinters`, `printSilent`, `kickDrawer`, `getAppVersion`, etc.).
- **Printing routing (`desktop/print-route.js`)**:
  - **80mm Slips** (receipts, debt slips, shift summary slips — rendered inside `SlipPaper` at `288px` = `576 dots`): routed through `escpos-raster.js` (1-bit raster image + ESC/POS cut) so Thai fonts never garble on thermal receipt printers.
  - **A4 Documents** (`format: 'a4'`): routed through `printViaDriver` in Chromium with `margins: { marginType: 'none' }` and NO `pageSize` — Electron then sends an A4 media size and Chromium ignores the CSS `@page` size, so only A4 documents may use it.
  - **Barcode Stickers** (`format: 'label'` + `label: { widthMm, heightMm, dpi, render }`, desktop with `printCapabilities.labelPages >= 1`): `label-print.js` / `label-printer.js` print one page per sticker row with an explicit custom `pageSize` in microns (default: each row as a 1-bit picture at 203 dpi). Old desktop apps get the Windows dialog instead (`docs/barcode-label-printing.md`).
- **Keyboard focus (`desktop/focus-keeper.js`)**: after a print / drawer job, when a hidden app window took it, or when the page inside the POS window lost it, the keyboard goes back to the POS page (never taken from another program except within 3 s after the app's own job); IPC `ensure-page-focus`; `[Focus]` log lines (`docs/pos-scan-window-focus.md`).
- **A4 PDF with real text (`desktop/a4-pdf.js`)**: IPC `a4-pdf` / `electronAPI.a4Pdf({ html })` -> `{ success, pdf }`, Chromium `printToPDF` of the web app's A4 print HTML (fonts embedded, no picture); `printCapabilities.a4Pdf = 1`; e2e `desktop/a4-pdf.e2e.js` (`docs/a4-pdf-sharp-text.md`).
- **Bill picture to the clipboard (`desktop/copy-image.js`)**: IPC `copy-image` / `electronAPI.copyImage(dataUrl)`, PNG only, Electron `clipboard.writeImage` (client PCs on http cannot use the browser clipboard; `docs/pos-bill-image.md`).
- **Server screen (`desktop/connect-server.html`, `desktop/connect-retry.js`)**: `?mode=manual` when the cashier opens it (Ctrl+Shift+S, menu, "เลือกเครื่องแม่เอง", hang dialog) = never connects by itself; `?mode=auto` after a failed connection = 3 s retry that stops on the first touch (`docs/desktop-server-setup.md`).
- **Important**: Any edit inside `desktop/` requires the shop owner to reinstall the client setup on every POS PC. Prefer solving features in `frontend/` / `backend/` whenever possible.

---

## 7. UI, Layout & Testing Invariants (Checked by Automated Suites!)

1. **Three Mandatory Viewport Sizes** (zero horizontal scroll & `>= 8px` button gap / `>= 16px` window-edge gap, checked by `e2e/layout.ts` in `13-keyboard-layout.spec.ts`):
   - `1366×768` (standard POS screen)
   - `1920×1080` (Full HD)
   - `1093×614` (`1366×768` at 125% Windows display scaling — watch table column widths here!)
2. **Unified Table Style (`docs/ui-style.md` & `e2e/28-style-pass.spec.ts`)**:
   - Back-office tables use `<table className="tbl">` inside `<div className="tbl-wrap">`. Do **not** override `.tbl` header/cell font-size or padding on desktop (`28-style-pass.spec.ts` asserts exact computed styles across sampled pages).
   - Sidebar group order and `#nav-group-sales` items are asserted in `e2e/13-keyboard-layout.spec.ts`.
3. **Before/After Screenshots**:
   - Whenever any UI changes, take **BEFORE** screenshots on old code first, then **AFTER** screenshots at `1366×768`, `1920×1080`, `1093×614` (`deviceScaleFactor: 2`). Never commit `.png` screenshots or build artifacts to Git.

---

## 8. Recent Rounds Snapshot (Up to `2026-12-13`)

- **Latest Git tag on `origin`**: `v1.5.26` (2026-12-13 quotations / back-office orders / picking check / POS ค่าส่ง / rainbow P icon) → **Next release tag**: `v1.5.27` (2026-12-14 full-page quotation / back-office order editor + line discount: `backend/`, `frontend/`, `shared/` only, no `desktop/` change; additive migration `20261228000000_order_doc_line_discount`).
- **Completed in recent rounds (`2026-11-28` → `2026-12-14`)**:
  - `2027-01-02`: touch sales screen clean layout (`ClassicProductPanel`, `ClassicCartPanel`, `PosCategoryBar`; toast offset in `globals.css`; e2e 108; docs/pos-touch-clean.md).
  - `2027-01-02`: ยังไม่ได้นับ (`products.stock_uncounted`; `adjustStock` OPENING on the first SET; `/products/uncounted-candidates`, `/products/mark-uncounted`, `UncountedMarkDialog`; docs/stock-uncounted.md).
  - `2027-01-02`: disabling a product sets its stock to 0 (`ProductsService.zeroStockOnDisable`); disabled products are not listed on /products or /inventory (docs/product-disable-zero-stock.md).
  - `2027-01-02`: products by supplier (`backend/src/reports/supplier-products.ts`, `/reports/suppliers`, PO `PoSupplierCatalogDialog` uses it; docs/supplier-products-report.md).
  - `2027-01-02`: online orders accept → pay (no จัดของ/ส่งของ steps; payment closes delivery too; customer LINE only accept/cancel); new orders in the POS held bills with รับงาน (`PosOnlineOrders.tsx`; docs/online-orders-accept-then-pay.md). POS history search cleared on close (docs/pos-history-search-reset.md).
  - `2027-01-02`: member address + Google Maps link in the POS quick member form and the member form / details (`shared/src/map-url.ts`, `customers.profile.mapUrl`; docs/member-address-map-link.md).
  - `2027-01-01`: POS red bar "รับงาน (Alt+A)" accepts the oldest new online order on the sales screen (`PosAcceptOnlineOrder`, same `/accept` API; docs/pos-accept-online-order.md).
  - `2026-12-31`: staff / shop host pages opened with https carry `upgrade-insecure-requests` + HSTS (`proxy.ts` rule 4, LAN unchanged); staff LINE alert links default to `https://<STAFF_REMOTE_HOST>` (docs/https-remote.md).
  - `2026-12-25`: bill pictures of 12 lines + always a total/QR picture (`billPictures`, `BillPagesDialog` copies one by one), "ไลน์ร้าน" sends any bill to the staff LINE group (`PosBillLineService` `target: 'shop'`; `docs/pos-bill-image.md` §6).
  - `2026-12-30`: transfer list per customer / receiving account in the payments report (`transferReceiptsSql`, `TransferReceiptsTable`), `debt_payments.bank_account_id` printed on debt receipts (docs/transfer-receipts-report.md).
  - `2026-12-30`: staff LINE group new-order alert + bill pictures with line notes drawn on the server (`online-order-image.ts`, `@napi-rs/canvas`, `backend/assets/fonts` Sarabun; docs/online-order-staff-image.md).
  - `2026-12-30`: online hold second bill: `POST /online-shop/orders/:id/pos-hold` (bill terminal beats the picking claim), checkout `ONLINE_ORDER_GONE` → "ขายเป็นบิลปกติ", `StaleBuildBanner` reloads stale pages after a server update (docs/pos-stale-build-and-online-hold.md).
  - `2026-12-29`: update restart: stale `logs\purim-server.pid` (forced stop + PID reuse) skipped the start; `--stop` deletes it, pid trusted only for node.exe (launcher + `ServerControl.cs`), install retries the start (docs/server-update-restart.md).
  - `2026-12-29`: bank account delete: never used -> deleted; used -> "เลิกใช้" (`MoneyAccount.isActive=false`, balance 0, default moves), `PATCH /bank-accounts/:id/reactivate`, `activeBankAccounts()` in payment screens (docs/bank-account-delete.md).
  - `2026-12-29`: received PO can be cancelled: `POST /purchase-orders/:id/cancel` takes its stock out (own batches first, FIFO; stock-card type `OUT_PO_CANCEL`), clears the payable; refused if paid or sold since (docs/po-cancel-received.md).
  - `2026-12-29`: cancelled bill -> "ดึงรายการกลับใส่ตะกร้า"; PO `POST /purchase-orders/:id/revert` (issued, nothing received/paid -> DRAFT) + "คัดลอกเป็นใบใหม่" (docs/po-revert-copy.md).
  - `2026-12-29`: online orders follow the member level when known later: link re-prices NEW orders, `POST /online-shop/orders/:id/member-price`, POS asks on "เปิดบิล" (docs/online-order-member-level.md).
  - `2026-12-29`: POS hold (F10) on an online order saves the edits back to the order, no second held bill (`lib/pos/online-order-hold.ts`, docs/pos-hold-online-order.md).
  - `2026-12-29`: POS green online-order bar (`OnlineOrderCartBanner`) removed; order number in the bill note (docs/pos-online-order-banner-removed.md).
  - `2026-12-29`: online order "เพิ่มสินค้า" prices at the order's level (`ProductPicker level`, `shownUnitPrice`; was ราคา 1) (docs/online-order-add-level-price.md).
  - `2026-12-28`: A4 PDF with real text: `desktop/a4-pdf.js` (`printToPDF` of the print HTML, IPC `a4-pdf`, `electronAPI.a4Pdf`) used by `buildA4PdfBlob` in `lib/pdf-print-service.ts` for every A4 "ดาวน์โหลด PDF" / "เปิดแท็บใหม่"; picture PDF stays the browser fallback (docs/a4-pdf-sharp-text.md).
  - `2026-12-28`: LINE OA chat alert: webhook 1:1 message events -> `line_chats` (`online-shop/line-chat.service.ts`, `GET /online-shop/line-chats/waiting`, `POST .../seen`, realtime `lineChat`); POS bar `components/pos/PosLineChatAlert.tsx` + `lib/pos/line-chats.ts` (Alt+L ตอบแล้ว) (docs/pos-line-chat-alert.md).
  - `2026-12-27`: more than the stock: checkout approval reason `STOCK_SHORT` (`checkout-guards.stockShortReasons`, `stockUse` per product incl. bundle parts; ADMIN/MANAGER, `offlineReplay` outbox resends / sync-offline and services exempt); POS toast `PosStockShortWatcher` + `lib/pos/stock-short.ts` (docs/pos-stock-short.md).
  - `2026-12-24`: POS slowness check (docs/pos-slowness-2026-12-24.md): `productInclude` photo metadata only + url / thumbUrl (no data URLs in product answers); stock card read only on its tab, no "(N)", `allCount=1` for the extra count; partial index `audit_logs_stock_created_at_idx`.
  - `2026-12-24`: PO new product: `PoNewProductDialog.tsx` (product window from the grid search `onCreateNew` / Alt+N or the header "สินค้าใหม่", then "เพิ่มลงตาราง?"), `useProductForm(host, setExpandedRows?, { onSaved })` (`docs/po-new-product.md`, e2e 92).
  - `2026-12-23`: LINE shop photos / home / visibility: `lib/shop/shop-photo.ts` (`srcset` thumb + full on cards and the sheet), `products.show_online` (every public shop query filters it; `priceLines` `staff`), `online_shop_config.home_sections` (`normalizeHomeSections` / `homeCategoryRows` in `shared/src/shop-home.ts`, `PUT /online-shop/home/sections`, `components/online-shop/HomeSectionsCard.tsx`) (`docs/online-shop-photos-home-visibility.md`, e2e 91).
  - `2026-12-23`: claim above the quota: POS `ItemClaimModal` allows it with a warning; checkout adds approval reason `CLAIM_OVER_QUOTA` (`claimOverQuotaReasons` in `orders/checkout-guards.ts`), checked at payment with the bill's member (`docs/claim-over-quota-pin.md`, e2e 89).
  - `2026-12-22`: Google login: `users.google_email` (users page), `GET /auth/remote-identity` + `POST /auth/login-google` trust only the verified Cloudflare Access e-mail (`req.staffRemote`). `/login` shows the Google button from outside; rule `shared/src/linked-email.ts`. Migration `20270103000000_user_google_email` (`docs/google-login.md`, e2e 88).
  - `2026-12-22`: product form `VariantOptionsField` is now one small box per option (5 to start, "เพิ่มช่อง" up to `VARIANT_OPTIONS_MAX` = 15, `VARIANT_OPTION_SLOTS_START`).
  - `2026-12-22`: LINE shop customer note per item: `online_order_items.note`, rule `cleanLineNote` / `mergeLineNotes` in `shared/src/online-shop.ts`, `components/shop/ShopLineNoteField.tsx` (order sheet + cart). Shown on the order page, the staff screen and the slip / delivery note; it goes into the bill note on the POS handoff. Migration `20270102000000_online_order_line_note` (`docs/online-shop-line-note.md`, e2e 87).
  - `2026-12-22`: picking check count box: `CountBox` in `PickingCheckDialog.tsx` (F2, Enter / Esc), − / + via `stepCount`; tick = full count via `tickLine` / `setLineCount` in `lib/pos/picking-check.ts` (`docs/picking-check-count.md`, e2e 86).
  - `2026-12-21`: member purchase report. Customers tab `list=members`, and `GET /reports/member-purchases` (`memberPurchasesSql` in `reports/report-sql.ts`) behind `components/reports/MemberPurchasesDialog.tsx`, opened from a member's name: summary, products, bills, monthly; keys 1/2/3 (`docs/member-purchase-report.md`, e2e 85).
  - `2026-12-21`: html2canvas baseline fix for every capture: `withPlainPageBackground` in `lib/pdf-print-service.ts` (`H2C_METRICS_GIF` shown inline). Before it, A4 PDF text was drawn 1/3 line low and cut in clipped boxes (`docs/a4-pdf-thai-text.md`, e2e 84). A4 PDF sheets are 384 ppi PNG (`A4_PDF_SCALE = 4`; were 240 ppi JPEG).
  - `2026-12-21`: quotation save feedback. A saved quotation returns to `/quotations` with the row focused and a top green message ("เปิดอีกครั้ง"). A failed save shows a red message plus the `doc-save-error` box in `OrderDocEditor` (`docs/quotation-save-feedback.md`, e2e 83).
  - `2026-12-21`: POS new online order bar `components/online-orders/PosOnlineOrderAlert.tsx` (count + oldest order, Alt+O opens it, × until the next one, reminder chime 2 min, title count); the POS toast for new orders is off (`docs/pos-online-order-alert.md`, e2e 82).
  - `2026-12-21`: colour / pattern options on one product (`products.variant_options`). Per-line picks with counts are stored in `order_items` / `online_order_items.variant_picks`, and no pick means mixed. Rule in `shared/src/variant-picks.ts`. Pieces: product form `VariantOptionsField`; POS `VariantPickDialog` + `VariantLineParts` (Shift+F2); LINE shop `ShopVariantPicker`. Migration `20270101000000_product_variant_options` (`docs/product-variant-options.md`, e2e 81).
  - `2026-12-19`: customer display round 2 — LINE OA add-friend QR on the idle screen (setting `lineFriendUrl`, `isLineFriendUrl`), points earned on the thank-you screen, QR hidden within 5 s when the iPad goes offline (ping 5 s / watchdog 12 s) (`docs/customer-display-ipad.md`).
  - `2026-12-18`: iPad customer display phase 1 — `/customer-display`, pairing by 6-digit code from the POS "จอลูกค้า" button, live snapshots POS → server → SSE, PromptPay QR equal to the cashier's (`qrPaymentAmount`), thanks / idle / closed, settings > อุปกรณ์ list; protocol in `shared/src/customer-display.ts`; migration `20261231000000_customer_display_devices` (`docs/customer-display-ipad.md`).
  - `2026-12-17`: photo icon (`components/products/ProductPhotoButton.tsx`) on product rows (products table, POS list search + bill rows), plus `store_settings.price_level_count` 1–5 (`shared/src/price-level.ts` `visibleLevels`, `lib/use-level-count.ts`). Hidden levels are kept stored; lowering is refused while members use them (`docs/photo-icon-and-price-level-count.md`).
  - `2026-12-17`: supplier barcodes are one per row. `splitBarcodeList` splits list elements, the server `buildBarcodeCreates` splits, and migration `20261230000000_split_joined_barcodes` repairs joined codes (`docs/product-supplier-excel.md`).
  - `2026-12-17`: phone home-screen app on `pos.<domain>`: the manifest is served by `app/manifest.webmanifest/route.ts` (`lib/app-manifest.ts`) and linked in the root layout with `crossOrigin="use-credentials"` so Cloudflare Access lets the phone read it (rainbow P + standalone app) (`docs/app-icon.md`).
  - `2026-12-14`: ใบเสนอราคา / บิลสั่งของ editor = full-page screen like the PO screen (header strip, PO-style grid `OrderDocGrid`, slim footer; F2 / F3 / F4 / Ctrl+S / Esc), the PO search popup shared (`components/products/GridProductSearchDialog.tsx`, selling price at the customer's level), per-line discount (POS rule in `shared/src/online-shop.ts`, stored on quotation / order lines, carried to the order window, POS cart, A4 quotation, delivery note; not counted as the cashier's own discount at checkout) (`docs/quotations-and-picking-check.md`).
  - `2026-12-13`: **Round 1 — Dashboard clarity redesign & Reports Tabs 1–6 upgrades**: `/dashboard` hero numbers + `%` delta pills + hourly `BarChart` on `วันนี้` / daily-monthly `BarChart` on ranges + payment donut & bars + `VIEW_COST` masking; `/reports` real resolved suppliers on Tab 3 (`productSupplierCte`), live FIFO snapshot banner, `SearchableSelect` category/supplier filters, `sort=margin` & 1-click sort buttons, Tab 4 per-bank QR/transfer breakdown & per-shift cash list (`paymentDetailsSql`), `<tfoot>` totals, drill-down links (`/orders?startDate=&endDate=`, stock card, debts, payables, shifts), `@media print` header (`docs/dashboard-and-reports-round1.md`, e2e 72).
  - `2026-12-12`: LINE shop search keeps the chosen category / ♥ / ↻ (header 🔍 only focuses the box on the product list), search box on its own row on phones, solid header / category bar / bottom bar instead of `backdrop-blur` (`docs/online-shop-catalog-redesign.md`).

  - `2026-12-11`: ใบเสนอราคา (`/quotations`) → บิลสั่งของ (`/customer-orders`, OnlineOrder source BACKOFFICE); เช็คของตามใบจัดของ (POS F6 / order window: scan, substitute at the new price, photos, ticks; `PickingCheckDialog`); POS ค่าส่ง F7 (member fee default, set it first when missing); bill lines keep their order (cart rollup + `order_items.line_no`); red debtor bubble on the menu; program icon = rainbow P everywhere (web, desktop, installers) (`docs/quotations-and-picking-check.md`, `docs/order-item-line-order.md`, `docs/app-icon.md`).
  - `2026-12-10`: up to 8 photos per product, 3 frames with ‹ › in the product form (`shared/src/product-images.ts`, `ProductImagesSection`, server `@ArrayMaxSize(8)`; `docs/product-photos.md`).
  - `2026-12-10`: "ผูก LINE" QR at the counter (`LineLinkQrDialog`, `/shop/join`, `issueLinkToken`, `POST /online-shop/customers/:id/line-qr`, public `/join`): links a member's LINE at once, also while the shop is closed; POS "ส่ง LINE" opens it for an unlinked member (`docs/line-link-qr.md`).
  - `2026-12-10`: bill picture payment dialog (`BillShareDialog`, `shared/src/bill-share.ts`): cash on delivery / transfer with the account's PromptPay QR (amount locked), fixed QR or number; also for closed bills (POS history, back-office bills page; paid = stamped, credit = remaining debt; `docs/pos-bill-image.md` §5).
  - `2026-12-10`: POS one hold-bill button (list layout), refresh button removed (F5 stays), "รูปบิล" copies the bill as a PNG (`BillImageCard`, `lib/clipboard-image.ts`, desktop `copy-image.js`) and "ส่ง LINE" pushes it to the member's linked LINE accounts (`PosBillLineService`, signed `/api/public/shop/bill/<id>.jpg`, table `pos_bill_images`; `docs/pos-bill-image.md`).
  - `2026-12-10`: the POS list layout shows the owner's rainbow "P" top left and in the empty bill (`PosShopLogo` → `public/brand/purim-logo.png`, now 512 px; `docs/app-icon.md`).
  - `2026-12-10`: staff login (JWT) lasts 30 days instead of 24 h — `STAFF_LOGIN_TTL` in `backend/src/auth/auth.module.ts`, revocation by `tokenVersion` unchanged (`docs/staff-login-session.md`).
  - `2026-12-10`: LINE shop look and layout like the owner's reference shop — home page (banners, popular words, category circles, product rows, newest), product list with category chips, bottom order sheet, ☰ menu, floating bottom menu, light green theme; back-office `/online-shop-home` for banners and words; migration `20261224000000_online_shop_home`; pictures get their own rate-limit budget (`docs/online-shop-home.md`, e2e 67).
  - `2026-12-09`: back-office readability round — `<html data-area="backoffice">` (`lib/ui-area.ts`, `components/layout/UiAreaMarker.tsx`, boot script in `app/layout.tsx`) scopes a blue brand (indigo-* remapped), larger type (table 16 px, 15 px below 1280 px) and a 12 px floor in `globals.css`; POS untouched. Phosphor duotone menu / page-title icons from one module (`components/layout/nav-icons.ts` + `NavIcon.tsx`; sidebar menu data `NAV_GROUPS` lives there now), sidebar 256 px / rail 72 px, shop logo `public/brand/purim-logo.png` (`docs/ui-style.md` §Back office vs POS, e2e 65).
  - `2026-12-05`: POS touch / list **switch** (`PosViewModeSwitch`, list bar one line); drawer opens only for cash (`paymentTakesCash` / `kickDrawerForCashIn` / `debtCashGoesToThisDrawer` in `lib/cash-drawer-service.ts`: QR sales no longer kick, cash debt payments do on this terminal); start-of-bill dialog = the Ctrl+M `CustomerSelectModal` (`start` prop); change screen time setting `posChangeScreenSeconds` (`shared/src/pos-change-screen.ts`, migration `20261223000000_pos_change_screen_seconds`) (`docs/pos-switch-drawer-member-change.md`).
  - `2026-12-05`: data dropdowns are type-to-pick `SearchableSelect` (portaled list, sorted) with one picker order rule `shared/src/option-sort.ts` (date → doc no. → numbers, ก-ฮ, A-Z); fixed-choice selects unchanged; e2e helpers `pickOption` / `comboOptions` (`docs/searchable-pickers.md`).
  - `2026-12-05`: POS search shows every match (every word, paged list with a count) + ✕ clear; desktop focus keeper gives the keyboard back to the POS page after print / drawer jobs (scans that vanished until a click) — **desktop change** (`docs/pos-scan-window-focus.md`).
  - `2026-12-05`: online shop product card layout set by the owner in the back office (`/online-shop-cards`, migration `20261222000000_online_shop_card_layout`, docs/online-shop-card-layout.md).
  - `2026-12-04`: POS scans never lost silently (bursts across focus changes, scan-box take-over, focus safety net `use-pos-focus-guard.ts`, scan on the success screen = next bill) + start-of-bill member dialog opens by itself on every new bill (`docs/pos-scan-focus-and-start-member.md`).
  - `2026-12-04`: barcode stickers printed blank — desktop `label` print route with an exact page size per sticker row (`docs/barcode-label-printing.md`).
  - `2026-12-04`: barcode stickers round 2 — every row rendered like the 1-sticker test print (dot-exact capture at any display scaling, stable frame, exact-size SVG page; desktop change) and `DraftNumberInput` (`components/ui/draft-number-input.tsx`, `lib/draft-number.ts`) for the number fields of `/barcode-labels` (`docs/barcode-label-printing.md` §6–8).
  - `2026-12-04`: staff remote access without VPN — `pos.<domain>` behind Cloudflare Access (e-mail one-time PIN), JWT verified in staff gateway / Next proxy / backend, `setup-staff-remote.ps1` + Thai guide (`docs/staff-remote-access.md`). Off unless `STAFF_REMOTE_HOST` is set.
  - `2026-12-09`: web app icon = the shop logo (ตั้งค่า > ข้อมูลร้าน): `GET /app-icon/<32|180|192|512>` (`app/app-icon/[size]/route.ts`, `lib/app-icon.ts`, sharp, built-in icon fallback); layout + manifest point at it; the online shop keeps `/icon.svg`; `favicon.ico` moved to `public/` (`docs/app-icon.md`).
  - `2026-12-03`: claim stock — one server-side claim supplier rule (fixes "ไม่ระบุผู้จำหน่าย" on every row), defective stock adjustments ADD / SUB / SET with DA numbers, row supplier change (`docs/claim-stock-supplier-and-adjust.md`, migration `20261217000000_claim_stock_adjustments`).
  - `2026-12-03`: LINE shop storefront redesign — photo grid of all products, category dropdown, server-side ♥ favourites per member (`customer_favorite_products`), สั่งบ่อย from online orders + POS bills, photo zoom viewer (`docs/online-shop-catalog-redesign.md`).
  - `2026-12-03`: per-unit line discount stored (additive migration) and shown on every reprint / bill history (`docs/pos-line-discount-per-unit.md`); all A4 documents on the shared fixed frame (`docs/a4-fixed-layout.md`).
  - Unified product supplier + per-supplier barcodes + cost in `ProductFormDialog` & Supplier Excel import/export (`docs/product-supplier-excel.md`), including automatic barcode merging when duplicate rows in Excel map to the same supplier.
  - POS `Ctrl+M` member shortcut fix, live debtor & held-bill count badges, A4 Receipt / Billing Note (`ใบวางบิล`) printing, and multi-page PO A4 preview (`docs/pos-debt-a4-po-preview.md`).
  - Shift multi-bank transfer breakdown + shift-assigned debt collection transfers (`docs/shift-transfer-breakdown.md`).
  - Mobile `/m` & phone viewport readability overhaul + sticky mobile back-office bar (`docs/mobile-view-layout.md`).
  - `2026-12-15`: phone table cards — below 640 px every back-office `table.tbl` (4+ columns) is one card per row, labels from the header (`lib/phone-table-cards.ts`, `components/layout/PhoneTableCards.tsx`, globals.css); PO / quotation entry grids (`table.entry-grid`) one card per line (`docs/mobile-view-layout.md`).
  - Sales bill history visual priority (`ลูกค้า · ยอดเงิน · วันที่/เวลา` first, `เลขที่บิล` muted) across `/m`, `/orders`, and POS `Ctrl+H` (`docs/bill-history-priority.md`).
  - **Round 6 (`docs/round6-pos-stock-barcode-shifts.md`)**:
    1. POS unknown-barcode centered sticky alert + Web Audio buzzer (`PosUnknownScanAlert.tsx`) without blocking subsequent valid scans.
    2. Per-product `minStockAlert` (`products.min_stock_alert`) persisted and applied across `/products`, `/m`, `/inventory/low-stock`, and SQL/spec reports.
    3. `WholesaleSection` always renders all 5 step slots even when fewer steps were saved.
    4. `/barcode-labels` Thermal Barcode Label Studio for `ES-9920` (`BARCODE` vs `SKU`, retail + wholesale price levels/steps, font sizes, block ordering, live preview, `@page` print & PDF).
    5. `/shifts` upgraded to **`กะการขาย`** (open vs closed status, active-shifts banner, `ShiftDetailDialog` with `cashMovements`).
    6. `ShiftSummaryPdfModal` 80mm slip redesigned: single unified transfer section (`เงินโอนเข้าบัญชีรวม`), shows `accountName` (**never** `accountNumber`), larger `13px–15px` typography.

---

## 9. Fast Verification Cheat Sheet

```bash
# 1. Backend (from backend/)
npx tsc --noEmit -p tsconfig.json
npx jest
# Verify schema vs migrations on an empty test DB, then run full backend E2E (172 tests):
DATABASE_URL=postgresql://postgres@localhost:5432/pos_e2e_test npm run test:e2e

# 2. Frontend (from frontend/)
npx tsc --noEmit
npm run lint                                              # must stay at 0 errors
npx vitest run
API_INTERNAL_URL=http://127.0.0.1:3001 npx next build
DATABASE_URL=postgresql://postgres@localhost:5432/pos_pw_test npm run test:e2e

# 3. Desktop (from desktop/)
npm test
```
