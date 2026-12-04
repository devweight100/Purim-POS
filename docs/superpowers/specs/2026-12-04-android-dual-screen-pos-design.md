# Android dual-screen POS (cashier + customer display + built-in printer) — Design

> **สรุปสำหรับเจ้าของร้าน:** แบบร่างสำหรับทำแอป Android ของร้าน ใช้กับเครื่อง POS แบบ 2 จอที่มีเครื่องพิมพ์ใบเสร็จในตัว
> จอแคชเชียร์ใช้หน้าขายเดิม จอลูกค้าแสดงรายการสินค้า รูป ยอดรวม และ QR พร้อมเพย์ตอนจ่ายเงิน ลูกค้ากดเบอร์สมาชิกเองได้แต่แคชเชียร์ต้องกดยืนยัน
> ตอนว่างและระหว่างคิดเงินมีโฆษณา (รูป/วิดีโอ) ที่ร้านอัปโหลดเองจากหลังบ้าน

Status: approved by the owner · 2026-12-04

---

## 1. Intent and why

The shop wants to sell at the counter on an **Android all-in-one POS with two screens** (cashier + customer facing)
and, ideally, a **built-in 80mm receipt printer**. This round covers **front-of-store selling only** (`/pos`);
back office stays on the Windows PCs / browser. No device has been bought yet; this design must not lock the shop to
one brand.

The customer screen is wanted for three reasons the owner gave:
1. customers see what they are buying (items with photos, total), and the PromptPay QR when paying by transfer;
2. customers can enter their own phone / member code to collect points (cashier confirms);
3. the screen promotes the shop's products with owner-chosen images and videos, both while idle **and during checkout**.

## 2. Goals, non-goals, anti-goals

**Goals**
- G1. An Android app (`android/`) that opens the shop server's POS full screen on the cashier display, like the
  Electron client does on Windows: server address setup, durable terminal id, silent 80mm receipt printing (Thai
  correct), cash drawer kick, update prompts.
- G2. A customer display page shown on the device's secondary screen: cart lines with product photo, discount,
  total; payment screen with PromptPay QR (amount locked) / cash received & change; thank-you screen; ads.
- G3. Customer self-entry of phone / member code on the customer screen (touch keypad), confirmed by the cashier
  (Enter = accept, Esc = reject) before the member and their price level apply to the bill.
- G4. Ads: owner uploads images and MP4 videos in the back office, orders them, sets per-image duration, turns items
  on/off. Shown full screen when idle and in a side panel during checkout; hidden (QR full screen) during payment.
- G5. Works with the two candidate devices (Sunmi T3 PRO MAX, iMin Swan 2 dual-display + printer) through one
  printer adapter interface; an external LAN ESC/POS printer works as fallback.

**Non-goals (this round)**
- Back office on Android; A4 documents and barcode stickers printed from Android (A4 goes to Android's system print
  dialog at best; stickers are not offered).
- Card terminals / payment SDKs, built-in scales, NFC member cards, customer-facing sound.
- Any customer-display feature on Windows clients (the protocol allows a later port, nothing is built for it).
- A Play Store listing; the APK is side-loaded from the shop server.

**Anti-goals (would be a failure even if it works)**
- The customer screen slows or blocks the cashier: a scan must never be lost or delayed because of the display or a
  pending member request.
- A customer can change prices on their own (member level applying without cashier confirmation).
- Business rules duplicated in Kotlin or in the customer page (prices, totals, VAT, points, QR payload). The display
  shows values the POS already computed via `shared/src/`.
- Member data leaking to the queue: the customer screen never shows a full phone number or full name.
- Anything that breaks or changes the Windows/Electron clients or the existing POS keyboard / scanner flow.

## 3. Constraints (from AGENTS.md and the codebase)

- Live production system. Migrations additive only; Prisma pinned 6.19.3; no major upgrades of core packages.
- Keyboard first on the cashier screen (Enter / Esc / focus rules); the global scan-burst detector
  (`lib/pos/scan-burst.ts`, ≥4 keys ≤35 ms + Enter/Tab) and `routeScan` in `use-pos-controller.ts` stay the single
  scan path.
