# POS: new online order alert (แจ้งเตือนออเดอร์ออนไลน์ที่หน้าขาย)

## Owner request (2026-12-21)

"เพิ่มแจ้งเตือนเมื่อมีออเดอร์ออนไลน์ให้หน้าขายเห็นด้วย"

Before: the POS played a chime and showed a toast for 10 s. If nobody was looking, the toast was gone and nothing on the
sales screen said an order was waiting. The "บิลพัก · ออนไลน์ N" button only counts orders that have already been
accepted and wait for payment.

## What the POS shows

`components/online-orders/PosOnlineOrderAlert.tsx`, mounted at the top of `/pos` (touch and list layouts):

- A red bar (`role="alert"`, testid `pos-online-alert`) stays on screen while any online order is in status
  **ใหม่**. This covers LINE shop orders and back-office orders that wait for the shop to accept them.
  - It shows: "มีออเดอร์ออนไลน์ใหม่ N รายการ รอร้านรับ".
  - Under that, the oldest waiting order: order no. · customer · มารับเอง / ให้ร้านไปส่ง · total.
- **"รับงาน (Alt+A)"** accepts the oldest order right on the sales screen (2027-01-01, docs/pos-accept-online-order.md).
- **"เปิดออเดอร์ (Alt+O)"** opens that order in ออเดอร์ออนไลน์ (`/online-orders?id=…`). The cart is kept (it is
  saved locally) and is there again on return to the POS. Alt+O works anywhere on the sales screen except while a
  dialog is open.
- **×** hides the bar until another order comes in.
- The bar goes away by itself once every new order is accepted or rejected, on any machine. Updates arrive in real
  time over the existing `onlineOrder` events, with a 60 s poll as a fallback.
- Sound: the chime plays when an order arrives, as before. While the bar is open it chimes again every 2 minutes
  (`POS_ONLINE_REMIND_MS`).
- The window / tab title starts with "(N) ออเดอร์ออนไลน์ใหม่ ·", so the order shows on the taskbar even when the
  POS is behind other windows.
- On the POS the 10 s toast for new orders is off (`OnlineOrderWatcher newOrderToast={false}`); the bar replaces it.
  The back office keeps the toast and the sidebar badge. LINE link requests still toast on both.

Who sees it: users with POS_SELL, the same permission as the ออเดอร์ออนไลน์ page and `GET /online-shop/counts`.

## Settings / updates

- Nothing to set. The bar shows only while the online shop has new orders.
- Server update only (frontend). No migration and no desktop change. Alt+O is free in the desktop app's menu.
- The browser may block the chime until someone has clicked or typed on the page once. This was already true before.

## Tests

- Playwright `e2e/82-pos-online-order-alert.spec.ts`:
  - an order placed while the POS is open shows the bar with the count, the oldest order and the title;
  - the bar fits 1366×768, 1920×1080 and 1093×614 with the pay button still on screen;
  - × hides it and the next order brings it back;
  - Alt+O and the button open the order;
  - rejecting every new order elsewhere clears the bar and the title.
