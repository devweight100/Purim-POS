# iPad customer display — design plan

> **สรุปสำหรับเจ้าของร้าน:** แผนใช้ไอแพดเป็นจอฝั่งลูกค้า เปิดหน้าเว็บ `http://<เครื่องแม่>:3000/customer-display` จาก Safari
> (เพิ่มลงหน้าจอโฮม) จับคู่กับเครื่องขายด้วยรหัส 6 หลักครั้งเดียว แล้วเห็นตะกร้า ยอดเงิน และ QR พร้อมเพย์แบบสดผ่านเครื่องแม่
> ล็อกไอแพดด้วย Guided Access ไม่ต้องติดตั้งแอปเพิ่ม และไม่ต้องอัปเดตโปรแกรมเครื่องลูก Windows
> เจ้าของร้านเลือก "ตามที่แนะนำ" ทุกข้อ (หัวข้อ 11) และทำเฟส 1 แล้ว: ดู `docs/customer-display-ipad.md`

Status: **phase 1 built** (2026-12-18). The owner accepted every recommendation in section 11; the LINE QR on the
idle screen was left out because the system has no LINE add-friend link setting yet. Implementation: `docs/customer-display-ipad.md`.
Related: `docs/android-pos.md` and the Android dual-screen work on branch `ccr-50ffce6b-o1ttxx` (not merged into `main`).

---

## 1. Goal and limits

- An iPad stands on the counter facing the customer, open 8–9 hours a day.
- It shows: the items being sold (live, as the cashier scans), totals / discount / member, the PromptPay QR with the
  locked amount at payment time, cash received / change, a thank-you screen, and an idle screen when no one is buying.
- It opens a page served live by the shop's server PC (no app install, no App Store). One server update reaches it.
- **Anti-goals:** the iPad never changes a price, a bill or a member on its own; it has no staff login and no staff
  API access; it is never reachable from the internet (tunnel allowlist unchanged); the cashier's scan / keyboard
  flow is never slowed or blocked by the display.

## 2. Topology

```
 Cashier PC (Electron or browser)            Server PC                                  iPad (Safari, Home Screen app)
 /pos  ── cart / payment changes ──►  POST /api/customer-display/publish   ──►  in-memory latest snapshot per terminal
          (coalesced ≤ 1 per 100 ms,      (staff JWT + terminalId)                 │
           fire-and-forget)                                                        ▼
                                          GET /api/customer-display/stream?t=<display token>  (SSE)  ──►  /customer-display
                                          replays the latest snapshot on connect, ping every 15 s
```

Difference from the Android plan: there the cashier page and the customer screen ran on the **same device** and
talked through the native bridge (`electronAPI.customerDisplay.publish`). An iPad is a separate device, so messages
must go **through the server**. Everything else (snapshot format, screens, modes) stays the same.

## 3. Live cart transport

### 3.1 Choice: full snapshots over HTTP POST in, SSE out (recommended)

| Option | Verdict |
|---|---|
| **POST snapshot → server memory → SSE to the iPad** | **Chosen.** SSE already works in this stack (`backend/src/events/`, through the Next rewrite), Safari supports `EventSource`, auto-reconnects, no new library. |
| WebSocket (socket.io / ws) | Not needed for one-way data; new dependency, new proxy path. |
| Reuse the monitor's `sync-live-state` / `liveState` | No: different shape (no QR, no payment state), 300 ms debounce, carries `screenSnapshot`, and the monitor contract would couple to a customer-facing screen. The publish call is placed next to it in the same POS lifecycle, but is a separate endpoint. |
| iPad polls every 1 s | Simple but slow (up to 1 s lag) and wasteful 9 h/day. Only as a fallback if SSE fails on a device. |
| Peer-to-peer (WebRTC / LAN direct) | Overkill; browsers on the cashier PC cannot open a server socket. |

### 3.2 Protocol

Reuse `protocol.ts` v1 from the Android branch unchanged in meaning (full snapshot, not deltas):
`mode` (`idle | cart | payment | thanks`), `storeName`, `lines[]`, `discount`, `total`, `itemCount`, `member`,
`payment` (CASH / QR / SPLIT with `qrPayload`, `accountName`), `ads`. Add only:

