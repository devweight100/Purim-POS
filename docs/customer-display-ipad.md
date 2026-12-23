# iPad customer display (phase 1)

> **สรุปสำหรับเจ้าของร้าน:** ไอแพดเปิด `http://<เครื่องแม่>:3000/customer-display` (เพิ่มลงหน้าจอโฮม) จับคู่กับเครื่องขาย
> ด้วยรหัส 6 หลัก (ปุ่ม **จอลูกค้า** ที่หน้าขาย) แล้วลูกค้าจะเห็นรายการสินค้า ยอดเงิน QR พร้อมเพย์ เงินทอน และหน้า "ขอบคุณ"
> แบบสด หน้าขอบคุณแสดงแต้มที่สมาชิกได้จากบิลนี้ ตอนไม่มีลูกค้าแสดงโลโก้ + นาฬิกา + QR เพิ่มเพื่อน LINE (ใส่ลิงก์ที่
> ตั้งค่า > ข้อมูลร้าน) ตอนปิดกะแสดง "ปิดให้บริการ" ถ้าไอแพดหลุดเน็ต QR จะหายภายใน 5 วินาที เลิกจับคู่ได้ที่หน้าขายหรือ ตั้งค่า > อุปกรณ์
> ใช้ได้เฉพาะในร้าน (LAN) ไม่ต้องอัปเดตโปรแกรมเครื่องลูก Windows คู่มือตั้งค่าไอแพด: `Installer/Server/คู่มือ-จอลูกค้า-iPad.txt`

Design plan and the owner's decisions: `docs/superpowers/specs/2026-12-18-ipad-customer-display-design.md`.

## Decisions (owner, 2026-12-18: "as recommended")

- Landscape iPad on a stand (portrait still works); **one iPad per till** (a device is bound to one terminal id).
- **Touch off** in Guided Access for phase 1: the page is display only.
- Product thumbnails shown when the product has a photo.
- Idle = logo + shop name + "ยินดีต้อนรับ" + Bangkok clock, plus the LINE OA "add friend" QR when the link is set
  (round 2, 2026-12-19: setting `lineFriendUrl` in ตั้งค่า > ข้อมูลร้าน).
- Android dual-screen branch stays parked.
- Any logged-in cashier can pair a display to the till they are using; managers / admins list, rename and unpair all.

## Architecture

```
POS (till, JWT) --POST /api/customer-display/publish (full snapshot, coalesced 100 ms, heartbeat 60 s)--> server
server (memory: latest snapshot per terminal) --SSE /api/customer-display/stream?t=<display token>--> iPad
```

- **One rule, one place**: `shared/src/customer-display.ts` holds the protocol (version, modes, limits, timers),
  `parseDisplaySnapshot` (used by the server on publish and by the iPad on receive), `isDisplayImageUrl` (only same-origin
  `/api/` images), `isNewerSnapshot`, `maskMemberName`, pairing code / token formats.
- **Snapshot** = everything the iPad shows: mode (`closed | idle | cart | payment | thanks`), store name, newest-first
  lines (max 200), item count, discount, total, masked member name, payment view. Full snapshots only, so a reconnecting
  iPad is correct at once; `session` + `seq` drop stale ones.
- **Mode** (`frontend/src/lib/customer-display/build-snapshot.ts`): sale done → thanks; paying → payment; items → cart;
  no open shift → closed; empty for 30 s → idle. Thanks ends after 10 s (`DISPLAY_THANKS_MS`) or at the next sale's first
  scan; after it, idle at once (never the paid bill) until the next scan. See the 2026-12-20 change-screen section.
- **QR amount** = `qrPaymentAmount(total, qrReceived)` (`payment-display-store.ts`), the same helper the cashier's
  PaymentModal QR now uses, so both screens always encode the same PromptPay payload (also when the cashier types a
  different amount on the numpad). Fixed bank QR images are served to the iPad through `bank-qr/:id?t=`.
