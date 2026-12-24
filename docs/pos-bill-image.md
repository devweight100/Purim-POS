# POS: one hold-bill button, no refresh button, bill picture (copy / LINE) with how to pay (2026-12-10)

> "ย้ายปุ่ม พักบิล กับดูบิลพักมาไว้ข้างกัน หรือถ้าใช้ปุ่มเดียวกันได้เลยก็จะดี เอาปุ่ม รีเฟรชข้อมูล ออกไป
> แล้วอยากให้มีปุ่มที่สามารถคัดลอกบิลเป็นรูปภาพได้ทันทีไม่ต้องมาไล่แคปจอส่งให้ลูกค้า
> แล้วทำปุ่มส่ง line ให้ด้วย เอาไว้ส่งรูปรายการสินค้าในบิลไปให้ลูกค้าสมาชิกเจ้าของบิล"

> **2026-12-25: section 6 changes the pictures and adds "ไลน์ร้าน".** Where sections 3-5 say one picture, or a separate
> QR picture, section 6 is what the code does now.

## 1. One hold-bill button (list layout)
- `PosListLayout` had "พักบิล" (hold; empty cart = open held bills) and a separate "ดูบิลพัก". Now one purple button
  (`data-testid="pos-held-btn"`), the same rule as F10 / Ctrl+P and the touch layout:
  - bill has items: label "พักบิล", holds the bill;
  - bill empty: label "บิลพัก" (+ " · ออนไลน์ n" when online orders wait for payment), opens the held bills;
  - the red badge counts held bills in both states.
- To look at the held bills while ringing up, hold the current bill first (as before with F10).

## 2. No refresh button
- `PosRefreshButton` (icon, F5 chip, "ซิงค์ HH:MM:SS") is removed from both layouts and deleted.
- F5 still does the full refresh (docs/pos-keys-refresh.md) and its toast shows the time. Changes made in the back
  office still arrive by themselves within seconds.

## 3. "รูปบิล": the bill as a picture
- Buttons: list layout bottom bar (after ใบจัดของ); touch layout a second line under สิทธิ์เคลม / เลือกลูกค้า in the
  customer row (`data-testid="pos-bill-image-bar"`; a row above the pay buttons took ~50 px from the cart list at
  1093×614, this costs ~16 px). Disabled while the bill is empty.
- The picture (`components/pos/BillImageCard.tsx`) is drawn from the current cart with `billToDeliveryNote` (the same
  numbers as บิลส่งของ, shared cart rules): shop logo (ตั้งค่า > ข้อมูลร้าน, else the rainbow "P"), shop name and phone,
  "รายการสินค้า" + date/time, customer, every line (name, qty × price, discount, note, line total), goods total,
  discounts, delivery fee, "ยอดรวมทั้งสิ้น", bill note, "รายการนี้ยังไม่ใช่ใบเสร็จรับเงิน". 560 px wide drawn at 2x
  (1120 px PNG). Nothing is sold, numbered, held or logged.
- Drawn off-screen with html2canvas (`capturePrintable`). html2canvas measures font baselines in the page with a 1×1
  GIF `<img>`; Tailwind's `img { display: block }` broke that and drew all text ~1/3 line low. While the bill is drawn a
  style puts only that GIF back to `display: inline` (`H2C_METRICS_GIF`). Other PDFs / slips are unchanged.
