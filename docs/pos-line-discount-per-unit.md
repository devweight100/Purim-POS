# POS line discount = discount PER UNIT (2026-12-02)

Owner request: "ส่วนลดในหน้าขาย ที่มีให้ใส่ในบรรทัดแต่ละรายการสินค้า ต้องหมายถึง ส่วนลดต่อหน่วย"

## Rule (shared/src/pricing.ts, one place)

| Kind (`discountType`) | Meaning | Line discount |
|---|---|---|
| `baht` | baht off **each** charged unit | `min(round(value × chargeable qty), price × chargeable qty)` |
| `percent` | percent of the line (same as percent per unit) | `price × chargeable qty × value / 100` (unchanged) |
| `baht_line` | **legacy only**: baht off the whole line (the meaning before this round) | `min(value, price × chargeable qty)` (the old rule) |
| `none` | no discount | 0 |

- Chargeable qty = quantity − claimed (free replacement) units (`chargeableQty`). Claimed units are free and get no per-unit discount.
- A per-unit baht discount above the unit price is refused by every entry point (`validateDiscount(type, value, unitPrice)`; the store also clamps it to the unit price as a last line of defence). The shared cap at the line value stays.
- `cartLineDiscount`, `cartLineTotal`, `cartTotals`, `checkoutLineDiscount` all follow the new rule, so the cart, the payment dialog, held bills, the delivery note, the receipt and the checkout payload agree.
- `lineDiscountNote(line)` (shared) gives the display text "ลด ฿5.00 × 3 = ฿15.00" / "ลด 10% = ฿36.00" / "ลดทั้งรายการ ฿10.00".

## Server

The checkout payload never carried the discount kind: each line sends `unitPrice`, `quantity` and `discountAmount` = the **total** baht off the line (`checkoutLineDiscount`). The server stores that total (`order_items.discount_amount`) exactly as before. So:

- stored orders, reports, returns, receipts / reprints of past bills are unchanged;
- old offline-outbox payloads (already holding the final `discountAmount`) are accepted and mean the same thing;
- the approval checks already work on the effective price: below cost uses `(qty × price − line discount) / base qty` per base unit, the discount limit uses the total line discount / gross, the price floor and wholesale steps judge the unit price before discount (unchanged). No server code change was needed; backend e2e covers a per-unit discount with qty > 1 and a legacy payload.
- Bill edit from history (`PATCH /orders/:id`) only changes payment method / note; "แก้ไขรายการ" loads the lines into the POS cart, where the new rule applies. Server orders do not carry `discountType/discountValue` (the stored per-unit value is named `lineDiscountType/lineDiscountValue` and is display-only), so nothing old is re-applied.

### Stored per-unit value (2026-12-03, migration `20261216000000_order_item_line_discount_kind`)

Additive columns `order_items.line_discount_type` (`baht` | `percent`) and `order_items.line_discount_value` (Decimal 12,2), both nullable.

- The POS (`PaymentModal`) now also sends `discountType` / `discountValue` on each baht / percent line; the offline outbox stores the whole checkout payload, so queued sales carry the fields too.
- The server still trusts and recomputes only the **total** (`discountAmount`). It keeps the per-unit value only when shared `recordedLineDiscount(...)` agrees: kind `baht` or `percent`, value > 0 with at most 2 decimals, not above the entry cap, and `checkoutLineDiscount` of that value equals the stored line discount (within half a satang). Anything else (legacy `baht_line`, inconsistent value, old payloads without the fields) is stored as `null` = "total only".
- `/orders/:id` and the `/orders` list rows return `lineDiscountType` / `lineDiscountValue`.
- Display: shared `recordedLineDiscountNote({type, value})` ("฿5.00/หน่วย", "10%"); frontend `orderLineDiscountNote` (receipt-mapper) feeds every reprint: 80 mm, A4 receipt / tax invoice / itemized billing note, delivery note, the `/orders` history detail, the POS Ctrl+H history items and the mobile bills tab ("ส่วนลด -฿15.00 (฿5.00/หน่วย)", `LineDiscountText`). Old bills (null) show only the total.
- The history detail line total now uses the stored line total (after the line discount); before, it showed qty × price.

