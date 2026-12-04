# Round 6 — POS Unknown Barcode Sticky Alert, Per-Product Min Stock Alert, Wholesale Steps, Thermal Barcode Label Studio (`ES-9920`), Sales Shifts (`กะการขาย`), and Shift Slip Redesign

## 1. Summary of Owner Requests & Decisions

1. **POS Unknown Barcode Sticky Alert + Sound (`PosUnknownScanAlert`)**:
   - Scanning a barcode not registered in Purim POS displays a large, high-contrast centered warning box on `/pos` and plays a three-pulse Web Audio warning buzzer (`520 Hz → 260 Hz → 220 Hz`).
   - **Non-blocking subsequent scans**: The overlay uses a `pointer-events-none` backdrop (`role="alert"`, never `role="dialog"` / `aria-modal`) so focus stays in the scanner box. Scanning valid barcodes immediately afterward adds those items to the cart as normal while keeping the missed-barcode warning sticky in the center of the screen until the cashier explicitly dismisses it (`รับทราบ / ปิดเตือน` or `Esc`).
   - Both Classic Touch mode (`use-pos-scanner.ts` + `use-pos-controller.ts`) and List mode (`PosListLayout.tsx`) trigger the alert and clear the search input when a barcode-like code misses so subsequent scans never concatenate onto the failed code.

   - **2026-12-04 fix (Playwright `52` test 1 failed on a fresh DB, the `88` of the next scan was lost)**: two causes.
     (a) App: when the focus moved into the scan box in the middle of a scanner burst (here `focusScanner(10)` after
     the unknown scan the global detector had handled with nothing focused), the scan box got only the rest of the
     code and reported it as unknown. `use-pos-scan-burst.ts` now takes such a burst itself with the whole code
     (`docs/pos-keyboard-scan.md`, new test in spec 32). (b) Test: the spec stored the terminal under
     `pos-terminal-id`, but the app reads `purim_terminal_id`, so the shift opened in `beforeAll` was never found and
     the open-shift dialog came up after the test had already decided there was none (it waited only for the scan
     box, which renders before the shift check answers). The spec now uses the right key and waits for the shift
     dialog or the `ปิดกะ` button, like spec 32's `ensureShift`.

2. **Per-Product Low-Stock Alert (`minStockAlert`) End-to-End**:
   - **Root cause**: `ProductDetailsSection.tsx` already rendered `จำนวนสต๊อกเตือนใกล้หมด`, and `ProductTableRow.tsx` read `lowStockThreshold(p)`, but `products` had no `min_stock_alert` column, `productToApiPayload` dropped `minStockAlert`, and server queries (`ProductsService.page`, `ProductsService.lookup`, `InventoryController.getLowStock`, `report-sql.ts`, `report-tabs.ts`) compared only against the shop-wide `StoreSettings.lowStockThreshold`.
   - **Fix**:
     - Added additive nullable `min_stock_alert DECIMAL(12,2)` column (`20261215000000_product_min_stock_alert`).
     - `NULL` = follow `StoreSettings.lowStockThreshold`; non-null `>= 0` = override for this specific product (`COALESCE(p.min_stock_alert, threshold)`).
     - Kept `report-sql.ts` (`inventoryCte` and `inventorySnapshotSql`) and `report-tabs.ts` (`calculateInventoryValuationReport`) in 100% parity, and added `'minStockAlert'` to `QTY_KEYS` in `backend/src/common/qty.ts` so `GET /products` and `GET /products/:id` serialize identically.

3. **Product Form `ราคาส่งตามจำนวน` (`WholesaleSection`) Always Shows 5 Step Slots**:
   - **Root cause**: `getProductWholesaleSteps` in `product-helpers.ts` returned `rows.length > 0 ? rows : Array.from({ length: 5 }, ...)`, so saving 1 wholesale tier caused tiers 2–5 to disappear on edit.
   - **Fix**: Pad `rows` with `{ minQuantity: '', unitPrice: '' }` up to at least 5 slots so empty steps remain visible for future edits.

