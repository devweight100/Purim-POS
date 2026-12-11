# Bill lines keep their order (2026-12-11)

> "ทำไมค่าส่งในบิลลูกค้าบางครั้งถึงเด้งขึ้นไปอยู่รายการแรกทั้งๆ ที่ทำไว้รายการสุดท้าย"

## Causes (two)
1. **POS cart** (`frontend/src/lib/cart-pricing.ts` `calculateSmartRollupAndPricing`): after every change the cart is
   re-priced. Lines with their own price (typed price, fixed price such as ค่าส่ง or an online order line, line
   discount, claimed units) were put first and the re-priced lines after them. Adding any product after the ค่าส่ง
   line moved ค่าส่ง to the top.
   - Fix: every output line keeps the place of the line it came from (a rolled-up pack group at its first line).
2. **Saved bills** (`order_items`): there was no order column, and the bill was read in whatever order PostgreSQL
   returned the rows. After a row is updated (edit, return, claim) it can come back first.
   - Fix: migration `20261226000000_order_item_line_no` adds `order_items.line_no` (nullable, additive). Checkout
     writes 0, 1, 2… in cart order. Every read of a bill's lines orders by `line_no` (`ORDER_ITEMS_IN_BILL_ORDER` in
     `backend/src/orders/order-item-order.ts`): orders, returns, reports, debts, documents, claims.
   - Bills saved before the migration have NULL and keep the old behaviour (NULLs last).

## Tests
- vitest `cart-pricing.test.ts`: "every line keeps its place…", "adding products to the cart keeps a ค่าส่ง line where
  it was" (both fail on the old code). `cart-last-touched.test.ts` now expects a discounted line to stay in place.
- backend e2e `store-flow.e2e-spec.ts`: bill lines come back in cart order, also after an UPDATE moved a row in storage.
- Playwright 71: ค่าส่ง stays the 3rd line after more goods are scanned.
