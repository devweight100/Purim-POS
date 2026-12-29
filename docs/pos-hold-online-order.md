# POS: holding an online order saves it back to the order

## Owner report (2026-12-29)

"แล้วเวลาเรียกบิลออนไลน์มาเปิดหน้า POS พอแก้ไขรายการแล้วกดพักบิล กลายเป็นเพิ่มมาอีกบิลนึงไม่ได้บันทึกทับอันเก่า"

## Cause

An online order / บิลสั่งของ is opened at the POS from บิลพัก → ออเดอร์ออนไลน์ รอชำระ (`loadOnlineOrder`). When the
cashier then held the bill (F10 / Ctrl+P / the hold button), `holdBill` treated the cart as an ordinary bill:

- it added a local held bill on this PC;
- the order on the server was not touched.

So the same sale showed twice: the order, still with its old lines, and a local held bill with the edits.

## Now

`holdBill` checks `onlineOrderId`. If the cart came from an online order:

- **Save:** the cart clears at once. The lines are written back to that order (`PATCH /online-shop/orders/:id`,
  `usePriceLevel: false`) by `saveHeldOnlineOrder` (`frontend/src/lib/pos/online-order-hold.ts`).
- **Prices and discounts:** the cart's own prices (typed prices included) and line discounts are saved.
- **Packs:** the `pkg-…` unit from a scanned pack is matched back to the product's pack unit.
- **Colour picks and notes:** colour / pattern picks are kept. The customers' line notes are kept from the order
  (the cart shows them only in the bill note).
- **ค่าส่ง:** a DELIVERY order takes its ค่าส่ง from the ค่าส่ง line in the cart. A PICKUP order has no ค่าส่ง.
- **Nothing changed:** nothing is written, so a "จัดของเสร็จ" order stays picked. Changed items on a picked order
  send it back to picking (the existing order-edit rule).
- **Messages:** a toast "บันทึกการแก้ไขลงออเดอร์ … แล้ว" or "พักออเดอร์ … แล้ว". No local held bill is added.
- **Refused save:** if the save is refused (someone else is picking it, it was paid or cancelled, offline), an error
  toast shows. The cart is kept as a local held bill, as before, so no edit is lost.
- **Not saved to the order:** bill discount, points and claims at the POS are not part of an order. Enter them
  again when taking payment.

## Tests

- **Unit test:** vitest `online-order-hold.test.ts` covers the body (prices, packs, ค่าส่ง, notes) and "unchanged =
  no write".
- **Playwright 98:** opens a member order (ราคา 2) at the POS, scans one more product, presses F10.
  - The order now holds both lines at ราคา 2 (270 + 50, total 590), with the customer's line note.
  - There is no local held bill, and the order is listed once.
  - Opening and holding again unchanged writes nothing.

## Updates

Server update only (frontend). No migration, no desktop change.
