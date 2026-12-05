# Android dual-screen POS (cashier screen + customer display + built-in printer)

> **สรุปสำหรับเจ้าของร้าน:** รอบนี้ทำแอป Android สำหรับเครื่อง POS แบบ 2 จอที่มีเครื่องพิมพ์ในตัว (Sunmi T3 PRO MAX หรือ iMin Swan 2)
> จอแคชเชียร์ใช้หน้าขายเดิม จอลูกค้าแสดงรายการสินค้า ยอดรวม QR พร้อมเพย์ตอนจ่ายเงิน และโฆษณา (รูป/วิดีโอ) ที่ตั้งได้ใน **ตั้งค่า > จอลูกค้า**
> ลูกค้ากดเบอร์สมาชิกเองที่จอลูกค้าได้ แต่แคชเชียร์ต้องกด Enter ยืนยันก่อนทุกครั้ง
> เครื่อง Windows เดิมไม่เปลี่ยนอะไร (ไม่ต้องอัปเดตโปรแกรมเครื่องลูก) ยังไม่ได้ทดสอบบนเครื่องจริง ให้ทำตาม `docs/android-pos-device-checklist.md` เมื่อได้เครื่องมา

Design (approved by the owner): `docs/superpowers/specs/2026-12-04-android-dual-screen-pos-design.md`.
Plan: `docs/superpowers/plans/2026-12-04-android-dual-screen-pos.md`. Build / developer details of the app:
`android/README.md`. Real-device test: `docs/android-pos-device-checklist.md` (Thai).

---

## 1. What was built

| Part | Where | What |
|---|---|---|
| Android app | `android/` (Kotlin, package `com.purim.pos`, minSdk 28, target/compile 35) | Full-screen WebView that opens `<server>/start` (→ `/pos`), exposes `window.electronAPI` like the Electron client, prints 80 / 58 mm slips, kicks the drawer, hosts the customer display on the second screen, caches ad files, updates itself from the shop server |
| Customer display page | `frontend/src/app/customer-display/` + `components/customer-display/` | `/customer-display`: idle (ads or store name) / cart (newest line on top, total fixed, optional ad side panel) / payment (PromptPay QR, cash, split) / thanks (≈ 5 s) / member keypad |
| Cashier side | `frontend/src/lib/customer-display/`, `components/pos/MemberRequestPanel.tsx`, `PaymentModal.tsx`, `pos/page.tsx` | Snapshot publisher hook, payment state store, member request panel (Enter / Esc), Android-aware device settings |
| Ads back office | `components/settings/CustomerDisplaySettings.tsx`, tab **ตั้งค่า > จอลูกค้า** (ADMIN / MANAGER) | Upload JPG / PNG / WebP / MP4, order, on/off, per-image seconds, delete; idle delay and "แสดงโฆษณาระหว่างคิดเงิน" |
| Backend | `backend/src/customer-display/`, `backend/src/version/client-app.controller.ts` | Ad media API with disk storage; Android APK info / download for the LAN |
| Database | migration `20261222000000_customer_display_media` (additive) | Table `customer_display_media`, enum `CustomerDisplayMediaKind`, `store_settings.customer_display_idle_sec` (30), `customer_display_ads_during_sale` (true) |
| Release | `.github/workflows/release.yml` job `android`, `Installer/android/new-signing-key.ps1`, `Installer/Server/คู่มือ-แอป-Android.txt`, `update-from-github.ps1` | Signed APK on the `vX.Y.Z` tag, only when the signing secrets exist; the server update copies it to `downloads\` |

Nothing changed in `desktop/`. Every new frontend path is a no-op without `electronAPI.customerDisplay` /
`platform === 'android'`, so Windows clients behave exactly as before (the server update is enough there).

## 2. Architecture

```
Android all-in-one POS
 ├── cashier screen: MainActivity WebView ── <server>/start → /pos  (same web app as Windows)
 │      window.electronAPI  (assets/bridge-shim.js, injected only on the server origin)
 │        sync:  PurimNative  (@JavascriptInterface: terminal id, app version)
 │        async: PurimNativeMsg (addWebMessageListener, JSON {t:'call'|'publish'|'send'|'hello'})
 │               → BridgeDispatcher → PrintService / AppUpdater / DisplayRelay / config
 │
 └── customer screen: CustomerPresentation (android.app.Presentation, not focusable)
        WebView ── <server>/customer-display ; customer-shim.js exposes only customerDisplay.send
        DisplayRelay keeps the newest snapshot, replays it on hello / page finished
        MediaCache serves cached ad files from filesDir/ads/<h> through shouldInterceptRequest