- **Server** (`backend/src/customer-display/`): `pairing-store.ts` (codes in memory, 10 min), `display-relay.ts`
  (latest snapshot + subscribers per terminal, max 100 terminals, 'closed' after 3 min without a publish),
  `customer-display.service.ts`, `display-token.guard.ts` (401 before the stream opens), realtime entity
  `customerDisplay` so the till and the settings list update when an iPad connects / disconnects.
- **Model** `CustomerDisplayDevice` (`customer_display_devices`, migration `20261231000000_customer_display_devices`,
  additive): label, terminalId, sha256 of the token, createdBy, lastSeenAt, lastIp, revokedAt.
- **iPad page** `/customer-display` (static, no login): pairing view → token in localStorage → EventSource with
  backoff (max 10 s), 12 s watchdog, offline event, reconnect on visibility / pageshow / online; the QR is hidden 4 s after a drop and a
  banner shows after 10 s; reloads every 3 h only while idle / closed. `?app=display` manifest so the Home Screen icon
  opens `/customer-display` standalone.
- **Till**: `useCustomerDisplay()` on `/pos`; button "จอลูกค้า" (touch screen: next to log out; list view: icon under the
  logo, because the bottom bar has no room at 1093 px; dot = an iPad is connected) opens the pairing
  dialog (type code, Enter; list with เลิกจับคู่; Esc returns to the scan box).
- **Settings > อุปกรณ์**: card "จอลูกค้า (ไอแพด)" (ADMIN / MANAGER): table, rename, unpair with confirm.

## Round 2 (2026-12-19): LINE QR, points earned, QR hidden on a drop

- **LINE add-friend link**: `store_settings.line_friend_url` (migration `20261231010000_store_line_friend_url`, additive,
  nullable). Field "ลิงก์เพิ่มเพื่อน LINE OA" in ตั้งค่า > ข้อมูลร้าน; only LINE OA links are accepted
  (`isLineFriendUrl` / `normalizeLineFriendUrl` in `shared/src/customer-display.ts`: https on `lin.ee`, `line.me/R/ti/p/…`,
  `line.me/ti/p/…`, `page.line.me`), checked by the settings page, `UpdateSettingsDto` and again on every snapshot, so a
  foreign address can never become a QR on the customer screen. Empty = no QR. The idle snapshot carries
  `lineFriendUrl`; the iPad draws it as a QR (same encoder as PromptPay) with "LINE เพิ่มเพื่อนร้านเรา". The till sends the
  link from its settings cache, so a new link shows from the till's next settings load / publish (at most the 60 s
  heartbeat after its cache updates).
- **Points earned on the thank-you screen**: PaymentModal passes the server's `pointsEarned` of the saved bill to
  `usePaymentDisplay.markDone(points)`; the thank-you snapshot carries `pointsEarned` (members only, > 0) and the iPad
  shows "<masked name> ได้รับ +N แต้ม". A bill that went to the offline outbox shows no points (the server decides them later).
- **QR hidden within 5 s when the iPad drops**: the display listens to the browser's `offline` event (Wi-Fi gone) and
  reports offline at once; the QR is hidden 4 s after the drop on an exact timer (so within 5 s, render included) and
  comes back by itself when the network returns. A silent drop (Wi-Fi still up, server unreachable) is caught by the
  watchdog: the server pings every 5 s (`DISPLAY_PING_MS`), 12 s without a message (`DISPLAY_WATCHDOG_MS`) = dropped,
  then the QR hides 4 s later (about 16 s in the worst case).
- Snapshot fields `pointsEarned` and `lineFriendUrl` are optional on input (protocol stays v1; a POS page from the first
  round still publishes fine).

## Bank account without a QR (2026-12-20)

