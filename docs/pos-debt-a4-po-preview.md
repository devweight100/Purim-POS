# POS `Ctrl+M` Fix, Debtor & Held-Bill Badges, A4 Receipts / Billing Notes, and PO A4 Pagination

## Overview
This round resolves five daily shop-floor pain points reported by the owner:

1. **`Ctrl+M` on POS flashed and immediately closed**: Pressing `Ctrl+M` on the sales screen opened the member picker (`CustomerSelectModal`) for a split second and immediately closed it.
2. **POS Debtor button (`ลูกหนี้`) with notification badge**: Added a dedicated `ลูกหนี้` button on both POS Touch Screen and List View layouts with a Facebook-style red corner count badge showing how many debtors currently owe money (`customerCount`, hidden when `0`).
3. **POS Held-Bill notification badge (`ดูบิลพัก / พักบิล`)**: Added a Facebook-style red corner count badge on the held-bills button showing `cart.heldBills.length` (hidden when `0`), while keeping payable online orders displayed separately (`· ออนไลน์ N`).
4. **A4 Receipt (`ใบเสร็จขนาด A4`) & A4 Billing Note (`เอกสารวางบิล ขนาด A4`)**: Surfaced A4 receipt buttons across POS and back-office touchpoints, and implemented **both** A4 billing note formats requested by the owner:
   - **Multi-bill Customer Summary Billing Note (`ใบวางบิลรวมหลายบิลค้างชำระ`)** — `BillingNoteA4Modal.tsx`
   - **Single-bill Itemized Billing Note (`ใบวางบิล / ใบแจ้งหนี้รายบิล แสดงรายการสินค้า`)** — `ReceiptA4PdfModal.tsx` (`documentKind: 'billing_note'`)
5. **Purchase Order A4 Preview Overflow (`เอกสารสั่งซื้อ ล้นเกินกระดาษ`)**: Refactored `PurchaseOrderPdfModal.tsx` to use fixed-width A4 table columns (`table-fixed` inside `192mm` printable width), clear header spacing (`pr-16` away from the dialog `X` button), and explicit `210mm × 297mm` `.a4-page` pagination inside `.a4-preview-stack`.

---

## Root Causes & Technical Decisions