- UI text Thai; code/docs English; before/after screenshots for UI changes (1366×768, 1920×1080, 1093×614).
- One rule, one place: totals, prices, PromptPay payload (`shared/src/promptpay.ts`) are computed where they are today.
- Tunnel isolation untouched: nothing new may become reachable from `/shop` hosts.
- Desktop (`desktop/`) is not modified.
- No real device in the development environment: everything must be testable with an emulator / fakes, and a device
  checklist is delivered for the first real-hardware test.

## 4. Hardware recommendation (for the owner's purchase)

Candidates: **Sunmi T3 PRO MAX** (the plain T3 Pro has *no* printer) or **iMin Swan 2** in the dual-display +
printer configuration. Both: 15.6" FHD cashier screen, 10.1" or 15.6" customer screen, Seiko 80mm printer.
Before buying, confirm with the Thai distributor: auto-cutter; cash-drawer port; USB ports for the scanner; LAN port;
**customer screen is touch** (required for G3); Thai warranty/service. The software supports both brands; the first
real-device test happens on whichever is bought.

## 5. Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| 1 | **Native Kotlin shell** loading the server's web app in a WebView; Android `Presentation` API puts a second WebView (`/customer-display`) on the customer screen; JS bridge for print / drawer / display messages | New Android code to maintain; app-side changes need re-install on each device. Screens, ads, member flow all stay in the web app (one server update reaches every device). Local messaging = instant, works offline | **Chosen** by the owner |
| 2 | Capacitor wrapper | Printer plugins are community-quality; no usable secondary-display plugin, so Kotlin is needed anyway; extra toolchain | Rejected |
| 3 | Chrome / PWA only | No install, but cannot reach the built-in printer or open a page on the built-in second screen | Rejected |

## 6. Design

### 6.1 Android app (`android/`)

- Kotlin, single Activity, Gradle project in `android/`; minSdk 28, target current; landscape, immersive full screen,
  keep screen on.
- Start flow mirrors `desktop/`: stored server URL → load `<server>/start` (which already routes POS users to `/pos`);
  on failure a native setup screen (Thai) to enter / test the server address. LAN auto-scan is optional (builder).
- **Bridge:** exposes `window.electronAPI` with the subset of the Electron API the POS uses, plus
  `platform: 'android'` and `printCapabilities: { labelPages: 0 }`, so existing frontend code (`electron-api.ts`,
  `terminal-id.ts`, `pdf-print-service.ts`, `cash-drawer-service.ts`) keeps working. A document-start script wraps the
  synchronous `@JavascriptInterface` methods into Promises where the Electron API returns Promises.
  The bridge is injected **only for the configured server origin** (`WebViewCompat.addDocumentStartJavaScript` with
  an origin rule). The builder must audit every `electronAPI` / `isDesktop` use in `frontend/src` and decide per
  call whether Android behaves like desktop or like the browser; Windows-only items (GPU toggle, printer-name
  dropdowns, label printing) are hidden on Android.
- Methods: `getTerminalId` / `setTerminalId` (SharedPreferences), `getAppVersion`, `checkAppUpdate` /
  `installAppUpdate`, `getPrinters` (one entry: the detected built-in / configured printer), `printSilent`,
  `kickDrawer`, `getConfig` / `saveConfig`, `reloadApp`, and the customer-display methods in 6.3.

### 6.2 Printing

- 80mm jobs: same contract as desktop — the web app sends the slip HTML (`printSilent({ html, format: '80mm' })`).
  Native renders it in an off-screen WebView 576 dots wide, captures the bitmap, converts to 1-bit using the same
  threshold approach as `desktop/escpos-raster.js`, and prints it as an image, then feed + cut. This keeps Thai text
  exactly as on screen and matches Windows output.
- `PrinterAdapter` interface (`printBitmap`, `cut`, `openDrawer`, `status`), implementations:
  `SunmiPrinter` (Sunmi printer service), `IMinPrinter` (iMin printer SDK), `EscPosLanPrinter` (raw TCP 9100,
  fallback / external printer). Auto-detect by manufacturer; override in the app's settings screen.