- Owner request: "หน้าจ่ายเงินของลูกค้าถ้าเป็นบัญชีธนาคารที่ไม่มีคิวอาร์โค้ดให้แสดงเป็นตัวเลขที่บัญชี ธนาคาร".
- When the account the cashier picked has neither a PromptPay ID nor a QR picture, the QR / SPLIT payment snapshot
  carries `bankName` and `accountNumber` (`TransferTarget` in `shared/src/customer-display.ts`). The iPad then shows a
  white card "โอนเข้าบัญชี" with the bank name, the account number (large) and the account name, next to the amount,
  instead of "กรุณาสแกน QR ที่จอพนักงาน". Test ids `display-bank-text`, `display-bank-name`, `display-account-number`.
- Data comes from the bank account record: หลังบ้าน > การเงิน > บัญชีธนาคาร & QR Code (`/accounts`): fields ธนาคาร
  (`bankName`), ชื่อบัญชี (`accountName`), เลขที่บัญชี (`accountNumber`). Filled by `qrFor` in
  `frontend/src/lib/customer-display/payment-display-store.ts` only when there is no QR (a QR always wins).
- The parser keeps the number only if it is digits with spaces / dashes (4–30 chars) and drops both fields when a QR
  is present; both are optional on input (protocol stays v1). When the iPad is offline the card is hidden like the QR
  (the cashier may have switched accounts).
- No migration, no setting. Server update only.

## Change screen 10 s, then idle (2026-12-20)

- Owner request: "หน้าจอฝั่งลูกค้าเวลารับเงินรอทอนเงิน ให้ค้างหน้าเงินทอน 10 วิ แต่ถ้ามีการขายต่อให้เด้งไปหน้าแสดงรายการเลย
  หลังจากหน้าทอนเงินแล้วให้แสดงเป็นจอพักเลยไม่ต้องแสดงรายการสินค้าเดิมที่รับเงินไปแล้ว".
- `DISPLAY_THANKS_MS` 5 s -> 10 s: the thank-you screen (change for cash, points for a member) stays 10 s after the
  sale is saved, for every payment method.
- The next sale's first scan during those 10 s switches to the live cart at once (unchanged rule, now tested).
- When the 10 s end, the publisher (`frontend/src/lib/customer-display/publisher.ts`) keeps the paid bill as `paidItems`
  and sends `afterSale`: `displayModeOf` returns idle (closed if the shift closed) and `buildSnapshot` sends no lines, no
  totals and no member, even while the till still shows the paid bill. A cart with other lines ends it; once the cart has
  been emptied any scan ends it (also the very same items). Bill compared by product / unit / quantity / price, so a
  rebuilt cart array of the same bill does not bring it back.

## Home Screen icon opened the login page; amounts centred (2026-12-20)

- Owner report: "เพิ่มไปยังหน้าจอโฮม" from Safari, then opening the icon, showed the login page instead of
  /customer-display.
- Root cause: the root layout put `<link rel="manifest" href="/manifest.webmanifest">` (the POS app, `start_url: /pos`)
  in every page's server HTML. The display page swapped the link to `?app=display` from a client effect, after Safari
  had already read the page; the icon took the POS manifest, opened `/pos`, and the POS sent the unauthenticated iPad to
  `/login`. Spec 78 checked the link after hydration, so it never saw the served HTML.
- Fix: `components/common/ManifestLink.tsx`, rendered by each area's layout (React hoists it into `<head>` in the
  server HTML): `(backoffice)/layout.tsx` -> the POS manifest, `customer-display/layout.tsx` -> `?app=display`
  (`start_url` and `scope` `/customer-display`). The root layout no longer renders one; the client swap is gone. The
  online shop never had a usable manifest through the tunnel (not on its allow list) and gets none.
- On the iPad after the update: delete the old icon, add it again from Safari, open the new icon and pair again if it
  shows a code (Home Screen web apps keep their own storage, separate from Safari), and unpair a leftover old entry in
  ตั้งค่า > อุปกรณ์. An existing icon cannot be repaired: iOS stores the start URL when the icon is added.