```

- **Start flow** mirrors `desktop/start-url.js`: stored server base → `<server>/start`; no server or a failed main
  page → native setup screen (Thai: ที่อยู่เครื่องแม่ / ทดสอบการเชื่อมต่อ / บันทึก). Bare host → `http://host:3000`.
- **Viewport:** `ViewportPolicy` sets `WebView.setInitialScale` so the cashier page is 1366 CSS px wide on panels
  narrower than 1920 physical px and 1920 px otherwise — the widths the layout tests cover. Must be confirmed on the
  device (`window.innerWidth`).
- **Input:** USB / Bluetooth HID scanners send key events into the WebView, so `lib/pos/scan-burst.ts` and
  `routeScan` work unchanged. The activity uses `SOFT_INPUT_STATE_ALWAYS_HIDDEN`; the customer `Presentation` is not
  focusable so the cashier keeps keyboard, scanner and IME focus.
- **Origin lock:** shims are injected with `WebViewCompat.addDocumentStartJavaScript` for exactly
  `scheme://host:port` of the configured server; off-origin main-frame navigations are blocked; every `PurimNative`
  method refuses unless the main frame is on the server origin; `BridgeDispatcher` accepts messages only from the main
  frame on that origin. Cleartext HTTP is allowed only to private LAN hosts (checked in code,
  `ServerConfig.isCleartextAllowed`). Fallbacks for WebViews without `DOCUMENT_START_SCRIPT` /
  `WEB_MESSAGE_LISTENER` are described in `android/README.md` (device-checklist items).
- **Hidden settings screen:** hold the top-left corner (72 dp) of the cashier screen for 3 s → printer kind
  (auto / Sunmi / iMin / LAN), LAN printer address, พิมพ์ทดสอบ, เปิดลิ้นชัก, เปลี่ยนที่อยู่เครื่องแม่. Touch only; no key shortcut.

### 2.1 Bridge (`window.electronAPI` on Android)

Same shape as `desktop/preload.js`, plus `platform: 'android'`, `printCapabilities: { labelPages: 0 }` and
`customerDisplay: { available, publish, send, onEvent }`. `isDesktop` is `true`, so `isDesktopApp()` treats the app
like the Windows client (terminal id, silent printing, drawer). `frontend/src/lib/electron-api.ts` adds
`isAndroidApp()` / `getCustomerDisplay()`; `lib/device-settings.ts` decides what the devices settings tab shows: on
Android the Windows printer-name pickers and the kick-technique column are hidden, "เครื่องพิมพ์ในตัว: <name>" and a
real 80 mm "พิมพ์ทดสอบ" plus "ทดสอบเปิดลิ้นชัก" are shown. Label (sticker) printing is not offered (`labelPages: 0`).

## 3. Printing

- 80 mm: the web app sends the slip HTML as on Windows (`printSilent({ html, format: '80mm' })`). Native renders it
  in an off-screen WebView 576 dots wide (layout 288 CSS px at scale 2), converts it with a Kotlin port of
  `desktop/escpos-raster.js` (threshold 160, trailing blank trim, `GS v 0` raster bands, feed 4, partial cut
  `GS V 66 0`) and sends it to the printer. Thai text is a picture, exactly as on screen. A golden test checks the
  Kotlin raster bytes are identical to the desktop JS output.