4. **Thermal Barcode Sticker Studio (`/barcode-labels` for `ES-9920`)**:
   - Added **พิมพ์บาร์โค้ดสินค้า** (`/barcode-labels`) under **สินค้า & คลังสินค้า** in `Sidebar.tsx` (`MANAGE_INVENTORY`), plus a row shortcut **พิมพ์สติ๊กเกอร์บาร์โค้ด** on `/products`.
   - Supports standard `ES-9920` roll presets (`32×25 มม. 3 ดวง/แถว`, `50×30 มม. 1 ดวง/แถว`, `40×30 มม. 1 ดวง/แถว`, `50×25 มม. 2 ดวง/แถว`, `60×40 มม. 1 ดวง/แถว`) and custom `กว้าง × สูง (มม.)`, `ดวงต่อแถว (1–3)`, `ช่องไฟ`, and `ขอบใน`, persisted in `localStorage`.
   - Per-product / global barcode source toggle: **บาร์โค้ดสินค้า** (base or pack barcode) vs **รหัสสินค้า (SKU)** (never copying SKU into barcode storage).
   - Customizable & reorderable blocks (`หัวป้าย/ชื่อร้าน`, `ชื่อสินค้า`, `บาร์โค้ด`, `ราคาปลีก & ราคาส่ง`), individual font sizes, inline vs stacked price layout, and wholesale price source selector (`ระดับราคา 2–5` / `ราคาส่งตามจำนวน` / `แสดงทั้งคู่`), with real-time zoomed single-sticker and multi-column roll previews.
   - Outputs crisp vector SVG `JsBarcode` bars with exact `@page { size: <rowWidth>mm <height>mm; margin: 0mm !important; }` via Electron `printSilent({ format: 'a4', printerName })` (no `desktop/` client update required), browser print dialog, or exact-mm `jsPDF` download.
   - **2026-12-04 correction:** the silent `format: 'a4'` path printed BLANK stickers (Electron sends an A4 media size when `pageSize` is missing and Chromium ignores the CSS `@page` size with `marginType: 'none'`). Stickers now use the desktop `label` route (one exact-size page per row); this needs the new desktop client. See `docs/barcode-label-printing.md`.

5. **Sales Shifts Menu (`กะการขาย`, `/shifts`)**:
   - Renamed sidebar item **ประวัติการปิดกะ** to **กะการขาย**.
   - Fixed open-shift handling on `/shifts`: open shifts display **กำลังเปิดอยู่** and **ยังไม่ปิดกะ** (excluding open shifts from cash discrepancy KPIs), with a top highlight banner for currently active shifts and status filters (`กำลังเปิดอยู่`, `ปิดแล้ว (ทั้งหมด)`, `ตรงพอดี`, `เงินขาด`, `เงินเกิน`).
   - Added `cashMovements` to `GET /shifts/:id/summary` and `GET /shifts/history`, and built `ShiftDetailDialog.tsx` displaying opening cash, closing cash, payment channels, bank transfers, and the chronological drawer cash-in / cash-out table.

6. **Shift Summary Slip (`ShiftSummaryPdfModal.tsx`) Redesign**:
   - Consolidated POS transfer/QR sales and shift debt-collection transfers into **one unified section** (`เงินโอนเข้าบัญชีรวม`), eliminating the 3× repeated bank breakdown.
   - Displays **ชื่อบัญชี (`accountName`)** and **never** prints `accountNumber` (`เลขที่บัญชี`) on the slip (`formatSlipTransferAccountName`).
   - Increased base slip typography to `13px–15px` with generous section spacing and trimmed verbose lines.

## 2. Database Migration & Release Impact
- **New migration**: `backend/prisma/migrations/20261215000000_product_min_stock_alert/migration.sql` (additive nullable column `products.min_stock_alert`; applied automatically by `backend/scripts/prepare-database.js` on server update).
- **Desktop client (`desktop/`)**: Untouched — **no client PC update is needed**. Creating a server release (`v1.5.18`) delivers all changes to every terminal automatically.
