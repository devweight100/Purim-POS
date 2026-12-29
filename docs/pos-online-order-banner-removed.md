# POS: no green bar over an opened online order

## Owner request (2026-12-29)

"แล้วหน้าต่างตอนเปิดบิลมาทำหน้า POS ก็มีแถบเขียวๆด้านบนเพื่ออะไรเปลืองพื้นที่หน้าจอมากๆเอาออกไป"

## What it was

`OnlineOrderCartBanner` (`components/online-orders/PosOnlineOrders.tsx`) was a full-width green strip on top of the sales
screen. It showed while an online order / บิลสั่งของ was open as the bill. It showed:

- "🛒 ออเดอร์ออนไลน์ … — รับชำระตามปกติ ระบบจะผูกบิลกับออเดอร์ให้อัตโนมัติ";
- the picking state;
- a "ล้างตะกร้า" button.

It is not the LINE chat alert (that bar shows only while customers' chats wait).

## Now

The strip is removed. Nothing about paying changes. The bill is still linked to the order when paid. What it showed
is still available elsewhere:

- **Order number:** in the bill note ("ระบุโน้ต"), e.g. "ออเดอร์ออนไลน์ WB-… (รับที่ร้าน)".
- **Picking state:** on each row of บิลพัก → ออเดอร์ออนไลน์ รอชำระ, before "เปิดบิล", and in the order window.
- **Clearing the cart:** the cart's own clear button (Ctrl+E).

## Tests

Playwright 15, 16, 43: after "เปิดบิล" there is no `pos-online-banner`, and the bill note holds the order number.

## Updates

Server update only (frontend). No migration, no desktop change.