- **58 mm:** when the built-in printer reports 58 mm paper (Sunmi `getPrinterPaper()` = 1, iMin
  `getPrinterPaperType()` = 58) the slip is laid out at 192 CSS px and rasterised at 384 dots. Slips are designed
  for 288 px, so they wrap narrower; desktop has no 58 mm mode for comparison.
- Printers (`print/PrinterSelector`, per job): `auto` = Sunmi / iMin devices use the built-in printer, anything else
  the saved LAN address; `lan` = raw TCP 9100 ESC/POS (`EscPosLanPrinter`, private LAN / link-local only).
  - **Sunmi:** `com.sunmi:printerlibrary:1.0.24` (Maven Central, Apache-2.0), raw ESC/POS through `sendRAWData`
    (≤ 1000 raster rows per call) so output matches the LAN printer; status maps paper out / cover open / overheated.
  - **iMin:** the SDK is **not bundled** (not on Maven Central, licence not verifiable). `IMinPrinter` calls
    `com.imin.printer.PrinterHelper` by reflection; without that class it reports "ไม่พบเครื่องพิมพ์ในตัว" and `auto`
    falls back to the LAN printer, and the settings screen shows the iMin option disabled "(ต้องติดตั้ง SDK)".
- Drawer: `ESC p` through the same printer. A4 documents: Android print dialog (`PrintManager`). Labels: not offered.
- Failures reach the web app as the existing Thai print-failure toast (no paper, cover open, printer not answering,
  blank capture refused). Jobs run on one worker with queue / run deadlines (45 s) and socket watchdogs.
- Known fidelity gap: the Android capture cannot emulate CSS `@media print` (desktop does), so `print:hidden`
  style rules do not apply to the slip bitmap.

## 4. Customer display protocol

`frontend/src/lib/customer-display/protocol.ts`, version `v: 1`. The cashier publishes a **full snapshot** on every
relevant change, coalesced to at most one per 50 ms, fire-and-forget (never awaited on the scan path):

| Field | Content |
|---|---|
| `mode` | `idle` \| `cart` \| `payment` \| `thanks` |
| `storeName` | shown on the idle screen when there are no ads |
| `lines[]` | `key, name, qty, unitName, unitPrice, lineTotal, discountNote, thumbUrl` (`/api/product-images/:id?size=thumb`) |
| `discount`, `total`, `itemCount` | from the cart store getters (`shared/src/pricing.ts`), never recomputed |
| `member` | `null` \| `{ maskedName, points }` \| `{ pending }` \| `{ notFound }` \| `{ rejected }` |
| `payment` | `null` \| `{ CASH, total, received, change }` \| `{ QR, amount, qrPayload, qrImageUrl, accountName }` \| `{ SPLIT, total, cash, qrAmount, qrPayload, qrImageUrl, accountName }` |
| `ads` | `{ items: [{ id, kind, url, durationSec }], idleSec, duringSale }` |

Customer → cashier events: `{ v: 1, type: 'hello' }` (page (re)loaded → cashier re-sends the snapshot) and
`{ v: 1, type: 'memberRequest', query }` (1–15 digits; anything else is dropped by `parseDisplayEvent`).
Native delivers snapshots to the customer page as `window.postMessage({ type: 'purim-display', snapshot })`;
`display-receiver.ts` ignores anything that is not a valid v1 snapshot. Messages over 512 KB are dropped by native.

- Publisher: `use-customer-display.ts` (`startCustomerDisplay()`), mounted on `/pos`; does nothing without the bridge.
  `thanks` lasts 5 s after a completed sale (aligned with the PaymentModal success screen), `idle` starts after the
  cart has been empty for `idleSec` (default 30 s). Payment state comes from `payment-display-store.ts`, written by
  `PaymentModal` for new sales only; the PromptPay payload comes from `lib/promptpay-qr.ts` (`shared/src/promptpay.ts`).
  `accountName` is shown, never the account number.
