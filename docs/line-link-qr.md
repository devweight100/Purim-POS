# "ผูก LINE" QR at the counter (2026-12-10)

Owner: "เรามีวิธีผูกไลน์ให้ลูกค้าโดยที่ลูกค้าไม่ต้องสั่งของผ่านไลน์ได้ไหม ตอนนี้รูปสินค้ายังทำไม่เสร็จเลย" — chosen: a QR the staff
show at the counter (no phone typing, no approval, works while the online shop takes no orders).

## Flow
1. Staff open the QR for one member:
   - POS "ส่ง LINE" (cart or closed bill) for a member with no LINE account -> the QR window instead of the old
     "ยังไม่ได้เชื่อม LINE" toast; once linked the main button is **ส่งบิลต่อ** (Enter) and the send carries on
     (payment dialog, docs/pos-bill-image.md);
   - back office: customer form, tab 3 (เครดิต & ระดับราคา), "ผูก LINE ด้วย QR" next to "บัญชี LINE ที่ผูกไว้"; the
     list is read again when the window closes.
2. `POST /api/online-shop/customers/:id/line-qr` (POS_SELL + the link-approval right `POS_DISCOUNT`, same as
   approving a link request: the account gets the member's prices; managers / admins always; seeded cashiers have it)
   -> `{ token, expiresAt, url, path, lineReady, linked }`.
   - token: `shop-session.ts` `issueLinkToken` — `<base64url {k:'link', c: customer, u: staff user, iat (ms), exp}>.
     <HMAC>` signed with the shop key under its own label (`line-link:`), so it can never pass as a session token or
     the other way round; valid 15 minutes.
   - `url`: the LIFF link `https://liff.line.me/<LIFF ID>/join?t=…` (opens inside LINE, signed in). Without LINE
     login set, `url` is null and the window uses `<this server>/shop/join?t=…` with an amber note (test profile on
     the shop's own network only).
3. The customer scans with the phone camera or LINE -> `/shop/join?t=` (`app/shop/join/page.tsx`):
   - `GET /api/public/shop/join?t=` (shop session) -> `{ storeName, memberName, state, currentMember }`, state
     `ready` | `already` (this account is that member already) | `used` (the QR linked another account) | `move`
     (this account is linked to another member: told before it moves);
   - "ยืนยันผูก LINE" -> `POST /api/public/shop/join { t }`: links (`shop_visitors.customer_id`, `linked_at`), closes a
     pending phone request of this account as APPROVED (note "ผูกด้วย QR ที่ร้าน", decided by the staff user of the
     QR), audit `LINE_LINK_QR`, LINE message "ผูกบัญชี LINE ของคุณกับสมาชิก … แล้ว" (shop closed: "ต่อไปร้านจะส่ง
     รูปบิลและรายละเอียดการชำระเงินมาทาง LINE นี้"; open: the member's price level + shop link as before).
   - One QR = one account: another account linked to the member after the QR was made -> `used` (400 on POST).
   - Rate limit 20 / 10 min per LINE account and per address (`joinLimiter`); bad / edited / expired token -> 400
     "QR นี้หมดอายุหรือไม่ถูกต้อง ขอให้ร้านเปิด QR ใหม่".
4. The counter window asks `GET /api/online-shop/customers/:id/line` every 2 s and shows "ผูก LINE แล้ว" with the
   account's LINE name. Countdown; expired -> "สร้าง QR ใหม่" (focused). Esc closes. Opened from "ส่ง LINE" it also has
   "ส่งไปไลน์ร้านแทน" (the bill goes to the shop's LINE group, docs/pos-bill-image.md §6).

## Shop closed for orders
`GET /api/public/shop/config` adds `joinOpen` (LINE login set, or the test profile). The shop page signs in when the
path is `/shop/join` even if `open` is false (`shop-store.ts` `joinOnly`); `ShopShell` then shows that page only
(no search / orders / bottom bar / product sheet; any other shop page shows "ร้านยังไม่เปิดรับออเดอร์ออนไลน์").
Ordering, catalogue and phone link requests stay closed. Tunnel allow list unchanged (`/shop/*`,
`/api/public/shop/*`).

## Needs
- LINE Login channel + LIFF ID set in ตั้งค่า > ร้านออนไลน์ (same as the shop). The customer must have the LINE OA
  as a friend to receive pushes: set the LINE Login channel's "Add friend option" (bot link) to *aggressive* in the
  LINE Developers console so LINE asks at sign-in.
- No migration (existing `shop_visitors`, `line_link_requests`, `audit_logs`).

## Tests
- backend jest `src/online-shop/link-token.spec.ts` (sign / expire / tamper / not a session token).
- backend e2e `store-flow.e2e-spec.ts` "ผูก LINE" QR at the counter (rights, closed shop, preview states, used,
  already, move).
- Playwright `e2e/69-line-link-qr.spec.ts` (POS ส่ง LINE -> QR -> linked -> Enter -> payment dialog -> push; customer
  form button -> join page on a phone while the shop is closed -> listed; 3 window sizes) and
  `68-pos-bill-image.spec.ts` (not linked -> the QR window).

## On the iPad customer display (2026-12-23)
While this window is open on a till with a paired iPad, the same QR is shown full screen on the iPad ("ผูก LINE เรียบร้อย" once linked); see docs/customer-display-ipad.md "LINE QRs put up by the cashier" for the one-scan link + add-friend setting.

## "สมัครสมาชิก" QR: a walk-in signs up on the phone (2026-12-23)
Owner (asked whether a customer with no member record may sign up by phone through the QR): "เอาด้วย".

- POS "จอลูกค้า" window, no member on the bill: the button reads "สมัครสมาชิกด้วย LINE" and opens the same QR window
  in sign-up mode (`openLineSignupQr`). Any POS seller (`POS_SELL`): it grants no member price. The QR is mirrored on
  the iPad (`lineQr.kind = 'signup'`, states waiting / done / pending).
- `POST /api/online-shop/line-signup-qr` -> `{ token, nonce, expiresAt, url (LIFF …/signup?t=), path (/shop/signup?t=), lineReady }`.
  The token (`shop-session.ts` `issueSignupToken`) is signed under its own label `line-signup:`, 15 min, with a random
  nonce. `GET /api/online-shop/line-signup-qr/:nonce` -> `waiting` | `member` (+ the new customer) | `pending`; the
  window polls it every 2 s and, on `member`, puts the new member on the bill (its level, 1).
- Phone page `/shop/signup?t=` (works while the shop takes no orders, like /shop/join): name (pre-filled with the LINE
  display name) + phone -> `POST /api/public/shop/signup`.
- **Duplicate phone check** (`customersByPhone`): the typed phone is normalised (`normalizeThaiPhone`) and compared with
  every member's phone with its non-digits stripped, also in 66… form (members typed "089-555-0777" or "+66…" match).
  - New phone: a Customer `{ name, phone, profile.priceLevel: 1 }` is made, the LINE account linked at once, the
    member told on LINE (if a token is set), audit `LINE_SIGNUP_QR` (details carry the nonce).
  - Phone already on a member: **no member made, nothing linked** (anyone can type a number, and a link gives that
    member's prices, credit and bills). A pending `LineLinkRequest` is made with the typed name in its note; staff
    approve it in ออเดอร์ออนไลน์ > คำขอผูก LINE (the row shows the note and "เบอร์นี้มีสมาชิกอยู่แล้ว ตรวจว่าเป็นคน
    เดียวกันก่อนอนุมัติ"), or pick the member on the bill and use the "ผูก LINE" QR. Audit `LINE_SIGNUP_REQUEST`.
  - One QR makes one sign-up (the nonce is looked up in the audit log under an advisory lock); a LINE account already
    on a member is told so. Own rate limit (20 per 10 min per account and per address).
- No migration (Customer, ShopVisitor, LineLinkRequest and AuditLog as they are).
- Tests: backend `link-token.spec.ts` (token), `store-flow.e2e-spec.ts` "สมัครสมาชิก QR" (new phone, used QR, known
  phone typed as +66 -> pending, shop closed); shared `customer-display.spec.ts`; Playwright 78 (till -> iPad QR ->
  phone page -> member on the bill, iPad "สมัครสมาชิกเรียบร้อย").
