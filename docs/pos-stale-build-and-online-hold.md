# Online order hold made a second bill again; stale cashier pages (2026-12-30)

Owner, after v1.5.44: "แก้บิลออนไลน์ที่หน้า POS แล้วยังสร้างบิลใหม่ขึ้นมาอีก และเมื่อลบบิลที่มาจากออนไลน์ บิลที่แก้แล้ว
ปิดบิลไม่ได้ เตือนว่าบิลออนไลน์ถูกลบไปแล้ว" — and: can a cashier machine that was not refreshed after the update cause it?

## Causes

1. **Pages not refreshed after the update.** A POS page keeps running the code it loaded. Before v1.5.44
   (docs/pos-hold-online-order.md) "พักบิล" (F10) of an online order always kept a second, *local* held bill. A machine
   left open across the update still does that, and nothing told it to reload.
2. **The hold was refused when someone else held the picking claim.** v1.5.44 saved the hold with the normal order edit
   (`PATCH /online-shop/orders/:id`), which needs the claim (docs/online-order-claim.md). When another user was picking
   the order (or had accepted it), the edit was refused with 409, and the POS fell back to a local held bill — the
   same second bill.
3. **The local copy could not be paid after the order was cancelled.** It still carried `onlineOrderId`; checkout
   refused it ("ยังไม่ได้รับหรือถูกยกเลิกแล้ว"), and nothing let the cashier sell it as a normal bill.

## Fixes

- `StaleBuildBanner` (back-office layout, `lib/stale-build.ts`): every minute and on window focus the page reads
  `GET /api/version`. It remembers the server's build label from its first answer; a different label later means the
  server was updated. The POS then reloads by itself when the cart is empty and no dialog is open; otherwise (and on
  any other page, which may hold unsaved typing) a bar "ระบบอัปเดตเป็นรุ่นใหม่แล้ว … รีเฟรชตอนนี้" asks. The cart is
  kept in the browser, so a reload loses nothing.
- `POST /online-shop/orders/:id/pos-hold` `{ terminalId, items, deliveryFee? }` (POS_SELL): the hold from the machine
  the bill is open at (`posTerminalId` set by "เปิดบิล") saves even when someone else holds the picking claim; the
  picker keeps the claim. Another terminal is refused (409, "ถูกย้ายไปเปิดบิลที่เครื่อง …"); no terminal = the normal
  claim rules. The order keeps its price level; a READY order goes back to ACCEPTED when its lines change (as the
  edit does). `saveHeldOnlineOrder` uses it.
- Checkout of an online order that was cancelled or no longer exists answers 400 `code: 'ONLINE_ORDER_GONE'`.
  `PaymentModal` then asks "… ถูกยกเลิกไปแล้ว — ขายบิลนี้เป็นบิลปกติไหม?": "ขายเป็นบิลปกติ" removes the link from the
  cart (items, prices and customer stay) and the cashier pays again; "ยังไม่ขาย" leaves it.

## What the shop does with bills already stuck

- Refresh every cashier machine (F5 / close and open the app) after each update.
- A duplicate local held bill whose online order still exists: open the order from บิลพัก → ออเดอร์ออนไลน์ and pay
  that; delete the local copy.
- A held copy whose online order was deleted: with this fix, pay it and choose "ขายเป็นบิลปกติ". Until it ships, delete
  the held copy and key the sale again as a normal bill.

## Tests

- Backend store-flow: "POS "พักบิล" saves to the order even when someone else picks it …" (pos-hold vs PATCH 409,
  other terminal 409, picker keeps the claim, cancelled order → ONLINE_ORDER_GONE).
- Playwright `e2e/98-pos-hold-online-order.spec.ts` second test (hold with a picker's claim; cancelled order sold as
  a normal bill). Vitest `stale-build.test.ts`.