- Masking (`mask-name.ts`): first word + first letter of the second word + `***`; company names: first 6 characters +
  `***`; a name without letters (e.g. a phone number) → first 3 digits + `***`. Points are shown after the cashier
  confirms (owner decision).
- `/customer-display` has no login screen and makes **no staff API calls**: it renders snapshots and loads product
  thumbnails and ad files only. It is outside the `(backoffice)` group and is **not** in the tunnel allowlist
  (`shared/src/public-exposure.ts` unchanged; a tunnel-style request gets 404, covered by tests).

### 4.1 Member keypad and cashier confirmation

1. Customer presses "กดเบอร์สะสมแต้ม", types a phone / member code (digits, max 15) → `memberRequest`; the display
   shows "รอพนักงานยืนยัน".
2. The cashier page resolves it with the member picker's own matching (`memberForCode` via `member-request.ts`,
   fresh delta sync of customers, offline cache fallback). 0 or several matches → display "ไม่พบสมาชิก กรุณาแจ้งพนักงาน",
   cashier gets a small toast only.
3. One match → `MemberRequestPanel` (bottom-left, `role="status"`, never a dialog, never takes focus):
   "ลูกค้าขอใช้สมาชิก: <full name> (<level>) · Enter = ยืนยัน · Esc = ไม่ใช้" ("เปลี่ยนจาก X เป็น Y" when a member is on the bill).
4. Enter / Esc act on the panel **only** when the scan box is empty, its dropdown is closed, no POS dialog is open
   and the key did not come right after a fast (scanner) key; otherwise every key keeps its usual meaning. A scan
   while the panel is shown goes to the cart as usual. Buttons ยืนยัน / ไม่ใช้ for touch / mouse.
5. Enter applies the member exactly like the member picker (`setCustomer`: price level, points). Requests are
   ignored during payment; a new request replaces the old one; the panel clears when the bill ends.

## 5. Ads and media

- Back office **ตั้งค่า > จอลูกค้า** (ADMIN / MANAGER): idle delay (5–3600 s), "แสดงโฆษณาระหว่างคิดเงิน" (default on),
  multi-file upload, table with thumbnail, kind, seconds (images, 3–120, default 8), on/off, ↑/↓ row navigation,
  Alt+↑/↓ or buttons to reorder, delete with confirm. Changes save immediately.
- Limits: images JPG / PNG / WebP ≤ 10 MB; video MP4 ≤ 100 MB (major brand allowlist: isom, iso2–iso6, mp41, mp42,
  avc1, dash, `M4V `), always played muted to its end. Type is sniffed from the bytes on the server, not the name.
- API (`backend/src/customer-display/`, never in the tunnel allowlist):

  | Method | Path | Who |
  |---|---|---|
  | GET | `/api/customer-display/media` | any logged-in staff (playlist + version) |
  | POST | `/api/customer-display/media` (multipart `file`) | ADMIN, MANAGER |
  | PATCH | `/api/customer-display/media/:id` (`durationSec`, `isActive`) | ADMIN, MANAGER |
  | PUT | `/api/customer-display/order` (`ids[]`) | ADMIN, MANAGER |
  | DELETE | `/api/customer-display/media/:id` | ADMIN, MANAGER |
  | GET | `/api/customer-display/media/:id/file?h=<sha16>` | no login (LAN only): `Range` 206 / 416, ETag = sha256, 304, `immutable`, `nosniff`, CSP sandbox |

  Settings fields `customerDisplayIdleSec`, `customerDisplayAdsDuringSale` go through `PATCH /api/settings`.
  Changes emit the realtime entity `customerDisplay`; the POS refetches (500 ms debounce) and republishes.
- **Storage:** files on the server disk, `<install dir>/data/customer-display/<sha256>.<ext>`
  (`CUSTOMER_DISPLAY_MEDIA_DIR` overrides; in development the folder is `<repo>/data/`, git-ignored), metadata in
  PostgreSQL. Reason: 100 MB videos would bloat every `pg_dump`. Consequence: **ads are not in the database
  backup**; a lost server disk means re-uploading them.