- Spec 78 now fetches the raw HTML of `/customer-display` (exactly one manifest link, `?app=display`, with
  `crossorigin="use-credentials"`) and `/login` (exactly one, the POS manifest); spec 66 still checks the POS one.
- Amounts centred: the transfer screen's amount column (`display-amount-panel`) is centred; the split rows keep label
  left / amount right across the full width. Spec 78 checks the transfer amount is centred (±2 px). The cart screen's
  total was centred too, then replaced the same day by the new cart layout below.

## Cart screen: big total at the bottom, the product scanned last large on the right (2026-12-20)

- Owner request: "ยอดรวมสินค้าระหว่างทำรายการ ให้เป็นตัวเลขอยู่ด้านล่างตัวใหญ่ ด้านขวาแสดงรูปสินค้าที่สแกนไปล่าสุดใหญ่ๆ"
  (replaces the centring of the cart total).
- `CartView`: landscape = lines left, `display-featured` right (40 %), `display-total-panel` across the bottom with the
  count / discount / member on the left and "ยอดรวม" + the total (`clamp(64px, 9vw, 128px)`) on the right. Portrait =
  lines, the product under them, the total bar at the bottom.
- New optional snapshot field `featured: { name, imageUrl } | null` (cart mode only; `parseFeatured` in
  `shared/src/customer-display.ts`: same-origin `/api/` photo only, junk = none, protocol stays v1). The publisher picks
  the cart's `lastTouched` product (so scanning an item already on the bill shows it again), else the newest line, and
  sends the cover photo's full-size `url` (`/api/product-images/:id`, public like the thumbnails). No photo = a dashed
  "ไม่มีรูปสินค้า" box with the name. The photo pops in (`display-pop` in `globals.css`).
- Spec 78 gives the drill and the cement colour photos: the right side shows the drill, then the cement (decoded pixel
  colour of the full-size image), then the tape's no-photo box; the total bar spans the bottom under the list, nothing
  overflows at the four iPad sizes.

## Cash screen: only the amount; bright colours from the logo (2026-12-20)

- Owner request: "หน้าตอนรอรับเงินสดให้แสดงแค่ยอดเงินที่จะรับ ขนาดใหญ่ แล้วปรับปรุงใหม่ไม่เอาสีโทนมืด ให้เป็นสีสันแนวเดียวกับโลโก้
  ชัดเจน สดใส".
- Cash payment view (`display-cash`): only "ยอดที่ต้องชำระ" and the amount (`display-cash-amount`,
  `clamp(96px, 15vw, 220px)`) with a green "ชำระด้วยเงินสด" tag. Received / change are no longer shown while paying; the
  change is on the thank-you screen (10 s, now a large bordered card).
- Colours: no dark screens. Light gradients (amber-50 / white / sky-50, green-50 on thank-you) with the logo's rainbow
  stripe (`RainbowBar`: amber-400, sky-500, red-500, green-500) along the top of every screen (also under the cart's
  store header); amounts in sky-700, thank-you text green-600, QR / bank / change cards white with a sky-400 border, LINE
  QR green border, cart total bar amber-50 with an amber top border, product photo panel sky-50. Pairing and connecting
  screens light too; the page / manifest background and theme colour are white, status bar style `default`.
- The closed screen (shift closed) stays almost black on purpose: it is on all night, and a bright screen in an empty
  shop wastes power and draws attention. Easy to change if the owner wants it bright too.
- `globals.css` has `* { border-color: var(--border) }`, which turned every coloured border grey; `.display-screen *`
  (the customer display layout) reverts it, like `.shop-root *`.
- Spec 78 checks the payment (QR and cash), thank-you and idle backgrounds are light (luminance ≥ 0.85 for every colour
  of the gradient), that the rainbow stripe is there and a sky-400 card border really is coloured, and that the cash
  view shows only the amount.

