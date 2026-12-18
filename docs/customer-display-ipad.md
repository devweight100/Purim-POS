# iPad customer display (phase 1)

> **สรุปสำหรับเจ้าของร้าน:** ไอแพดเปิด `http://<เครื่องแม่>:3000/customer-display` (เพิ่มลงหน้าจอโฮม) จับคู่กับเครื่องขาย
> ด้วยรหัส 6 หลัก (ปุ่ม **จอลูกค้า** ที่หน้าขาย) แล้วลูกค้าจะเห็นรายการสินค้า ยอดเงิน QR พร้อมเพย์ เงินทอน และหน้า "ขอบคุณ"
> แบบสด ตอนไม่มีลูกค้าแสดงโลโก้ + นาฬิกา ตอนปิดกะแสดง "ปิดให้บริการ" เลิกจับคู่ได้ที่หน้าขายหรือ ตั้งค่า > อุปกรณ์
> ใช้ได้เฉพาะในร้าน (LAN) ไม่ต้องอัปเดตโปรแกรมเครื่องลูก Windows คู่มือตั้งค่าไอแพด: `Installer/Server/คู่มือ-จอลูกค้า-iPad.txt`

Design plan and the owner's decisions: `docs/superpowers/specs/2026-12-18-ipad-customer-display-design.md`.

## Decisions (owner, 2026-12-18: "as recommended")

- Landscape iPad on a stand (portrait still works); **one iPad per till** (a device is bound to one terminal id).
- **Touch off** in Guided Access for phase 1: the page is display only.
- Product thumbnails shown when the product has a photo.
- Idle = logo + shop name + "ยินดีต้อนรับ" + Bangkok clock. The LINE "add friend" QR was skipped: the system has no
  add-friend link setting yet.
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
  no open shift → closed; empty for 30 s → idle. Thanks ends after 5 s or as soon as the cart changes after the sale.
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
  backoff (max 10 s), 45 s watchdog, reconnect on visibility / pageshow / online; the QR is hidden after 5 s offline and a
  banner shows after 10 s; reloads every 3 h only while idle / closed. `?app=display` manifest so the Home Screen icon
  opens `/customer-display` standalone.
- **Till**: `useCustomerDisplay()` on `/pos`; button "จอลูกค้า" (touch screen: next to log out; list view: icon under the
  logo, because the bottom bar has no room at 1093 px; dot = an iPad is connected) opens the pairing
  dialog (type code, Enter; list with เลิกจับคู่; Esc returns to the scan box).
- **Settings > อุปกรณ์**: card "จอลูกค้า (ไอแพด)" (ADMIN / MANAGER): table, rename, unpair with confirm.

## API (`/api/customer-display`)

| Method / path | Auth | Purpose |
| --- | --- | --- |
| POST `pair/start` | none (20 / min / IP) | iPad gets a 6-digit code + secret |
| GET `pair/status?code&s=` | code secret | iPad polls; gets its token once after approval |
| GET `me?t=` | display token | label / terminal, token check |
| GET `stream?t=` | display token (guard) | SSE snapshots, ping 15 s, `revoked` / `closed` events |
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

- shared `customer-display.spec.ts` (11), backend `customer-display.spec.ts` (8) + `store-flow.e2e-spec.ts`
  "customer display (iPad)" (6, real SSE reader), frontend vitest `customer-display.test.ts` (9),
  Playwright `78-customer-display.spec.ts` (9: pairing by keyboard, cart, QR equality decoded from both screens and
  after a numpad change, Esc removes the QR, cash change + thanks, idle after 30 s, reload stays paired, closed,
  settings unpair, tunnel 404). `CUSTOMER_DISPLAY_SHOT_DIR=<dir>` saves screenshots at DSF 2.

## Known gaps (later rounds)

- No LINE add-friend link setting, so no LINE QR on the idle screen.
- Hiding the QR after a connection drop is unit-level only (not in Playwright).
- iPadOS cannot restart Guided Access after a reboot (MDM Single App Mode could).
- Screen Wake Lock needs HTTPS; the guide relies on Auto-Lock: Never instead.
- Points earned on the sale are not shown on the thanks screen; member keypad on the iPad is phase 2.
