# Sales Bill History Visual Priority (`ชื่อลูกค้า · ยอดเงิน · วันที่ เวลา`)

Date: 2026-12-01

## Owner Request

> "หน้าแสดงประวัติบิลขาย ให้ความสำคัญกับชื่อลูกค้า ยอดเงิน วันที่ เวลา เลขที่บิลไม่สำคัญ"

Confirmed choices (`ask_question`):
1. **Scope**: All 3 sales bill history views — mobile summary (`/m` tab `"บิล"`), back-office orders page (`/orders`), and POS sales history modal (`Ctrl+H`).
2. **Bill number (`เลขที่บิล`)**: Keep showing it for reference and search, but visually de-emphasize it (muted small text on the bottom line on mobile, and a muted trailing column before the action buttons in tables).

## Changes Made

1. **Mobile Summary — `/m` Tab `"บิล"` (`frontend/src/components/mobile/BillsTab.tsx`)**:
   - **List row (`[data-testid="bill-row"]`)**:
     - Top line: **ชื่อลูกค้า** (`17px` bold dark text for named customers; `ลูกค้าทั่วไป` in `slate-600`) paired with **ยอดเงิน** (`19px` black tabular amount on the right).
     - Middle line: **วันที่ / เวลา** (`15px` semibold dark tabular text) + payment channel.
     - Bottom line: **เลขที่บิล** (`เลขที่บิล INxxxx-xxxx`) in quiet `12.5px` `slate-400` text.
   - **Read-only bill detail (`BillDetail`)**: Header and top summary card highlight customer name, net total (`22px` black), and date/time first, placing `เลขที่บิล` at the bottom in `13px` muted text.
   - Search placeholder updated to `"ชื่อหรือเบอร์ลูกค้า / เลขที่บิล"`.

2. **Back-Office Sales History — `/orders` (`OrdersTable.tsx`, `OrdersToolbar.tsx`, `OrderDetailDialog.tsx`)**:
   - Reordered table columns to lead with **`ลูกค้า / ผู้ซื้อ`** (semibold dark for named customers) → **`ยอดสุทธิ`** (bold right-aligned tabular amount) → **`วันที่ / เวลา`** (medium dark tabular text) → `ชำระโดย` → `รายการ` → `สถานะ` → **`เลขที่บิล`** (trailing column in `12px` `slate-400` text) → `พิมพ์ / จัดการ`.
   - Kept all `<TableHead>` / `<TableCell>` outer styles compliant with `.tbl` (`docs/ui-style.md` / `28-style-pass.spec.ts`), applying emphasis and de-emphasis classes to inner spans.
   - Updated `OrderDetailDialog` top summary box to 3 columns (`ชื่อลูกค้า`, `ยอดสุทธิ`, `วันที่ / เวลาขาย`) with `#INxxxx-xxxx` muted in the header.
   - Updated `OrdersToolbar` search placeholder to `"ค้นหาชื่อลูกค้า, สินค้า หรือค้นหาตามเลขออเดอร์..."`.

3. **POS Sales History Modal — `Ctrl+H` (`frontend/src/components/pos/OrderHistoryModal.tsx`)**:
   - Reordered columns to match `/orders`: **`ลูกค้า`** → **`รวมทั้งสิ้น`** → **`วันที่ / เวลา`** → `ชำระเงิน` → `รายการ` → **`เลขที่บิล`** (muted `12px` `slate-400`) → `เครื่องมือ`.
   - Fixed `getPaymentBadge` so credit sales (`CREDIT_DEBT` / `CREDIT_NOTE`) display **`เงินเชื่อ`** instead of falling through to `โอนเงิน`.
   - Updated search placeholder to `"ค้นหาชื่อลูกค้า, ค้นหาเลขที่บิล..."`.

## What Was Not Done

- No backend API or database schema changes (no migration).
- No changes under `desktop/` (no desktop client update required).