## Photo only on the right; the photo the cashier opens shows on the iPad too (2026-12-20)

- Owner request: "หน้าแสดงรายการสินค้าแสดงรูปแค่ด้านขวาพอ รูปที่อยู่บรรทัดเดียวกับรายการไม่ต้องแสดง แล้วถ้าแคชเชียร์กดแสดงรูป
  รายการไหนบนหน้าจอแคชเชียร์ก็ให้แสดงที่จอฝั่งลูกค้าด้วย".
- Cart rows have no thumbnails any more (the publisher sends `thumbUrl: null`; the field stays in protocol v1).
- `lib/customer-display/shown-photo-store.ts` (`useShownPhoto`): `ProductPhotoButton`'s viewer sets `{ name, url }` of
  the photo on screen (follows ‹ › / ← →) and clears it on close. The publisher subscribes and sends it as `featured`
  (cart mode) in place of the product scanned last; a non-`/api/` source (an offline data URL) shows the name only. On
  close the right side goes back to the product scanned last. Works from the bill rows and the search results of the
  list view (the icon is only there); the back office products table sets it too, but no publisher runs there.
- Spec 78: switches the till to the list view, opens the drill's photo from its bill row -> the iPad shows the drill
  (decoded red pixel), Esc -> back to the tape (no-photo box); then back to the usual till screen.

## LINE QRs put up by the cashier (2026-12-23)

(Also, with no member on the bill, the "สมัครสมาชิกด้วย LINE" QR for a walk-in: docs/line-link-qr.md "สมัครสมาชิก QR".)

Owner: "หน้าจอฝั่งลูกค้าต้องการให้สามารถแสดง qr code เพื่อให้ลูกค้าแอดไลน์ OA ได้ และสามารถให้แสดง qr code เพื่อให้ลูกค้าผูก
สมาชิกกับไลน์ได้ … อยากให้ใช้อันเดียวกันไปเลย … แต่ก็ให้มีไลน์ oa แสดงแยกได้ด้วย".

- **Add-friend QR (separate)**: POS "จอลูกค้า" window -> "แสดง QR เพิ่มเพื่อน LINE" (needs the link in ตั้งค่า >
  ข้อมูลร้าน, same as the idle screen). Full screen on the iPad until "ซ่อน QR เพิ่มเพื่อน LINE", payment starts, or
  2 minutes (`FRIEND_QR_MS`, `lib/customer-display/line-qr-store.ts`). The idle screen keeps its own QR as before.
- **"ผูก LINE" QR of a member (one scan = link + add friend)**: the existing counter QR (docs/line-link-qr.md) is
  mirrored on the iPad while its window is open: "จอลูกค้า" -> "ผูก LINE ให้ <member on the bill>", or POS "ส่ง LINE"
  for a member with no LINE. The customer scans the iPad: LIFF signs in with LINE, they tap "ยืนยันผูก LINE", the
  account is linked to that member; with the LIFF app's **Add friend option** on (below) LINE asks to add the shop's OA
  in the same go. When the till sees the new account the iPad shows "ผูก LINE เรียบร้อย". Closing the window (Esc) or
  an expired QR (15 min) takes it off the iPad. The member is told apart by the one-use signed token in the QR (the
  cashier picked the member), never by anything the customer types.
- Snapshot field `lineQr` (optional, protocol v1): `{ kind: 'friend', url }` | `{ kind: 'link', url, maskedName,
  state: 'waiting' | 'linked' }`. `isLineLinkUrl` (shared) accepts only `https://liff.line.me/<id>/join?t=…`, the shop's
  public `https://…/shop/join?t=…`, or the path `/shop/join?t=…` (test profile; the iPad opens it on its own server).
  Never over the payment or closed screen; the planned idle reload waits while a QR is up. Masked name only.
- Rights unchanged: making a link QR needs POS_SELL + POS_DISCOUNT (seeded cashiers have it).

