# POS: one hold-bill button, no refresh button, bill picture (copy / LINE) (2026-12-10)

> "ย้ายปุ่ม พักบิล กับดูบิลพักมาไว้ข้างกัน หรือถ้าใช้ปุ่มเดียวกันได้เลยก็จะดี เอาปุ่ม รีเฟรชข้อมูล ออกไป
> แล้วอยากให้มีปุ่มที่สามารถคัดลอกบิลเป็นรูปภาพได้ทันทีไม่ต้องมาไล่แคปจอส่งให้ลูกค้า
> แล้วทำปุ่มส่ง line ให้ด้วย เอาไว้ส่งรูปรายการสินค้าในบิลไปให้ลูกค้าสมาชิกเจ้าของบิล"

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
     "<name> ยังไม่ได้เชื่อม LINE กับร้าน ..." and nothing is drawn or sent;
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

## Tests
- e2e `68-pos-bill-image.spec.ts`: one hold-bill button (hold, then open the held bills), no refresh button, F5 still
  refreshes; bar fits 1366 / 1920 / 1093 with spacing; copy = PNG 1120 px on the clipboard, through a fake desktop
  bridge, and as a download when neither works; LINE disabled without a member, "not linked" message, linked member
  gets text + picture (mock LINE), the signed picture loads (1120 px JPEG + 480 px preview), cart untouched; touch
  layout row at the 3 sizes.
- e2e 17 / 30 / 64 adjusted (no "ดูบิลพัก" / refresh button).
- backend e2e "POS ส่ง LINE": status, push to every linked account (not `dev-`), signed picture through the tunnel,
  wrong signature 404, staff route closed to the tunnel, audit log, refusals (no member / not linked / not a picture /
  preview > 1 MB / no https address), LINE quota error, 30-day cleanup.
- vitest `bill-image-name.test.ts`; desktop `copy-image.test.js`.

## Not done
- Copy / send of a past (paid) bill from history: the owner asked for the bill on the POS screen.
- The same html2canvas baseline fix for the other PDF / slip captures (they may draw text slightly low too).
