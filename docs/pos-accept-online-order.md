# POS: รับงาน online orders on the sales screen (2027-01-01)

> "ทำให้กดรับงานออนไลน์ได้ที่หน้า POS เลย"

Before: the POS's red bar (docs/pos-online-order-alert.md) only opened the order in ออเดอร์ออนไลน์ (Alt+O). To accept
it the cashier left the sales screen, pressed รับงาน there, and came back.

## Now

- The red bar has **"รับงาน (Alt+A)"** first, then "เปิดออเดอร์ (Alt+O)" as before. Alt+A works anywhere on the sales
  screen except while a dialog is open, like Alt+O.
- It opens a window (`components/online-orders/PosAcceptOnlineOrder.tsx`, testid `pos-accept-online`) with the oldest
  waiting order:
  - order no., มารับเอง / ให้ร้านไปส่ง, customer and phone;
  - each line with quantity, total, colour / pattern picks and the customer's line note (amber "โน้ต: …");
  - the delivery address and the order note;
  - the total (with the fee for delivery).
- **Enter = รับงาน.** The same server call as the ออเดอร์ออนไลน์ window (`POST /online-shop/orders/:id/accept`): the
  prices stay as ordered, the order moves to รับแล้ว and the customer gets the LINE notice as before.
- **Delivery needs its fee:** the field starts with the order's fee or the member's usual fee; empty means the focus
  goes there. Enter without a fee says "กรุณาใส่ค่าส่งก่อนรับงาน" and nothing is sent.
- After accepting: toast "รับงาน <no> แล้ว — ต่อไป: จัดของ · รับเงินได้ที่ บิลพัก › ออนไลน์". The bar moves on to the next
  waiting order, or goes away.
- Accepted / cancelled on another machine meanwhile: the server's message shows in the window, nothing changes.
- **"ดูเต็มหน้า"** opens the full order window (to edit items, reject, claim, print the picking slip).
- The cart is not touched.

Who: POS_SELL (same as the bar and the ออเดอร์ออนไลน์ page). No server change, no migration, no desktop change.

## Tests

- Playwright `103-pos-accept-online-order`:
  - pickup: Alt+A, line note shown, Enter accepts, the bar moves on;
  - delivery: fee focus, the message without a fee, fee 40 saved with the total;
  - accepted elsewhere meanwhile: the message is shown; ดูเต็มหน้า opens the order;
  - the bar's buttons and the window's รับงาน fit 1366×768, 1920×1080 and 1093×614.
- `82-pos-online-order-alert` still passes (Alt+O, ×, count, title).