### Set once in LINE (owner)
1. LINE Developers > the provider of the shop > the **LINE Login** channel used by the online shop (ตั้งค่า > ร้านออนไลน์
   already holds its channel ID and LIFF ID). The Messaging API channel (the OA) must be in the **same provider**,
   otherwise LINE gives a different user ID and pushes do not reach the linked account.
2. That channel > **Basic settings** > **Linked LINE Official Account**: choose the shop's OA.
3. Tab **LIFF** > the shop's LIFF app > **Add friend option**: **On (aggressive)** (LINE shows "เพิ่มเพื่อน" on the
   sign-in screen) or On (normal). Save.
4. LINE Official Account Manager > เพิ่มเพื่อน (Gain friends) > copy the add-friend link (`https://lin.ee/…`) into
   ตั้งค่า > ข้อมูลร้าน > "ลิงก์เพิ่มเพื่อน LINE OA".
A customer who already follows the OA sees no add-friend step; one who blocked it must unblock it in LINE.

## API (`/api/customer-display`)

| Method / path | Auth | Purpose |
| --- | --- | --- |
| POST `pair/start` | none (20 / min / IP) | iPad gets a 6-digit code + secret |
| GET `pair/status?code&s=` | code secret | iPad polls; gets its token once after approval |
| GET `me?t=` | display token | label / terminal, token check |
| GET `stream?t=` | display token (guard) | SSE snapshots, ping 5 s, `revoked` / `closed` events |
| GET `bank-qr/:id?t=` | display token | fixed bank QR image for the payment view |
| POST `pair` | JWT | cashier approves a code for `terminalId` (10 failed tries / 15 min lock); audit `CUSTOMER_DISPLAY_PAIR` |
| POST `publish` | JWT | till publishes a snapshot (size capped, validated) |
| GET `terminal?terminalId` / DELETE `terminal/devices/:id` | JWT | the till's own displays, unpair one of them |
| GET `devices`, PATCH / DELETE `devices/:id` | ADMIN, MANAGER | back-office list, rename, unpair (audited) |

## Security

- LAN only: no path is in the tunnel allowlist (unchanged); a tunnelled request gets 404 (e2e checked).
- The token is 32 random bytes, stored only as a sha256 hash; unpair sets `revokedAt`, closes the stream with `revoked`
  and the iPad returns to the pairing screen. A display token can read only its own terminal's snapshot and bank QR.
- The member name is masked; points only, no phone or address. Images limited to same-origin `/api/` URLs.

## Tests

- shared `customer-display.spec.ts` (19), backend `customer-display.spec.ts` (8) + settings DTO (lineFriendUrl) + `store-flow.e2e-spec.ts`
  "customer display (iPad)" (7, real SSE reader), frontend vitest `customer-display.test.ts` (12),
  Playwright `78-customer-display.spec.ts` (9: pairing by keyboard, cart, QR equality decoded from both screens and
  after a numpad change, iPad offline -> QR hidden within 5 s and back online, Esc removes the QR, member + cash change +
  thanks with "+32 แต้ม" held 10 s then idle (not the paid bill), a scan during the change screen shows the new
  items at once, idle with the LINE QR decoded, cashier-put LINE QRs (add-friend decoded, member link QR decoded equal
  to the till's, masked name, gone on Esc), reload stays paired, closed, settings LINE link
  field + unpair, tunnel 404). `CUSTOMER_DISPLAY_SHOT_DIR=<dir>` saves screenshots at DSF 2.

## Known gaps (later rounds)

- A silent drop (Wi-Fi up, server unreachable) hides the QR after about 16 s, not 5 s (watchdog); Playwright covers the
  browser-offline case only.
- iPadOS cannot restart Guided Access after a reboot (MDM Single App Mode could).
- Screen Wake Lock needs HTTPS; the guide relies on Auto-Lock: Never instead.
- Member keypad on the iPad is phase 2.