- A4 jobs: Android `PrintManager` dialog. Label jobs: not offered (`labelPages: 0` already hides them).
- Printer errors (no paper, cover open) surface as the existing print-failure toast in Thai.

### 6.3 Customer display

**Screen hosting.** `DisplayManager` finds the secondary display; a `Presentation` hosts a second WebView that loads
`<server>/customer-display`. Display plug/unplug and app resume re-create it. No secondary display = feature silently
off (single-screen Android devices still work as a POS).

**Messaging (local, through native).** Cashier page → `electronAPI.customerDisplay.publish(state)` → native →
customer WebView (`postWebMessage`). Customer page → `electronAPI.customerDisplay.send(event)` → native → cashier page
listener (`electronAPI.customerDisplay.onEvent(cb)`). No server round trip, so it works while the POS is offline.

**Protocol** (`frontend/src/lib/customer-display/protocol.ts`, versioned `v: 1`). The cashier publishes a full
snapshot (not deltas) on every relevant change, coalesced to at most one per ~50 ms:
- `mode`: `idle` | `cart` | `payment` | `thanks`
- `lines[]`: name, qty, unit name, unit price, line total, line discount note, `thumbUrl` (from the product the POS
  already has; `/api/product-images/:id?size=thumb` is public and cacheable)
- `discount`, `total`, `itemCount`
- `member`: `null` | `{ maskedName, points }` | `{ pending: true }` | `{ notFound: true }`
- `payment`: `{ method: 'CASH', received, change }` | `{ method: 'QR', amount, qrPayload, accountName }`
  (payload built by the existing `promptPayOf` / `shared/src/promptpay.ts`, never by the display)
- `ads`: playlist version id (see 6.5)

Customer → cashier events: `memberRequest { query }` (digits only), `hello` (display (re)loaded → cashier re-sends the
snapshot).

**Where the cashier publishes from.** One hook (e.g. `use-customer-display.ts`) mounted on `/pos`, reading
`useCartStore`, the POS controller's computed totals, the selected member and `PaymentModal` state. It is a no-op when
the bridge has no `customerDisplay`. It must not run on the scan path synchronously (publish is fire-and-forget).

**Customer page `/customer-display`.** A Next.js route outside the back-office shell, no navigation, no login screen
of its own and **no API calls with staff credentials**: it only renders snapshots, loads product thumbnails and ad
media. Layouts for 1280×800 (10.1") and 1920×1080 (15.6"):

```
cart (ads on during sale)                       payment (QR)                 idle
┌──────────────────────┬─────────────┐   ┌──────────────────────────┐   ┌─────────────────┐
│ [img] รถของเล่น 2  240.00 │             │   │   ชำระด้วยการโอน / QR      │   │                 │
│ [img] เทปกาว    1   35.00 │  ▶ ad video  │   │      ┌────────┐          │   │   ad image /    │
│ ...                  │  / images    │   │      │  QR    │  ฿ 320.00 │   │   video, full   │
│──────────────────────│  (muted,     │   │      └────────┘          │   │   screen loop   │
│ ส่วนลด          -15.00 │   looping)   │   │  บัญชี: ร้าน Purim         │   │                 │
│ ยอดรวม     ฿ 320.00 │             │   └──────────────────────────┘   └─────────────────┘
│ [ กดเบอร์สะสมแต้ม ]    │             │   cash: ยอด / รับเงิน / เงินทอน      thanks: ขอบคุณครับ (≈5 s)
└──────────────────────┴─────────────┘
```
- Newest line on top (latest scan visible without scrolling); long bills scroll the list, total stays fixed.
- `thanks` for ~5 s after a completed sale (aligned with the POS success screen's auto close), then `idle` /
  next `cart`.
- `idle` begins after the cart has been empty for N seconds (setting, default 30 s).

**Member keypad (G3).** Button "กดเบอร์สะสมแต้ม" opens an on-screen digit pad (phone or member code, digits only,
max 15). Submit → `memberRequest` → display shows "รอพนักงานยืนยัน". On the cashier page:
- **keys** *(builder's call)*: the panel's Enter / Esc act only when the scan box is empty, its search dropdown
  is closed and no POS dialog is open; otherwise every key keeps its current meaning. The panel also has
  ยืนยัน / ไม่ใช้ buttons (touch / mouse). This keeps the panel from stealing a key the cashier relies on;
- the query is resolved with the POS's existing member lookup (same matching rules as the member picker / member
  scan, `lib/pos/member-scan.ts`); 0 or several matches → the display shows "ไม่พบสมาชิก กรุณาแจ้งพนักงาน" and the
  cashier sees nothing blocking (a small notice only);
- exactly one match → a non-blocking confirm panel on the cashier screen: "ลูกค้าขอใช้สมาชิก: <full name> (<price
  level name>) · Enter = ยืนยัน · Esc = ไม่ใช้"; if a member is already on the bill: "เปลี่ยนจาก X เป็น Y";