## Old data with the old meaning (held bills, persisted cart, outbox, online orders)

- **Marker**: every cart line written by this version with a baht discount carries `discountPerUnit: true`. A `baht` line **without** the marker was stored by an older version (held bill on the terminal, the persisted cart in `localStorage`, another tab of an older page).
- **On load** (`sanitizePersistedCart` → `migrateLegacyLineDiscount`, shared):
  - if `value / chargeable qty` is a whole satang amount that gives back exactly `value` (e.g. 30 on qty 3 → ฿10/unit), the line becomes a per-unit `baht` discount (same total);
  - otherwise (e.g. 10 on qty 3) it becomes `baht_line` with the same value, so the bill total is **never** changed. The line then shows "ลดทั้งรายการ ฿10.00 (บิลเก่า)". Typing a new discount on that line turns it into a per-unit discount.
  - `percent` / `none` lines: nothing to change (the marker is added).
  - The conversion runs in memory on every load (it is idempotent); `localStorage` gets the converted, marked line on the next cart write (hold, recall, any edit).
- Bills repeated / edited from the sales history: server orders carry no `discountType/discountValue` (only the stored total, plus the display-only `lineDiscountType/lineDiscountValue` since 2026-12-03); records that do (older local copies) go through `storedLineDiscount` (marked -> per unit, unmarked -> same conversion).
- **Offline outbox** (IndexedDB): holds the finished checkout payload with the total `discountAmount` per line; nothing to convert.
- **Online orders**: online order lines have no line discounts (`online-order-cart.ts` sets `none`); nothing to convert.
- A page still running the OLD code (not reloaded after the server update) would read a per-unit value as a line total; the POS reloads after the server update, so this window is short. Reload the POS on each terminal after updating the server.

## Where it is entered and shown

- Entered: F3 dialog (`ItemEditPopup`, both layouts) "ส่วนลด/หน่วย (บาท หรือ %)" with a live "ลด ฿5.00 × 3 = ฿15.00" line; list layout discount cell + numpad (title "ส่วนลด/หน่วย", subtitle with unit price limit); the column header reads "ส่วนลด/หน่วย". The bill edit from history goes through the same cart.
- Shown: list layout cell shows the per-unit value (select "฿/หน่วย" / "%") and, under it, "ลด ฿5.00 × 3 = ฿15.00"; touch layout badge "ลด ฿5.00 × 3 = ฿15.00"; 80 mm receipt line "ส่วนลด (฿5.00/หน่วย)" `-15.00` (fresh receipts; reprints of server bills show "ส่วนลด" with the total, the per-unit value is not stored); A4 receipt discount column total with "(฿5.00/หน่วย)" under it; delivery note slip and A4 the same way.

## Tests

- shared `shared/test/pricing.spec.ts`: per unit, claimed units, decimal qty, cap, percent, entry limits, display notes, legacy conversion (incl. a brute-force check that every conversion keeps the old line total).
- frontend vitest `cart-pricing.test.ts` (store, validation, persisted/held legacy bills, history copies), `delivery-note.test.ts`.
- backend e2e `store-flow.e2e-spec.ts` "POS line discount is per unit": stored totals for 5 × 3, legacy payloads (incl. a raw old-outbox shape), BELOW_COST / DISCOUNT_LIMIT on the effective price, over-the-line refusal.
- backend e2e: the stored kind / value come back on `/orders/:id` and the list; inconsistent, legacy `baht_line`, above-unit-price and old payloads store null.
- shared `pricing.spec.ts` "stored per-unit line discount"; frontend `receipt-mapper.test.ts` per-unit notes on reprints.
- Playwright `54-a4-fixed-layout.spec.ts`: a reprint from the bill history (detail, 80 mm, A4) shows "฿5.00/หน่วย".
- Playwright `53-line-discount-per-unit.spec.ts`: keyboard entry on a qty-3 line, line + receipt + stored order, refusal above the unit price, held bill after reload, a bill held with the old meaning keeps its total.

## Not done

- Bills sold before 2026-12-03 have no stored per-unit value (null); their reprints show only the line total.
- "แก้ไขรายการ" from history still loads the stored total, not the per-unit kind, into the cart.
