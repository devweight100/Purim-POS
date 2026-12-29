# Online orders: member price level when the member is known later

## Owner report (2026-12-29)

"ระดับราคาที่ตั้งไว้ก็ไม่ทำงานตอนลูกค้าสั่งออนไลน์ พอมาเปิดบิลหน้า pos ระดับราคาก็ยังไม่ทำงานเหมือนกัน"

## What was checked (whole path)

- **LINE shop:** prices come from the member linked to the LINE account (`shop_visitors.customer_id` →
  `customers.profile.priceLevel`). This applies when the customer browses, asks for a quote and orders
  (`levelOf`, `priceLines`). It is correct **when the account is already linked at the time of ordering**.
- **Order:** keeps that level (`online_orders.price_level`) and the prices of that moment.
- **POS:** opens the order at its own prices (agreed prices, `fixedPrice`). The bill's level follows the member.

## Cause

The order was priced only once, at the level the LINE account had when ordering. Nothing re-priced it later:

1. **Linked after ordering.** The customer ordered first, as a guest at ราคา 1. The account was then linked by a
   staff-approved link request, the "ผูก LINE" QR or the sign-up QR. The order stayed at ราคา 1, with no member.
2. **Member chosen by staff.** "เลือก / สร้างลูกค้า" in the order window saves with the order's level unchanged. The
   order shows "สมาชิก … · ราคาระดับ 2" while its prices stay at ราคา 1.
3. **Level changed later.** The member's level was changed after the order.

The POS then opened these orders at the retail prices they held. Lines added at the POS used the member level.

## Now

- **Linking re-prices waiting orders.** Linking a LINE account (link-request approval, "ผูก LINE" QR, sign-up QR)
  updates that account's **unpaid orders**:
  - an order still waiting for the shop to accept (NEW) gets the member and the member's prices;
  - an accepted order without a member gets the member only. Its prices were agreed, so staff re-price it with the
    button below.
- **"คิดราคาสมาชิกใหม่".** `POST /online-shop/orders/:id/member-price` (POS_SELL, no picking claim needed) re-prices
  every line of an unpaid order at its member's current level.
  - Line discounts, colour picks and line notes are kept.
  - Picking is not reset, because the goods do not change.
  - It is audited (`ONLINE_ORDER_MEMBER_PRICE`).
- **Order window.**
  - The order's level always shows ("ราคาของออเดอร์: …").
  - When it differs from the member's level, an amber note shows: "ออเดอร์นี้คิด… แต่สมาชิกตอนนี้เป็นราคาระดับ N",
    with the button "คิดราคาสมาชิกใหม่".
- **POS "เปิดบิล".** The POS payload carries both levels (`priceLevel`, `memberLevel`). When they differ, the POS asks
  "ใช้ราคาสมาชิก?":
  - "ใช้ราคา …" re-prices the order, then opens it;
  - "ใช้ราคาเดิมของออเดอร์" opens it at its prices.

## Not changed

- A LINE account that is not linked to a member always sees and orders at ราคา 1. A typed phone number never links
  an account (security: anyone can type a number).
- If a member has two customer records, only the record linked to the LINE account gives the price. For example,
  the sign-up QR may make a new ราคา 1 member when the phone was not on the old record. The order window shows which
  member and which level, so staff can see it.

## Tests

- **Backend e2e** (store-flow), "ordered before the LINE account was linked":
  - two guest orders at 100;
  - one accepted, then the account linked by QR;
  - the NEW order is now ราคา 3 (85);
  - the accepted one keeps 100 with the member; its POS payload says level 1 / member 3;
  - a seller re-prices it to 85;
  - an order without a member is refused (400).
- **Playwright 99:**
  - the order window shows the mismatch, and the button re-prices it (120 → 95);
  - POS "เปิดบิล" asks: yes = the cart at 95 and the order saved at ราคา 2; no = 120.

## Updates

Server update only (backend + frontend). No migration, no desktop change.
