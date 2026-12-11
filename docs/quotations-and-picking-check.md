# Quotations, back-office orders, picking check, POS ค่าส่ง (2026-12-11)

The owner's requests (one message, 6 items; items 3–5 are in docs/app-icon.md and docs/order-item-line-order.md):

> 1. เอกสารใบเสนอราคา ที่สามารถเปลี่ยนเป็นบิลสั่งของของลูกค้าได้เลย โดยเอกสารนี้จะทำจากระบบหลังบ้าน
> 2. หน้าเช็คสินค้าตามใบจัดของ … ยิงสินค้า แล้วให้เช็คกับใบจัดสินค้าว่าตรงกันไหม ถ้าไม่ตรงกันให้เด้งข้อความเตือน และมีให้
>    2 ตัวเลือกคือ 1. ใช้สินค้านั้นทดแทนสินค้าในบิล (ให้เลือกว่าเป็นสินค้าตัวไหน) 2. ให้แสดงรูปสินค้าในบิลเตรียมของ (ให้เลือกว่า
>    จะให้แสดงรูปของสินค้ารายการไหน) แล้วก็ esc ออกเฉยๆ มีปุ่มให้ติ๊กเช็คได้ด้วยเผื่อสินค้าบางตัวไม่สามารถยิงบาร์โค้ดได้
> 4. เลขเป็นฟองกลมๆ สีแดง เตือนว่ามีลูกหนี้อยู่กี่คนที่เมนูหลังบ้าน
> 6. ปุ่มใส่ค่าส่งในหน้าขาย: เลือกสมาชิกแล้วใช้ค่าส่งของสมาชิกเป็นค่าเริ่มต้น แต่เปลี่ยนได้ ถ้าสมาชิกยังไม่ได้ตั้งค่าก็เด้งหน้าต่างให้ตั้ง
>    ก่อน ถ้าไม่มีสมาชิกก็กรอกเอง

Answers to the questions asked before building:
- Quotation: "ให้คล้ายๆ กับออเดอร์ไลน์แต่คนละเมนูเลยนะ แต่การทำงานคล้ายๆ กัน".
- Picking check: "ใช้ได้ทั้งออเดอร์ หน้าขาย line และออเดอร์ที่ได้จากการคีย์หลังบ้าน".
- Substitute: "เปลี่ยนสินค้า ใช้ราคาตัวใหม่".

## 1. ใบเสนอราคา → บิลสั่งของ

Menu (งานขาย & ลูกค้า): one item **ใบเสนอราคา & บิลสั่งของ** (`/quotations`, also current on `/customer-orders`,
`NavItem.also`) with two tabs on both pages (`components/quotations/OrderDocTabs.tsx`): **ใบเสนอราคา** `/quotations` and
**บิลสั่งของ (คีย์หลังบ้าน)** `/customer-orders`, both `POS_SELL`. Kept apart from ออเดอร์ออนไลน์ as the owner asked; one
item, not two, because the sales group had about 1 px to spare at 1366x768 (e2e 27). To make that one item fit,
ออกจากระบบ moved into the user name row of the sidebar footer and the brand header is 48 px (was 56).

- A **บิลสั่งของ** is an `OnlineOrder` with `source = 'BACKOFFICE'`, no LINE account (`line_user_id` NULL), number `SO…`
  (`shared/src/doc-number.ts` `BACKOFFICE_ORDER`). It is accepted at once (staff agreed the prices) and then follows the
  same steps as a LINE order: picking slip, เช็คของ, จัดของเสร็จ, (ส่ง), เสร็จ, payment in the POS (`posPayload`, note
  "บิลสั่งของ SO…"). No LINE message is ever sent for it (`notify` returns when there is no LINE account).
- `/online-orders` and `/customer-orders` are one component (`components/online-orders/OrdersBoard.tsx`) with
  `source` LINE / BACKOFFICE: list and counts are filtered by `?source=`; the LINE board keeps the link-request tab;
  the back-office board has "สร้างบิลสั่งของ". The shared counts store (sidebar badge, POS "บิลพัก · ออนไลน์ N")
  still counts every order, so a บิลสั่งของ waiting for payment shows in the POS like a LINE order.
- The order window (`OnlineOrderDetail`) shows "บิลสั่งของ (คีย์หลังบ้าน) จากใบเสนอราคา QT…" instead of the LINE
  name / notice, and the cancel reason label has no LINE wording.
- A **ใบเสนอราคา** (`quotations`, `quotation_items`; number `QT…`) has a customer (member or a typed name / phone),
  รับเองที่ร้าน / ร้านไปส่ง + ค่าส่ง + address, lines, note and "ยืนราคาถึง" (default today + 7 days; stored as the end of
  that Bangkok day). Status OPEN (รออนุมัติ) → CONVERTED or CANCELLED; only OPEN is editable.
- Prices: the unit's price at the customer's level (shared `price-level` rule; the editor shows it from the POS
  catalogue in memory, the server recomputes it), each line's price editable. Server: `OnlineShopService.staffLines`.
- "เปลี่ยนเป็นบิลสั่งของ" (`POST /quotations/:id/convert`): one บิลสั่งของ at the quoted prices, linked by
  `online_orders.quotation_id` (unique); refused when a line's product was deleted / closed. Audit
  `QUOTATION_CONVERT` / `QUOTATION_CANCEL`. The page then opens the new order on `/customer-orders?id=…`.