### 1. Why `Ctrl+M` Flashed Open and Disappeared
Two separate causes compounded each other:
- **Duplicate `keydown` listener in `PosListLayout.tsx`**: `POSPage` already mounts `usePosKeyboard` on `document` for **all** POS view modes (`touch_screen` and `list_view`). However, `PosListLayout.tsx` ALSO mounted its own `window.addEventListener('keydown', ...)` without checking `dialogs.keyboardBlocked` or `e.repeat`. In `list_view` (or when `Ctrl+M` repeated after Windows' ~250 ms key-repeat threshold), `onSelectCustomer()` toggled `showCustomerSelect` from `false -> true` and immediately `true -> false`.
- **Stale closure toggle**: `setShowCustomerSelect` in `use-pos-dialogs.ts` wrapped a plain boolean value instead of accepting a functional updater, and `usePosKeyboard` lacked `!e.repeat` guards on toggle shortcuts (`F8`, `Shift+F8`, `F9`, `F10`/`Ctrl+P`, `F12`, `Ctrl+H`, `Ctrl+M`, `Ctrl+E`).

**Fix**:
- Removed the duplicate `window` `keydown` listener from `PosListLayout.tsx` so `usePosKeyboard` is the single source of truth for POS shortcuts.
- Added `!e.repeat` guards to modal/action shortcuts in `use-pos-keyboard.ts`.
- Updated `setShowCustomerSelect` in `use-pos-dialogs.ts` to support functional updates cleanly.

### 2. POS Debtor Button & Notification Badges (`PosCountBadge`, `debtor-counts.ts`)
- Created `PosCountBadge.tsx` (`aria-hidden="true"`, hidden when `count <= 0`, `99+` cap) so button accessible names remain intact for keyboard / screen-reader / Playwright queries (e.g. `/^บิลพัก/` when cart is empty).
- Created `useDebtorCounts` / `usePosDebtorCounts` (`frontend/src/lib/pos/debtor-counts.ts`) backed by `GET /debts/credit-summary` (`customerCount` and `billCount`). Polling/realtime listeners run **only** while `/pos` is mounted and clean up on unmount (preserving the zero-background-traffic guarantee on back-office pages), and use a quiet `fetch` guarded by `navigator.onLine !== false` so passive badge checks never trigger `ClientDbSync`'s global offline banner (`ติดต่อฐานข้อมูลไม่ได้`) during offline POS selling.
- Refreshes debtor counts automatically after POS checkout close, `F5` manual refresh, debt settlement (`recordDebtPayment`), and debt receipt cancellation (`cancelDebtPayment`).
- **Backend SSE loop fix (`backend/src/debts/debts.service.ts`)**: `markOverdueDebts()` (called by `GET /debts` and `GET /debts/credit-summary`) previously ran an unconditional `UPDATE customer_debts` even when `0` rows matched, causing `PrismaService`'s SQL write observer to broadcast a `debt` SSE event on every summary read. `markOverdueDebts()` now checks `count(where) > 0` before running `updateMany`, eliminating false `debt` SSE broadcasts.
- Tuned `pos-top-bar` spacing (`gap-btn`) in `ClassicProductPanel.tsx` so adding `ลูกหนี้` keeps the top bar single-row (`< 80px` height) at `1366×768` and `1093×614` with zero horizontal scroll.
- Unmounted `HeldBillsSheet` immediately when `open` becomes `false` and focused `focusScanBox()` on recall (`HeldBillsSheet.tsx`, plus excluding closing `[data-ending-style]` / `[data-closed]` popups in `anyDialogOpen()` in `use-pos-scan-burst.ts`) so Base UI's sheet exit transition never leaves the POS screen `inert` during an immediate barcode scan, and made passive Sonner status toasts click-through (`sonner.tsx` `pointer-events-none [&_button]:pointer-events-auto`) so bottom-right scan toasts never block clicks/taps on `ชำระเงิน`.

### 3. A4 Receipt & Dual-Format A4 Billing Notes
- **Stacked sibling dialog `Escape` (`frontend/src/lib/dialog-stack.ts`)**: When an A4 preview or billing note modal opens as a sibling `<Dialog>` over an open parent modal (such as `PosDebtSelectModal`, `DebtReceiptPdfModal`, `OrderHistoryModal`, or `PaymentModal`), Base UI's focus guard can hold focus in the lower dialog so `Escape` fires on the lower dialog instead of the top one. `useDialogStack` now forwards `Escape` to the topmost stacked dialog and uses a microtask-scoped guard (`escapeHandledThisTurn`) so one `Escape` press closes exactly one layer while rapid sequential `Escape` presses each close their own layer.
- **Backend lookup (`backend/src/debts/debts.service.ts`)**: Updated `getDebtDetails(id)` to match `OR: [{ id }, { orderId: id }]` so `GET /debts/:orderId` works seamlessly whether called with `customer_debts.id` or `orders.id` (allowing staff with `MANAGE_DEBTS` to print itemized A4 billing notes and A4 receipts without needing separate order-management permissions).
- **Multi-bill Customer Summary Billing Note (`BillingNoteA4Modal.tsx`)**:
  - Accessible from `/debts` (`ออกใบวางบิลรวม (A4)`), `/orders` credit history, and POS `ลูกหนี้` (`PosDebtSelectModal`).
  - Fetches owing customers (`GET /debts/owing-customers`) and unpaid bills (`GET /debts?statusGroup=owing&customerId=...`), lets the user check/uncheck bills, enter an optional payment appointment date (`วันนัดชำระ`) and note, toggle `ต้นฉบับ / สำเนา`, and paginates across explicit `210mm × 297mm` `.a4-page` sheets with Thai Baht words and `ผู้รับวางบิล / ผู้วางบิล` signatures.
- **Single-bill Itemized Billing Note (`ReceiptA4PdfModal.tsx` + `debt-a4-helpers.ts`)**:
  - Extended `ReceiptA4Data` with `documentKind?: 'receipt' | 'billing_note'`, `dueDate`, and `paidAmount`.
  - When `documentKind === 'billing_note'`, renders `ใบวางบิล / ใบแจ้งหนี้ (BILLING NOTE / INVOICE)` with an explicit `ไม่ใช่ใบเสร็จรับเงิน` badge, due date, total / paid / net outstanding balance, and `ผู้รับวางบิล / ผู้วางบิล` signatures.
- **A4 Receipt touchpoints added**:
  - POS payment success (`PaymentModal.tsx` — `ใบเสร็จ A4` / `ใบวางบิล A4`, pausing the 5-second auto-close while the A4 preview is open)
  - 80mm slip preview toolbar (`ReceiptPdfModal.tsx` — `ใบเสร็จ A4` button)
  - POS `Ctrl+H` sales history (`OrderHistoryModal.tsx` — direct `A4` button + tools menu item)
  - `F3` universal document search (`UniversalDocumentSearchModal.tsx` — `พิมพ์ A4` button on orders + debt rows)
  - POS & back-office debt settlement slip (`DebtReceiptPdfModal.tsx` — `ใบเสร็จ A4` button)
  - Back-office `/debts` & `/orders` (`DebtHistoryModal.tsx`, `OrdersTable.tsx`, `OrderDetailDialog.tsx`), with `data-mid="hide"` on `/debts`'s `ลำดับ` column so adding the 3rd action button (`วางบิล` / `ใบเสร็จ A4`) keeps `/debts` overflow-free inside `1366×768` (`tbl-wrap = 1068px`) even with 4-digit amounts and `ชำระบางส่วน` chips.

### 4. Purchase Order A4 Preview & Print Pagination (`PurchaseOrderPdfModal.tsx`)
- **Root causes of overflow**:
  1. Sticky header lacked right padding (`pr-14`), causing `DialogContent`'s `X` close button to overlap `ดาวน์โหลด PDF`.
  2. Narrow modal (`max-w-4xl` = `896px`) squeezed `210mm` preview sheets.
  3. Auto-layout table (`<table>` without `table-fixed`) allowed 8–9 columns (13-digit SKU + supplier code + description + pack qty + unit cost + discount + VAT + line total) to exceed `210mm` horizontally.
  4. Rendering all PO items inside a **single** `.a4-page` div caused >12 items to overflow `297mm` in preview and lose top/bottom margins on page 2+ when printed (`@page { size: A4 portrait; margin: 0 }`).
- **Fix**:
  - Exported `paginatePoRows` to split PO line indexes across explicit `210mm × 297mm` `.a4-page` sheets inside `.a4-preview-stack` (full store/supplier/PO header on page 1, compact continuation header on page 2+, summary + Thai Baht words + signatures on the final page).
  - Applied `table-fixed` with explicit column widths (`32px`, `88px`, optional `76px`, fluid description with `break-words`, `64px`, `68px`, `64px`, optional `58px`, `82px`) inside `p-[9mm]` so total width strictly fits within `210mm`.
  - Added automatic `GET /purchase-orders/:id` hydration when opened from a list row whose items do not yet carry `docName` / `docCode`.

---

## What Was Not Done / Preserved Constraints
- **No database schema changes**: All Round 2 features use existing tables and columns (zero new Prisma migrations).
- **No `desktop/` changes**: Electron print routing already routes `.a4-page` / `'a4'` jobs to the A4 printer path and 80mm thermal jobs to the raster printer path; client PCs do not need a desktop app reinstall.
- **No receipt sequence consumption on billing notes**: Printing or downloading an A4 billing note (multi-bill or itemized) is read-only and never allocates a receipt number, records a payment, or mutates stock/debt balances.