- Playback (`AdPlayer.tsx`, `playlist.ts`): idle = full screen; cart = side panel when "during sale" is on;
  payment = hidden (QR full screen). A file that fails to load is skipped; no playable item → store name.
- Android `MediaCache`: downloads each ad file once from the server origin into `filesDir/ads/<h>` (`h` = first 16 hex
  of the sha256, verified), cap min(2 GB, 25 % of free space), served to the customer WebView through
  `shouldInterceptRequest` with Chromium-compatible Range answers, so videos play from local storage and survive a
  short LAN outage. Pruned to the current playlist only after it has been stable for 60 s, never on an empty set.

## 6. Updates and release

- Server endpoints (no login, LAN only, like the Windows client download): `GET /api/client-app/android`
  (`{ version, versionCode, sha256, size }`, 404 "ยังไม่มีแอป Android บนเครื่องแม่") and `GET /api/client-app/android/file`.
- The app checks on start; one "ติดตั้งเลย / ภายหลัง" prompt right after start (never mid-sale, default "ภายหลัง" so
  a scanner Enter cannot install). Download → `<cache>/updates/`, size + sha256 checked → system installer via
  FileProvider. Without the "install unknown apps" permission Android's settings page opens with a Thai explanation.
  The web app's version panel (`VersionInfo.tsx`) uses `checkAppUpdate` / `installAppUpdate` on Android.