- Copy (`lib/clipboard-image.ts`), first that works:
  1. desktop app 2026-12-10+: `window.electronAPI.copyImage(dataUrl)` -> `desktop/copy-image.js` (PNG only,
     ≤ 20 MB) -> Electron `clipboard.writeImage`. Needed because client PCs open the server over plain
     `http://<LAN IP>`, where the browser has no image clipboard;
  2. a secure page (the server PC on `localhost`, a phone / remote PC over https): `navigator.clipboard.write` with
     the PNG as a promise (Safari keeps the click's permission while the picture is drawn);
  3. otherwise (older desktop app on http, or permission refused): the PNG is downloaded as
     `bill-<yyyymmdd>-<hhmm>.png` (Bangkok time; ASCII only because Chromium saves Thai file names as "download"),
     and the toast says to update the desktop app to copy directly.
- Then paste (Ctrl+V) in the customer's chat (LINE, Facebook...).

## 4. "ส่ง LINE": the picture to the member's LINE
- Green button next to รูปบิล; disabled until the bill has items and a member (Ctrl+M). Its tooltip says so.
- Who receives it: every LINE account linked to the member in the online shop (`ShopVisitor.customerId`, linked by
  "ผูกเบอร์สมาชิก" in the shop and approved in ออเดอร์ออนไลน์). Test profiles (`dev-`) never.
- Flow (`lib/pos/bill-image-actions.ts`):
  1. `GET /api/online-shop/bill-image/status?customerId=` (POS_SELL) -> `{ linked, ready }`; not linked -> toast
     the "ผูก LINE" QR window (docs/line-link-qr.md) and nothing is drawn or sent until it is linked ("ส่งบิลต่อ");
  2. the card is drawn, sent as JPEG (q 0.9, 1120 px) + preview JPEG (480 px, q 0.8);
  3. `POST /api/online-shop/bill-image/line` `{ customerId, image, preview }` (POS_SELL; `PosBillLineService`):
     - checks: member exists; both are real JPEG/PNG data URLs (magic bytes; image ≤ 8 MB, preview ≤ 1 MB — LINE's
       limits are 10 MB / 1 MB); Messaging API token set; public shop address is https; member linked;
     - stores the picture (`pos_bill_images`, migration `20261225000000_pos_bill_images`, additive) and removes
       pictures older than 30 days;
     - pushes to each linked account: text "รายการสินค้าในบิลของคุณ<name> จาก<shop>" + image whose URLs are
       `<public shop address>/api/public/shop/bill/<id>.jpg?s=<HMAC>` and `<id>-p.jpg?s=...`;
     - audit log `LINE_SEND_BILL_IMAGE` (customer, image id, recipients, sent);
     - answers `{ sent, recipients, message }`; LINE refusing (e.g. 429 monthly quota) -> `sent: 0` + the reason.
- Public route `GET /api/public/shop/bill/:file?s=` (under the existing `/api/public/shop/` allow list, picture rate
  limiter): only a valid signature for that id returns the picture (`Content-Security-Policy: sandbox`, `nosniff`);
  otherwise 404. The staff endpoints stay closed to the tunnel.
- LINE counts one message per recipient per send against the monthly quota (docs/online-shop.md).
- The picture's numbers come from the POS cart (the server has not seen the bill yet); it is information for the
  customer, the sale itself is still computed by the server at payment.

## 5. How to pay, with the picture (owner, same day)
> "ตอนที่ส่งทางไลน์ ให้เด้งหน้าต่างให้เลือกวิธีชำระเงินด้วย ... เงินสดเก็บปลายทาง เงินโอน (ให้เลือกบัญชี ถ้าเป็นพร้อมเพย์
> ก็แนบ qr code ล็อคยอดไปให้ด้วย ถ้าบัญชีที่มี qr code แบบตายตัวก็ให้ส่งรูปคิวอาร์โค้ดนั้นไป หรือถ้าเลขบัญชี ก็ให้บอกเลขบัญชี
> ธนาคาร และชื่อบัญชีไป) ฟังชั่นนี้ขอให้ใช้ได้กับบิลที่ปิดไปแล้วด้วย หรือปิดเงินเชื่อไปแล้วก็ทำในทำนองเดียวกัน"

Owner's answers (asked first): a fully paid closed bill goes without the dialog, stamped "ชำระแล้ว"; closed-bill buttons
in the POS history and the back-office bills page; payment details in the bill picture + the QR as its own picture on
LINE; "รูปบิล" (copy) opens the same dialog and puts the QR inside the copied picture.