- A4 print: `components/quotations/QuotationPrint.tsx` in the fixed A4 frame (docs/a4-fixed-layout.md), shop
  header, customer + document boxes, lines, total in Thai words, validity, signatures ผู้เสนอราคา / ผู้อนุมัติสั่งซื้อ.
- One editor for both documents: `components/quotations/OrderDocEditor.tsx` (`QuotationEditor`,
  `BackofficeOrderEditor`). Keys: F2 add product, Ctrl+S save, Esc close (asks when there are unsaved changes).
- API: `GET/POST /quotations`, `GET/PATCH /quotations/:id`, `POST /quotations/:id/cancel`, `POST /quotations/:id/convert`,
  `POST /online-shop/backoffice-orders`, `GET /online-shop/orders|counts?source=LINE|BACKOFFICE`,
  `GET /online-shop/delivery-product`. Migration `20261227000000_quotations_backoffice_orders` (additive).

## 2. เช็คของตามใบจัดของ

One window (`components/picking-check/PickingCheckDialog.tsx`, store `lib/pos/picking-check-store.ts`, pure rules
`lib/pos/picking-check.ts`):
- POS: **F6** or the "เช็คของ" button (both layouts; on the list screen icon-only below 1280 px, the bottom bar has no
  room for one more label at 1093x614) checks the current bill. Back office: "เช็คของ" in the order
  window of a LINE order or a บิลสั่งของ (accepted and not paid; the picker who holds the order).
- Lines = the bill's goods (system service lines such as ค่าส่ง `SYS-…` are left out). A scan (SKU, unit / extra /
  pack barcode, Thai-keyboard text converted) counts base units on the first line of that product still short; a
  pack counts its size. ครบ = scanned ≥ quantity × pack size, or ticked by hand (checkbox; ↑↓ + Space). More than the
  bill shows "เกิน" in red with a warning.
- A product that is not on the bill opens **ไม่ตรงกับใบจัดของ**:
  1. ใช้สินค้านี้แทนสินค้าในบิล → choose the line → the line becomes the scanned product with the same quantity at the
     **new product's price** at the bill's level (POS: `cart-store.substituteLine`; order: PATCH of the order with that
     line without a price, other lines keep their agreed prices). The new line starts with this scan counted.
  2. ดูรูปสินค้าในบิล → choose the line → its photos (catalogue photos, else the cover; "ยังไม่มีรูป").
  - Esc closes only the alert. Keys: 1 / 2, then ↑↓ Enter or the line's number, Backspace back. Keys typed at
    scanner speed are never taken as a choice (a scan during the alert cannot pick a line).
- All lines ครบ in an order whose next step is จัดของเสร็จ: the window offers "จัดของเสร็จ".
- POS scanner: while the window is open every scan goes to the check, never to the cart (`routeScan` in
  `use-pos-controller.ts`, the scan box is blocked to it too). The scanner types into the window's own box.

## 4. Debtor bubble on the back-office menu

`Sidebar.tsx` / `SidebarRail.tsx`: red round bubble on "ลูกหนี้ & ค้างชำระ" = customers who owe money
(`GET /debts/credit-summary` `customerCount`, the same count as the POS "ลูกหนี้" button; `usePosDebtorCounts`).
Hidden when 0.

## 6. POS ค่าส่ง (F7)

`components/pos/DeliveryFeeDialog.tsx`, `lib/pos/delivery-fee.ts`, button "ค่าส่ง" in both layouts (list screen: next to
the bill discount "ลด ฿", both are bill amounts; classic: cart header). The list screen's bottom bar shows its button
icons from 1536 px (was 1280 px) so it stays on one line at 1366x768 with เช็คของ (e2e 64).
- No member: type the fee for this bill.
- Member with a fee (`customers.profile.deliveryFee`, the same value the LINE shop and the members page use): filled
  in, editable for this bill only.
- Member without a fee: the window is "ตั้งค่าส่งของสมาชิก"; the fee is saved on the member first, then added.
- The fee is one line of the system service product `SYS-DELIVERY-FEE` (no stock) at a fixed price
  (`cart-store.setDeliveryFeeLine`): a new one goes at the end, an existing one changes in place, 0 / "เอาค่าส่งออก"
  removes it. Desktop menu shortcuts keep F6 / F7 free (desktop/menu-shortcuts.js).

## Tests
- vitest `frontend/src/lib/__tests__/picking-check.test.ts` (scan matching, counting, substitute in the cart, fee line).
- backend e2e `store-flow.e2e-spec.ts` "bill lines, POS ค่าส่ง, quotations -> back-office orders".
- Playwright `71-quotations-picking-check-fee.spec.ts`: F7 walk-in / member / member without fee; F6 scanner scans,
  substitute, photo, Esc, tick; both POS layouts at the 3 sizes; quotation → A4 → convert → order window check with a
  saved substitute; LINE board without SO orders; debtor bubble. `13-keyboard-layout` / `21-table-layout` list the new menu item and
  checks the two new pages at the 3 sizes.

## Editor focus (2026-12-11)

The product / member pickers of `OrderDocEditor` give focus back to the editor's own buttons when they close
(`finalFocus` on `ProductPicker` / `CustomerPicker`); before, focus landed on the page behind and F2 / Ctrl+S did
nothing until a click. `ProductPicker` clears its search on each opening (also in the LINE order window).