- Version = release tag (`versionCode = X*10000 + Y*100 + Z`).
- Release: job `android` in `release.yml` runs only when the four secrets `ANDROID_KEYSTORE_B64`,
  `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` exist; it uploads
  `Purim-POS-Android.apk`, `android-version.json`, `SHA256SUMS-android.txt`. It never touches the Windows assets or
  `SHA256SUMS.txt`, and `continue-on-error` keeps a Windows release green. `update-from-github.ps1` copies the
  Android assets to `<install dir>\downloads\` when present and verified; missing / bad Android assets only skip Android.
- Signing key: created once by the owner with `Installer/android/new-signing-key.ps1` (Thai guide
  `Installer/Server/คู่มือ-แอป-Android.txt`), stored as GitHub secrets plus a private offline copy. **A lost key means
  uninstalling and reinstalling the app by hand on every device.** No key or password is in the repository.
- CI (`ci.yml`, job `android`): `./gradlew testDebugUnitTest assembleDebug`.

## 7. Decisions

| Decision | Why |
|---|---|
| Native Kotlin WebView shell + `Presentation` (not Capacitor / PWA) | Owner's choice; only native reaches the built-in printer and the second screen; screens stay in the web app, so one server update reaches every device |
| Same `window.electronAPI` shape, `isDesktop: true`, `platform: 'android'` | Existing frontend code (terminal id, silent print, drawer) works unchanged; Windows paths untouched |
| Local messaging through native, full snapshots (not deltas) | Instant, works offline, a reloaded display recovers from one message |
| Customer confirms nothing alone: cashier Enter required | Anti-goal: a customer must not change prices |
| Panel keys only when the scan box is empty and no dialog is open | Keyboard-first; a scanner Enter or a typed code never accepts a member |
| Ad files on disk, not in PostgreSQL | Keeps `pg_dump` backups small |
| File URLs public on the LAN by id + hash, not in the tunnel allowlist | `<img>` / `<video>` cannot send the bearer token; tunnel isolation unchanged |
| Raw ESC/POS raster for Sunmi / iMin / LAN | Same bytes everywhere, Thai text exact, matches Windows |
| iMin SDK by reflection, not bundled | Not on Maven Central, licence not verifiable from here |
| Android release job optional and isolated | Must never break a Windows release |
| Screenshots of all UI tasks taken in one batched pass at the end | Bringing up the full app per task was too costly |

## 8. Known gaps (deferred minors and limits)

**Not tested on a device (no hardware, no KVM / emulator in the build container):** everything in
`docs/android-pos-device-checklist.md` — WebView viewport width, soft keyboard with a scanner, bridge fallback
injection, slip rendering + cut (Sunmi / iMin / LAN), 58 mm, drawer, corner settings gesture, Presentation on a real
second screen and hot-plug, touch keypad, video autoplay / seek from the cache, offline behaviour, update install.
The PowerShell scripts (`new-signing-key.ps1`, Android parts of `update-from-github.ps1`) were only reviewed by hand;
CI's PowerShell 5.1 parse step checks them on the next release.

**iMin:** SDK not bundled; built-in printing on iMin does not work until the licensed SDK jar/aar is added (plus a
`<queries>` entry for its printer service). Method names / paper-type values follow iMin's demo and are unverified.
The iMin helper is kept after a 3 s `onConnected` timeout (no rebind until the app restarts).

**Android app**
- WebViews without `DOCUMENT_START_SCRIPT`: the shim runs from `onPageStarted` and may run in the old document or
  after the page's first scripts; with the `WEB_MESSAGE_LISTENER` fallback a cross-origin iframe could reach the
  dispatcher (server pages embed none).
- `addJavascriptInterface` is visible to every frame; a cross-origin iframe in a server page could read / set the
  terminal id (none exist).
- `@media print` rules are not applied to the slip bitmap.
- Removing all ads leaves old cache files until another ad set is published (prune never runs on an empty set).
- First play of a not-yet-cached video streams from the server (no prefetch).
- A main-frame load failure (`MainActivity` `onReceivedError`, e.g. the server restarting mid-use) sends the till to
  `SetupActivity`; there is no automatic retry, the cashier re-enters / confirms the address (device checklist 8.4).
- The update prompt can only appear in the first 20 s after start; a scan while it is up is consumed by the dialog.
- Update: "downloading" toast shows before the check; Android status may flash when the server has no APK;
  `startChecked` is process-static.
- The web-config LAN printer address (`printerLanAddress`) is copied once into the native setting and no longer read.

**Web / backend (deferred review minors)**
- Device settings: a success toast can follow a print failure already reported by `printDocumentIframe`; the
  `isAndroid` flag is set after hydration (one frame of the Windows layout on Android).
- Payment display: `markDone()` without a payment can give `thanks` with `payment: null`; `DisplayPaymentInput`
  repeats the method union.
- Publisher: `loadCustomers` / `loadStoreSettings` per publish; `/settings` fully fetched per refetch and `buildAds`
  per publish; the POS page re-renders on display events; no unit test of the idle wake-timer transition.
- `display-receiver.ts` does not check `event.source` of the window message.
- Ad player: a lone image remounts every `durationSec`; the failed-file set is only cleared by a reload; looping of
  a single video is not covered by e2e (no video fixture).
- Member requests: accepting request A silently drops an in-flight lookup of B; `dialogOpen` parameter of
  `panelOwnsKeys` is partly redundant; a doc comment in `use-pos-keyboard.ts` sits away from `KeyContext`.
- Media API: delete vs re-upload of the same bytes race; reorder race can 500; unknown Range units → 416; stale
  `.upload-*.tmp` files are not cleaned at startup; the orphan-file cleanup branch has no test.
- Settings tab: idle / during-sale values are not rolled back on a failed save; a 500 ms intermediate commit can send
  two PATCHes; `?tab=customerDisplay` renders for a CASHIER typing the address (pre-existing pattern; the API still
  refuses writes); `moveId` has no unit test; no boundary tests for idle 5 / 3600.
- Legacy `baht_line` line discounts show no discount note on the display (same as reprints).
- e2e: spec 63 mixes screenshot tooling with assertions; "payment dialog drops pending request" failed once with
  "barcode not found" (passed on rerun).