- Dialog `components/pos/BillShareDialog.tsx` (store `useBillShare` in `lib/pos/bill-image-actions.ts`), mounted in
  `PosDialogs` and on the bills page:
  - amount: the cart's total; a closed credit bill: the debt still owed (`closedBillDue`, re-read from
    `GET /orders/:id`), with "ชำระแล้ว ฿x" when part was paid;
  - `1` = "เงินสด เก็บปลายทาง", `2` = "โอนเงิน" + the shop's accounts (`GET /bank-accounts`, ↑/↓). Each account shows
    what goes with it (`billQrKind`, `shared/src/bill-share.ts`): "QR พร้อมเพย์ ล็อกยอด" (PromptPay ID set: generated
    with the amount, `PromptPayQr`), "แนบรูป QR ของบัญชี" (the account's uploaded fixed QR), or "แจ้งเลขบัญชี";
  - Enter = copy / send (focus starts on that button), Esc = close; the last choice is remembered on the PC
    (`localStorage pos_bill_share_choice`, else transfer to the default account);
  - the account list scrolls so the buttons stay visible at 1093×614.
- Picture (`BillImageCard`): a box under the total: COD (amber), transfer (bank badge, bank, account number, account
  name, amount; QR inside only for copy), paid (green "✓ ชำระเงินแล้ว (<method>)", footer "รูปนี้ไม่ใช่ใบเสร็จรับเงิน").
  Closed bills show "บิล <number>" and the sale date/time, and their own lines / discounts / total
  (`orderToBillNote`, via `orderToReceiptData`; returns made later are not taken off).
- LINE (transfer with a QR): text, bill picture, QR picture (`BillQrCard`: QR 340 px, account, amount). Without a QR:
  text + bill picture. The text is written by the server (`billShareText`) from the stored account and amount:
  bank / number / account name, "ยอดที่ต้องชำระ" or "ยอดค้างชำระ ฿x (ชำระแล้ว ฿y)", COD wording, paid wording.
- `POST /api/online-shop/bill-image/line` also takes `orderId`, `payment { method: COD | TRANSFER | PAID,
  bankAccountId?, amount? }`, `qr`, `qrPreview`:
  - cart: amount from the POS (> 0), PAID refused;
  - closed bill: must be COMPLETED and the member's own; amount = its remaining debt (the POS amount is ignored);
    nothing owed -> sent as PAID whatever was asked; PAID asked while debt remains -> 400;
  - TRANSFER needs an existing account; a QR picture only with TRANSFER; the QR is stored as a second
    `pos_bill_images` row (same signed link, same 30 days);
  - audit `LINE_SEND_BILL_IMAGE` adds order number, method, amount, account, QR image id.
- Closed bills:
  - POS history: two small buttons next to A4 in each row (picture / LINE; the tools menu keeps its 8 items so it
    still fits 1093×614);
  - back office bills page: "คัดลอกรูปบิล" / "ส่งรูปบิลทาง LINE" in the row menu, "รูปบิล" / "ส่ง LINE" in the bill
    dialog;
  - LINE needs the bill's member (disabled on walk-in bills); voided bills have no buttons.
- Not recorded as a payment: choosing "โอนเงิน" only tells the customer; the money is still received in the POS /
  ลูกหนี้ as before.

## 6. 12 lines per picture, the total + QR always apart, "ไลน์ร้าน" for any bill (owner 2026-12-25)
> "แก้ไขรูปที่คัดลอกบิลให้เป็นรูปละ ไม่เกิน 12 รายการ แล้ว qr code และยอดรวมแยกออกมาอีกรูปนึงเสมอ"
> "ต้องการให้สามารถส่งรูปบิลให้ line ร้านได้สำหรับทุกบิล เพราะหลายครั้งลูกค้ายังไม่ผูกสมาชิก ให้กดส่งไปที่ไลน์ของร้านแทนแล้วให้คนส่งต่อไปให้ลูกค้าอีกที"

**Pictures** (`billPictures` in `BillImageCard.tsx`, rule `billImagePages` / `BILL_IMAGE_LINES` in `shared/src/bill-share.ts`),
the same for copy and LINE:
- the lines, at most 12 per picture, numbered on ("รายการที่ 13-14 จาก 14");
- then ALWAYS one more picture "สรุปยอด": goods total, discounts, delivery fee, grand total, how to pay, the QR (300 px),
  bill note. So a one-line bill is 2 pictures. No total is shown on the line pictures;
- every picture has the shop, bill number, customer and "รูปที่ n/m".

**Copy**: a clipboard holds one picture (browsers and the desktop app). Picture 1 is copied at once and
`BillPagesDialog` opens with all pictures: paste in the chat, come back, Enter = copy the next one, Enter after the last
= close; click = copy any picture; "บันทึกทุกรูปเป็นไฟล์" saves them all. Where nothing can be copied every picture is
saved as `bill-<yyyymmdd>-<hhmm>-<n>.png` and no window opens. No `desktop/` change.

**"ไลน์ร้าน"** next to every "ส่ง LINE" (both POS layouts, POS history, back-office bills menu + bill dialog) and
"ส่งไปไลน์ร้านแทน" in the "ผูก LINE" QR window. Enabled for every bill: walk-in, member without LINE, closed.
- "The shop's LINE" is the staff group chosen in ตั้งค่า > ร้านออนไลน์ (`OnlineShopConfig.staffGroupId`, the one that gets
  new-order alerts). A LINE official account cannot send to itself.
- `GET /online-shop/bill-image/shop-status` (POS_SELL) -> `{ ready, groupName, reason }`, asked before the payment
  dialog; the reason says what to set (token, https address, no group chosen, bot has left the group).
- The group gets: "บิลรอส่งต่อให้ลูกค้า" with customer, phone, bill number and who sent it (`billForwardText`), then the
  customer's own text and pictures, which can be forwarded as they are.

- List layout at 1093x614: the bottom bar has room for the new button on one line because the buttons have 8 px side
  padding and "เปิดลิ้นชัก" reads "ลิ้นชัก" below 1280 px (e2e 64 checks it with the longest held-bills label).
- `LineLinkQrDialog`: "ปิด" turns into "ส่งบิลต่อ" on the same button element. When the focused button was removed
  instead, the dialog took the focus back one frame later and Enter did nothing (about 3 of 4 runs of e2e 69).

**API** `POST /online-shop/bill-image/line` `{ target?: 'customer' | 'shop', customerId?, pictures: [{ image, preview }],
orderId?, payment? }` (1-40 pictures; replaces `image` / `preview` / `qr` / `qrPreview`: a POS page left open during the
update must be reloaded, the error says F5). For a closed bill sent to the shop the customer is the bill's own.
- LINE takes 5 messages per call: `LineService.pushAll` sends in order and stops at the first refusal; a send that
  stopped half-way is an error that says how many messages went out.
- LINE's quota counts people, not messages: each call to a group counts every member of the group. A bill of up to 36
  lines (3 + 1 pictures) to a customer, or up to 24 lines to the group, is one call.
- Migration `20270105000000_pos_bill_image_no_member`: `pos_bill_images.customer_id` may be null (walk-in).

## Tests
- Section 6: shared spec (12 / 13 / 30 lines, group text); backend e2e "ไลน์ร้าน" (no group / bot left / walk-in / member
  without LINE / 6 pictures = 5 + 3 messages / closed bills / refusals); e2e 68 (copy window by keyboard, QR only in the
  last picture, 13 lines = 3 pictures to the group, history button), e2e 69 (way out of the QR window).
- e2e `68-pos-bill-image.spec.ts`: one hold-bill button (hold, then open the held bills), no refresh button, F5 still
  refreshes; bar fits 1366 / 1920 / 1093 with spacing; copy = PNG 1120 px on the clipboard, through a fake desktop
  bridge, and as a download when neither works; LINE disabled without a member, "not linked" message, linked member
  gets text + picture (mock LINE), the signed picture loads (1120 px JPEG + 480 px preview), cart untouched; touch
  layout row at the 3 sizes.
- e2e 17 / 30 / 64 adjusted (no "ดูบิลพัก" / refresh button).
- backend e2e "POS ส่ง LINE": status, push to every linked account (not `dev-`), signed picture through the tunnel,
  wrong signature 404, staff route closed to the tunnel, audit log, refusals (no member / not linked / not a picture /
  preview > 1 MB / no https address), LINE quota error, 30-day cleanup.
- vitest `bill-image-name.test.ts`; desktop `copy-image.test.js`; shared `bill-share.spec.ts` (methods, QR kind,
  closed-bill amount, LINE text).
- Payment choice (section 5): e2e 68 dialog (amount, focus, 3 sizes, Esc), COD picture has no QR, transfer picture's QR
  decodes (jsQR) to the PromptPay payload with ฿150.00, remembered choice through the desktop bridge, download; LINE
  transfer = text with the account + bill + QR picture (decoded), account without QR = 2 messages, COD; closed bills:
  history buttons at 3 sizes, paid bill sent at once ("ชำระครบแล้ว"), credit bill dialog ฿200 (paid ฿100), back-office
  menu + bill dialog buttons. Backend e2e: COD text, transfer text + QR picture loads, account without QR, refusals
  (method / account / amount / PAID on a cart / QR without transfer), credit = remaining debt, paid forced, someone
  else's bill, unknown bill 404, voided bill.

## Not done
- The same html2canvas baseline fix for the other PDF / slip captures (they may draw text slightly low too).