- Enter applies the member through the same code path as choosing them in the member picker (price level, points);
  Esc rejects; the display shows "ใช้สมาชิกแล้ว: สมชาย ใ*** · แต้มสะสม 1,250 แต้ม" (points shown: owner's decision) or "พนักงานไม่ได้ยืนยัน";
- **a scan while the panel is open goes to the cart as usual** (the panel must not take focus from the scan path; it
  is handled through `routeScan` rules, not as a modal dialog). The panel stays until Enter / Esc / bill finished;
- one pending request at a time; a new request replaces the old; requests are ignored while in `payment` mode;
- masking rule (`frontend/src/lib/customer-display/mask-name.ts`): first word + first letter of the second word +
  `***`; company names: first 6 characters + `***`; phone numbers never shown.

### 6.4 Ads in the back office

- New settings section **ตั้งค่า > จอลูกค้า** (admin / manager): list of media (thumbnail, type, duration for
  images, on/off), upload, keyboard reorder (↑/↓ with a modifier, plus buttons), delete with confirm. Settings: idle
  delay (seconds), "แสดงโฆษณาระหว่างคิดเงิน" on/off (default on). Follows `docs/ui-style.md`, keyboard rules, no
  horizontal scroll at the 3 sizes.
- Formats: images JPG/PNG/WebP ≤ 10 MB (default 8 s each); video MP4 (H.264/AAC) ≤ 100 MB, always played muted to
  its end. Upload validated by MIME sniffing on the server, not by extension.

### 6.5 Backend: ad media

- Module `customer-display` (`/api/customer-display/*`):
  `GET media` (playlist: ordered active items + playlist version), `GET media/:id/file` (streams the file,
  `Range` support for video, `Cache-Control: immutable`, URL keyed by content hash), `POST media` (multipart upload),
  `PATCH media/:id` (duration, active, order), `DELETE media/:id`, plus the two settings fields on `StoreSettings`.
- Model `CustomerDisplayMedia` (additive migration): id, kind (`IMAGE`|`VIDEO`), originalName, mimeType, sizeBytes,
  sha256, durationSec (images), sortOrder, isActive, createdAt, updatedAt. Settings: `customer_display_idle_sec`
  (default 30), `customer_display_ads_during_sale` (default true).
- **File storage on the server disk** (`<install dir>/data/customer-display/<sha256>.<ext>`), metadata in
  PostgreSQL. Reason: 100 MB videos inside PostgreSQL would bloat every `pg_dump` backup. Consequence: ad files are
  not in the database backup; losing the server disk means re-uploading ads (acceptable: not business data).
  *(Builder's call recorded here; the owner may override.)*
- Read endpoints: the customer page cannot send the bearer token from `<video src>` / `<img src>`; like
  `product-images`, file URLs are public on the LAN by unguessable id+hash, read-only. **Must not be in the
  public-exposure allowlist** (tunnel stays closed). Writes need admin/manager.
- SSE `settings`-style invalidation event (`customer_display`) when media changes, so the POS republishes the
  playlist version.
- On Android, native caches media files by hash in app storage and serves them to the customer WebView via
  `shouldInterceptRequest`, so videos play from local storage and survive a brief LAN outage. Cache is pruned to the
  current playlist.

### 6.6 Distribution and updates

- GitHub Actions (`release.yml`) builds a **signed** APK on the existing `vX.Y.Z` tag → assets
  `Purim-POS-Android.apk` + `android-version.json` (version, sha256, size). The server's update download places them
  next to the client installer; `client-app.controller.ts` gains an Android variant serving them on the LAN.
- The app checks the server version on start and offers update (Android installer, `REQUEST_INSTALL_PACKAGES`).
- **The Android job never breaks a Windows release** *(builder's call)*: it runs only when the signing secrets exist
  (otherwise it is skipped with a notice); the server update script and `client-app.controller.ts` treat missing
  Android assets as "no Android app yet".
- Signing key: generated once **by the owner on their PC with a provided script + Thai guide**, stored as GitHub
  Actions secrets and a private offline copy; a lost key means re-installing every device by
  hand — documented for the owner. No secret in the repo.
- Android versioning follows the release tag (versionCode derived from X.Y.Z).

### 6.7 Input on Android

- USB / Bluetooth HID scanners deliver key events to the WebView: the scan-burst detector works unchanged. Verify on
  device that the soft keyboard does not pop up over the cashier screen when a hardware keyboard / scanner is present
  (Android setting + `inputmode` handling on the scan box if needed).
- Cashier screen CSS viewport: the WebView must give the POS a viewport the layout tests cover. Builder picks the
  zoom so a 15.6" FHD panel yields 1366×768 or 1920×1080 CSS px; add the customer display sizes 1280×800 and 1920×1080
  to the layout checks.

### 6.8 Offline

POS offline selling (IndexedDB cache + outbox) runs in the WebView as in the browser. Customer display keeps working
(local messaging); thumbnails / ads that are not cached are simply absent.

## 7. Phasing (each phase shippable)

1. Android shell: server setup, terminal id, 80mm printing (Sunmi + iMin + LAN adapters), drawer, update check, APK
   in release.
2. Customer display: protocol, cashier publish hook, `/customer-display` cart / payment (QR, cash) / thanks / idle.
3. Member keypad + cashier confirm panel.
4. Ads: backend media module + migration, back-office "จอลูกค้า" page, playback (idle full screen + during-sale
   panel), Android media cache.

**Release timing** *(builder's call)*: all four phases are built now, before a device is bought. The Sunmi and
iMin adapters are written against their SDK docs and are only proven on the first real device (checklist); the LAN
ESC/POS adapter is the fallback. Web/back-end parts are inert on Windows clients (no `customerDisplay` bridge), so
releasing them early is harmless. Vendor SDK licences are checked at the start of phase 1.

## 8. Testing

- Kotlin unit tests: raster conversion (golden bitmaps vs `desktop/test-fixtures`), protocol (de)serialisation,
  printer adapter selection, version compare.
- Vitest: protocol snapshot builder, name masking, member-request reducer, playlist logic.
- Playwright (with a fake `window.electronAPI` incl. `customerDisplay`): `/customer-display` modes at 1280×800 and
  1920×1080; cashier confirm panel (Enter / Esc, scan while panel open still adds to cart, no focus stolen);
  back-office "จอลูกค้า" page keyboard flow and the 3 mandatory sizes.
- Backend e2e: media upload limits / MIME sniff, ordering, permissions, file serving with Range, not reachable via
  tunnel classification.
- Android emulator with a simulated secondary display (developer option) for smoke tests.
- `docs/android-pos-device-checklist.md`: step-by-step real-device test (print Thai slip, cut, drawer, touch on
  customer screen, scanner, unplug LAN mid-sale, update install).

## 9. Left to the builder

Package / class names; Gradle setup; LAN auto-scan on Android; exact WebView zoom choice; Sunmi/iMin SDK versions;
debounce numbers; ad transition styles; icons; exact Thai wording beyond what is quoted above; Kotlin test framework.

## 10. Risks

- No real device available while building: printer/touch behaviour verified only on first purchase (checklist).
- Vendor SDK licence / availability (Sunmi, iMin) — check at phase 1 start; LAN adapter is the fallback.
- Customer screen might not be touch on the bought unit → G3 unavailable on that device (display still works).