- `seq` (increasing integer per terminal page load + `sessionId`) — the iPad drops anything older than what it shows.
- `sentAt` (cashier clock, ISO) — diagnostics only, never used for logic.

Totals come from the cart store getters (`shared/src/pricing.ts`); the display never recomputes. The PromptPay payload
is built on the cashier side with `shared/src/promptpay.ts` (the same string as the cashier's own QR) and only drawn
on the iPad.

### 3.3 Server side (new small module, in memory)

- `POST /api/customer-display/publish` — `JwtAuthGuard`; body `{ terminalId, snapshot }`, validated and size-capped
  (≤ 64 KB, ≤ 300 lines; same style as `telemetry-input.ts`). Keeps `latest[terminalId]` in a `Map` and pushes it to
  the SSE subscribers of that terminal only. Returns 204 at once. No database write per scan.
- `GET /api/customer-display/stream?t=<token>` — display token (section 4), not a staff JWT. Sends `snapshot` events,
  `ping` every 15 s, and the latest snapshot immediately on connect (this replaces the Android `hello` replay).
- Latest snapshot expires after 10 min without a publish (→ the iPad goes idle). Restarting the server loses only
  this in-memory state, which the next publish restores.
- Neither path is added to `shared/src/public-exposure.ts`; a tunnel-style request gets 404 / 403 as today, covered
  by a test. The staff-remote host (`STAFF_REMOTE_HOST`) needs no change; displays are LAN only.

### 3.4 Cashier side

- `use-customer-display.ts` from the Android branch (mode machine: cart → payment → thanks 5 s → idle after
  `idleSec`), with a **transport interface**: `serverRelayTransport` (new, `fetch` POST, `keepalive`, never awaited
  on the scan path, errors swallowed and logged once) and later `nativeBridgeTransport` if Android comes back.
- Publishes only when the server says a display is paired to this terminal (`GET /api/customer-display/paired?terminalId=`
  on POS load + realtime entity `customerDisplay`), so shops / terminals without an iPad send nothing.
- Coalescing: at most one POST per 100 ms; the last state always wins and is always sent (trailing edge).
  Target latency scan → iPad: **< 300 ms** on the shop LAN.
- Payment state: `payment-display-store.ts` written by `PaymentModal` (new sales only), as on the branch.

### 3.5 Safety rules for money on the iPad

- A QR is shown **only** inside a `payment` snapshot. Cancelling / editing the payment publishes a new snapshot at
  once (QR disappears or changes).
- If the SSE connection is lost for more than **5 s while in `payment` mode**, the iPad hides the QR and shows
  "กรุณาสแกน QR ที่จอพนักงาน" — a stale QR with an old amount must never stay on screen.
- If the cashier PC goes offline (POS offline outbox mode), publishes fail silently; the cashier's own QR in the
  PaymentModal still works exactly as today. The iPad shows idle / "กำลังเชื่อมต่อ" — never a wrong amount.
- The account **name** is shown, never the account number. Member names are masked (`mask-name.ts`).

## 4. Pairing the iPad with a cashier terminal

Goal: no staff password typed on the iPad, one-time setup, easy to redo, revocable.

1. iPad opens `/customer-display` with no token → **pairing screen**: big 6-digit code (valid 10 min, refreshes) and
   "ไปที่เครื่องขาย > เมนู > จับคู่จอลูกค้า แล้วพิมพ์รหัสนี้".
   The iPad holds a long-poll / SSE on `GET /api/customer-display/pair/:code/wait` (public on LAN, rate-limited).
2. On the cashier PC (logged in, on `/pos`, any role that can sell): menu **"จับคู่จอลูกค้า"** → dialog, focus in the
   code field, type 6 digits, Enter → `POST /api/customer-display/pair { code, terminalId, label }`.
   The terminal is the one whose `getTerminalId()` is on this PC — no list to pick from, so it cannot pair the wrong till.
3. The server creates a **display token** (random 32 bytes; only its hash stored), bound to that `terminalId`, and
   hands the token to the waiting iPad once. The iPad stores it in `localStorage` and connects to the stream.
4. **ตั้งค่า > จอลูกค้า** (ADMIN / MANAGER) lists paired displays: label, terminal name, last seen, IP, connected now;
   buttons "เลิกจับคู่" (revokes; the iPad drops back to the pairing screen) and rename. One terminal may have
   several displays; one display belongs to one terminal; re-pairing a display moves it.

Storage: table `customer_display_device` (id, label, terminal_id, token_hash, created_by, created_at, last_seen_at,
last_ip, revoked_at) — additive migration. Pairing codes live in memory only (lost on restart = just show a new code).

What the token can do: read the stream of its own terminal, send a `memberRequest` (phase 2), nothing else.
Rate limits: pair attempts 5 / min per IP; wrong codes never reveal whether a code exists.

Recovery: iPad "Clear website data" or a new iPad → shows a new code; pair again in 10 seconds.
Note for iOS: data of a Home Screen web app is separate from Safari's; pair **after** adding to the Home Screen.

## 5. Screens (iPad, landscape)

Design size: landscape 1180×820 CSS px (iPad 10th gen / Air 11") and must also fit 1080×810 (iPad 9th gen) and
1024×768 (older iPads); portrait 820×1180 supported as a stacked layout. Thai UI, large type, high contrast,
`docs/ui-style.md` colours. No scrolling except the item list. Touch targets ≥ 56 px (keypad only).

### 5.1 Cart (cashier scanning)

```
┌────────────────────────────────────────────┬──────────────────────────────┐
│ [logo] ร้านภูริม                     ● สด   │                              │
├────────────────────────────────────────────┤      ยอดรวม                  │
│ ▸ [รูป] สว่านไร้สาย 12V        1 ×  1,290 │      ฿ 1,534.00              │
│         ส่วนลด ฿50/หน่วย          1,240.00 │      (ตัวเลขใหญ่ ~80px)      │
│   [รูป] ดอกสว่าน 6 มม.         2 ×     45 │                              │
│                                    90.00 │   4 รายการ · ส่วนลด ฿50       │
│   [รูป] เทปพันสายไฟ             3 ×     68 │                              │
│                                   204.00 │   สมาชิก: สมชาย ก***          │
│   …  (newest on top, flashes 1 s)          │   แต้มสะสม 1,250              │
│                                            │  ┌────────────────────────┐  │
│                                            │  │  โฆษณา (ถ้าเปิดไว้)      │  │
│                                            │  └────────────────────────┘  │
└────────────────────────────────────────────┴──────────────────────────────┘
```

### 5.2 Payment — PromptPay QR

```
┌─────────────────────────────────┬─────────────────────────────────────────┐
│   ┌───────────────────────┐     │   ชำระด้วยพร้อมเพย์                       │
│   │                       │     │                                         │
│   │      QR ≥ 360 px      │     │   ยอดที่ต้องชำระ                         │
│   │                       │     │   ฿ 1,534.00   (~96px)                  │
│   └───────────────────────┘     │                                         │
│   [PromptPay logo]              │   ชื่อบัญชี: บจก. ภูริม ซัพพลาย            │
│   สแกนด้วยแอปธนาคาร             │   (ไม่แสดงเลขบัญชี)                      │
│                                 │   4 รายการ                              │
└─────────────────────────────────┴─────────────────────────────────────────┘
```

Split payment: QR for the transfer part + "เงินสด ฿x" line. Cash: "รับเงิน ฿2,000 · เงินทอน ฿466" in large type.
Fixed (non-PromptPay) bank QR image: shown as the account's QR picture with the amount printed above it
(customer must type the amount — same as the cashier screen today).

### 5.3 Thanks (≈ 5 s after a sale)

"ขอบคุณค่ะ" + change (cash) + points earned for members, then back to idle/cart.

### 5.4 Idle — no customer

- Starts after the cart has been empty for `idleSec` (default 30 s, setting already designed on the branch).
- Content, in priority: ads playlist (if any, phase 3) → otherwise shop logo + name, "ยินดีต้อนรับ", clock / date
  (Bangkok), optional "สแกนเพิ่มเพื่อน LINE ร้าน" QR (uses the existing shop LINE link if set).
- Dark background in idle; logo / clock drift a few pixels every few minutes (burn-in care on OLED iPad Pro, and it
  shows the page is alive).
- **Closed:** if the terminal has no open shift (or no publish/heartbeat for 10 min), show a near-black screen with a
  small "ปิดให้บริการ" — saves power and avoids a bright screen when the shop is closed.

### 5.5 Connection states (small, never blocking)

- Corner dot: green = live, grey = reconnecting. After 10 s disconnected: thin banner "กำลังเชื่อมต่อเครื่องแม่…".
- Payment + disconnected > 5 s → QR hidden (section 3.5).
- Server unreachable when the page loads → offline screen that retries every 5 s and reloads itself when the server
  is back (no manual tap needed in the morning).

## 6. Running 8–9 hours a day (web page side)

- `EventSource` auto-reconnects; plus a watchdog: no `ping` in 45 s → close and reopen. Reopen also on
  `visibilitychange` / `pageshow` (iPad wakes, Wi-Fi returns).
- Planned soft reload every ~3 hours, **only in idle mode**, to clear Safari memory growth (videos, images).
- Screen Wake Lock API needs HTTPS; the shop LAN is HTTP, so the iPad's own settings keep the screen on (section 7).
  If the owner later serves the LAN over HTTPS, `navigator.wakeLock` can be added as a bonus.
- Video ads: `<video muted playsinline autoplay>` (required for iOS autoplay); images preferred for the first rollout.
- No staff API calls, no IndexedDB, nothing big in `localStorage` (only the display token + label).

## 7. iPad setup guide (for the owner, Thai guide to be written in `Installer/Server/คู่มือ-จอลูกค้า-iPad.txt`)

1. Same Wi-Fi as the shop LAN. Prefer the 5 GHz SSID; give the iPad a **DHCP reservation** in the router (optional).
2. Safari → `http://<server-ip>:3000/customer-display` → Share → **Add to Home Screen** → open from the icon
   (full screen, no address bar). The page provides `apple-mobile-web-app-capable`, title, icon (existing
   `/app-icon/180`) and a manifest with `display: standalone`.
3. Pair with the 6-digit code (section 4).
4. Settings → Display & Brightness → **Auto-Lock: Never**. Brightness ~60–70 %, **Auto-Brightness on**, True Tone off.
5. Settings → Accessibility → **Guided Access: On** → Passcode Settings → set a passcode (not the iPad's own) ;
   Face ID / Touch ID to end: off (customers face the screen). **Display Auto-Lock (inside Guided Access): Never** —
   Guided Access has its own auto-lock that overrides the normal one.
6. Open the Home Screen app → triple-click the side / Home button → Options: Touch **on** (keypad in phase 2; off in
   phase 1 if the owner wants zero touch), Volume buttons off, Sleep/Wake button off, Motion off,
   Keyboards off → Start. To leave: triple-click + passcode.
7. Notifications: **Focus / Do Not Disturb** scheduled all day (or turn off notifications), so banners never cover the QR.
   Turn off "Hey Siri" / Siri on lock, and automatic iPadOS updates during opening hours (Settings → General →
   Software Update → Automatic Updates: install off, or overnight only).
8. Power: keep on a charger all day with a stand. On models that offer it, Settings → Battery → Battery Health &
   Charging → **80 % limit** to protect the battery when plugged in 9 h/day.
9. Morning routine: unlock → the app is still in Guided Access → it reconnects by itself. If the iPad restarted,
   open the app icon and start Guided Access again (iPadOS cannot auto-start Guided Access after a reboot; Single App
   Mode via MDM / Apple Configurator can, optional for a later round).

## 8. Reuse of the Android dual-screen branch (`ccr-50ffce6b-o1ttxx`)

The branch forked from `main` at `01e9e67` (2026-12-04); `main` has 87 commits since. It was **never merged**, so
nothing is live. Port selected files onto a new branch from current `main` — **do not merge the branch** (it carries
`android/`, an APK release job and Android bits we do not want now).

| Part on the branch | Reuse for iPad | Notes |
|---|---|---|
| `lib/customer-display/protocol.ts`, `snapshot.ts`, `build-snapshot.ts`, `mask-name.ts`, `format.ts` + tests | **As is** (~100 %) | add `seq` / `sentAt` |
| `payment-display-store.ts` + test, `PaymentModal.tsx` hook-up (17 lines) | **Yes**, re-apply by hand | `PaymentModal` changed on main since (60 lines) |
| `use-customer-display.ts` + test | **Logic yes, transport no** | swap `electronAPI.customerDisplay.publish` for a transport interface + server relay |
| `display-receiver.ts` (window `postMessage`) | **Replace** | becomes an SSE receiver; keep the v1 validation |
| `app/customer-display/` page + `components/customer-display/` (Cart, Payment, Idle, Thanks, AdPlayer, MemberKeypad) | **Yes, restyle** | sized for a 1920×1080 second screen; redo for iPad sizes, add pairing / offline / closed states |
| `lib/promptpay-qr.ts` change | **Yes** | payload helper for the display |
| Member keypad + `MemberRequestPanel.tsx` + `member-request.ts` + `use-pos-keyboard.ts` changes + e2e 63 | **Phase 2** | needs the iPad → server → cashier path (token-authenticated POST + per-terminal event to `/pos`); `use-pos-keyboard.ts` changed on main, re-apply carefully |
| Ads: backend `customer-display` module, migration `customer_display_media`, settings tab, `playlist.ts`, e2e 64 | **Phase 3** | works as is on the LAN; migration date must be renamed to sort after main's latest migration; the iPad uses the browser cache instead of the Android `MediaCache` |
| e2e `62-customer-display.spec.ts` | **Adapt** | drive the page through the server relay instead of the fake bridge |
| `android/` (Kotlin app, Presentation, printers, updater), `client-app` Android endpoints, release job, `device-settings.ts` / `electron-api.ts` Android parts, `VersionInfo.tsx` | **No** | Android only; stays on the branch for later |

Rough share: about 60–70 % of the **web** customer-display code is reusable; 0 % of the Android app.
Known minors listed in `docs/android-pos.md` §8 for the web parts (e.g. publisher reloading customers per publish,
`display-receiver` not checking `event.source`) are fixed while porting.

## 9. Phases

1. **Phase 1 — live display (MVP):** server relay + pairing + display token, cart / payment (QR, cash, split) /
   thanks / idle (logo, clock) / closed / offline states, settings list of paired displays, Thai iPad guide.
   No migration other than `customer_display_device`. No desktop change.
2. **Phase 2 — member keypad** on the iPad with cashier Enter / Esc confirmation (port from the branch).
3. **Phase 3 — ads** (images, then video) from the branch's media module.

Each phase: Vitest (snapshot / mode machine / validation), backend e2e (publish → stream, token scope, revoke,
tunnel 404, rate limits), Playwright (POS scan → display page updates; payment QR appears / disappears; disconnect
hides the QR; keyboard pairing dialog), screenshots of the display at 1180×820, 1080×810, 1024×768 and 820×1180 plus
the usual three POS sizes for the pairing dialog. Real-iPad checklist (Guided Access, 9-hour soak, Wi-Fi drop,
server restart, morning wake) done by the owner with a Thai checklist.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Wi-Fi drops → stale QR | QR hidden after 5 s disconnected in payment; cashier QR unchanged |
| Safari kills / reloads the page after hours | full snapshot replay on connect; idle-only planned reload; watchdog |
| Extra load from POSTs per scan | ≤ 10 / s per terminal, in memory, tiny bodies; only for paired terminals |
| Wrong till paired | pairing is done on the till itself (`getTerminalId()`), label shown on the display corner |
| Someone on the LAN reads the stream | needs a display token; codes rate-limited and short-lived; content is what the customer already sees |
| iPad restarts and leaves Guided Access | Thai morning checklist; optional MDM Single App Mode later |
| Terminal id fallback in a plain browser (localStorage) changes | re-pair; settings page shows last seen per display |

## 11. Questions for the owner (with recommendation)

1. **Which iPad model / size, landscape or portrait?** Recommended: landscape on a stand.
2. **One iPad per till, or one iPad for several tills?** Recommended: one per till (pairing binds to one terminal).
3. **Touch on the iPad in phase 1?** Recommended: touch off in Guided Access for phase 1 (display only); member keypad
   comes in phase 2.
4. **Show product photos in the list?** Recommended: yes, small thumbnail when the product has one.
5. **Idle screen content:** logo + clock only, or also the LINE "add friend" QR? Recommended: logo + clock + LINE QR
   when the shop LINE link is set.
6. **Android dual-screen branch:** keep it parked for later (recommended), or drop it?
7. **Who can pair a display:** any cashier on their till (recommended, it is the till's own screen) or managers only?
