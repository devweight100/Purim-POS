# New online order: bill picture with line notes in the staff LINE group (2026-12-30)

Owner: "เวลาลูกค้าสั่งไลน์มาให้เด้งออเดอร์เข้าไลน์กลุ่มแจ้งเตือนของพนักงานเลย เอาเป็นรูปบิล พร้อมโน้ตแต่ละรายการที่ลูกค้าใส่มาด้วย
แสดงในนั้นเลย".

## Behaviour

- The staff-group alert for a new online order (docs/round-b.md item 10, `LineStaffService`) now sends, in one LINE
  push: the existing text (order number, customer, total, pickup / delivery, back-office link), then **pictures of the
  bill**: header (order number, shop, time, customer, phone, pickup or delivery address, the customer's order note),
  every line (number, name, quantity × price, line total), its colour / pattern picks ("สี/ลาย: ขาว 1 · ครีม 1") and
  the customer's line note on an amber band ("โน้ต: ขอสีเข้ม"), then the subtotal, delivery fee ("รอร้านคิด" when not
  set yet) and the total.
- 15 lines a picture, at most 4 pictures (text + 4 pictures = one push, so one message of the monthly quota per group
  member); a longer order puts more lines in each picture. Reminders (every 10 min while nobody takes the order) stay
  text only.
- The order's send log says "แจ้งกลุ่มพนักงาน (พร้อมรูปบิล N รูป): …".
- No picture (text only, as before) when the shop has no https "ที่อยู่เว็บร้านออนไลน์" (LINE must load the picture
  from a public address), or when drawing fails. ตั้งค่า > ร้านออนไลน์ > "แจ้งเตือนกลุ่มพนักงานใน LINE" says so
  (`picturesReady` from `GET /online-shop/line/groups`).

## How

- `backend/src/online-shop/online-order-image.ts` draws the pictures on the server with `@napi-rs/canvas` (prebuilt
  binaries; `npm ci` on the shop server downloads the Windows one) and the bundled Sarabun font
  (`backend/assets/fonts`, SIL Open Font License, `OFL.txt`). Thai lines break between words (`Intl.Segmenter`), a too
  long word between letters, never inside a letter with its vowel / tone marks. When the module cannot load the
  alert goes as text (a warning in the server log).
- The pictures are stored in `pos_bill_images` (customer null) and served by the existing signed link
  `/api/public/shop/bill/<id>.jpg?s=…` (docs/pos-bill-image.md), kept 30 days like the POS bill pictures.

## LINE setup (once; same as the existing group alert)

1. ตั้งค่า > ร้านออนไลน์: Channel access token (Messaging API) and an https "ที่อยู่เว็บร้านออนไลน์" (the Cloudflare
   address the LIFF shop already uses).
2. LINE Developers > the Messaging API channel: Webhook URL = the address shown on the card
   (`https://<shop>/api/public/line/webhook`), turn on "Use webhook"; LINE Official Account Manager > Settings >
   Account settings: "Allow bot to join group chats" on.
3. Invite the shop's LINE OA into the staff group, type anything in the group.
4. Back in the card: "รีเฟรช", pick the group, "ส่งข้อความทดสอบ".

## Tests

- Backend store-flow: "new order with an https shop address: the alert carries the bill picture …" (one push:
  text + image, the signed link serves a JPEG, a wrong signature 404, log text, reminder text only).
- Jest `online-order-image.spec.ts` (JPEG + small preview, 15 lines a picture, at most 4, a note is drawn).
