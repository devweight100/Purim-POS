# Member purchase report

Owner request (2026-12-21): "เพิ่มรายงานที่สามารถดูยอดซื้อของสมาชิกแต่ละคน" (add a report of each member's purchases).

## Where

Back office → รายงาน & สถิติธุรกิจ → **5. วิเคราะห์ลูกค้า & อายุหนี้** (`/reports/customers`). The existing customers tab already had one row per buyer of the period (bills, spending net of returns, average, points, debt, last purchase). The report extends that tab; there is no new page.

## What changed

- **แสดง: ลูกค้าทั้งหมด / เฉพาะสมาชิก**
  - "เฉพาะสมาชิก" drops the walk-in row "ลูกค้าทั่วไป" (bills without a member).
  - Server: `GET /reports/tabs?tab=customers&list=members` (`all` is the default; any other value → 400).
  - The totals footer, paging, sort, search and the Excel/CSV export (`list` is passed through) follow the filter.
- **Member name → purchase detail** (`components/reports/MemberPurchasesDialog.tsx`)
  - A registered member's name in the table is a button (Tab + Enter, or click). It opens their purchases for the **same period** as the page (วันนี้ … ทั้งหมด, กำหนดเอง).
  - Tiles: number of bills, net spending, average per bill, outstanding debt now.
  - A line under the tiles: sales before returns, returns, first and last purchase in the period. The header shows code, phone and points.
  - Views (keys **1 / 2 / 3**):
    - สินค้าที่ซื้อ — product + unit, quantity net of returned pieces, number of bills, amount, last bought. Sorted by amount.
    - รายการบิล — bill no., date/time, lines, payment methods, bill total, returned, net. Newest first.
    - ยอดรายเดือน — Bangkok month, bills, net spending. Footer = the summary.
  - Esc closes and the focus returns to the name.
  - Lists stop at 200 rows (`MEMBER_PURCHASE_ROWS`) with a note "แสดง 200 … จากทั้งหมด N".

## Figures (`memberPurchasesSql` in `backend/src/reports/report-sql.ts`)

The rule is the customers tab's, so the detail's "ยอดซื้อสุทธิ" equals the member's "ยอดซื้อสะสมรวม" row for the same period:

- **Which bills count:** a bill counts when it is not VOIDED or REFUNDED and its `created_at` is in the period. ALL its partial returns are subtracted (`order_returns.refund_amount`, or `orders.returned_amount` for old bills).
- **Product quantity:** quantity in the unit sold minus the returned quantity of that line.
- **Product amount:** line total × (bill total / bill subtotal) − refund of that line. This spreads the bill discount, as in best sellers. The product amounts add up to the net spending.
- **Debt:** the outstanding debt is the member's unpaid debt now, whatever the period.

API: `GET /reports/member-purchases?customerId=…&range=…&start=…&end=…`.

- Requires VIEW_REPORTS. The range values are those of `/reports/tabs`.
- 400: missing customerId, `GENERAL`, or a bad range or date. 404: unknown member.
- Returns: `customer`, `summary`, `monthly`, `bills {total, limit, items}`, `products {total, limit, items}`.

No migration. Server update only, no desktop change.

## Tests

- Backend e2e `reports: member purchases` (store-flow) covers:
  - a member with a discounted bill and a partial return, an older credit bill, a voided bill, another member and a walk-in bill;
  - the summary, monthly, bills and products figures for 30 days, all time and a custom day;
  - equality with the customers-tab row; the members-only list; the 400/404/401 answers.
- vitest `reports-service.test.ts`: the query strings.
- Playwright `e2e/85-member-purchase-report.spec.ts`:
  - members-only request and no walk-in row;
  - opening a member with Enter; tiles, products, bills and monthly figures; keys 2 and 3; Esc returns focus;
  - no sideways scroll and spacing rules at 1366×768, 1920×1080, 1093×614.
