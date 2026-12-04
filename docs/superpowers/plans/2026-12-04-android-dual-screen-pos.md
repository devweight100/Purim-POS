# Android Dual-Screen POS Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Android app that runs the shop's `/pos` on the cashier screen, prints 80mm receipts on the built-in printer, and drives a customer display (cart, PromptPay QR, member self-entry with cashier confirm, owner-managed image/video ads).

**Architecture:** A Kotlin WebView shell (`android/`) loads the server's web app and exposes a `window.electronAPI`-compatible bridge (plus `customerDisplay`). The cashier page publishes full display snapshots through the bridge to a second WebView (`/customer-display`) hosted by an Android `Presentation` on the secondary screen. Ad media lives on the server disk (metadata in PostgreSQL) and is cached on the device.

**Tech Stack:** Kotlin + AndroidX WebKit + Gradle (new); Next.js 16 / React 19 / Zustand / Vitest / Playwright; NestJS + Prisma 6.19.3 (pinned) + PostgreSQL 16 + Jest.

**Spec:** `docs/superpowers/specs/2026-12-04-android-dual-screen-pos-design.md` (read it with this plan).

## Global Constraints

- Read `AGENTS.md`, `docs/architecture-map.md` first. Live production system.
- Prisma stays **6.19.3**; no major upgrades of Next.js / NestJS / Electron. Migrations additive only, never edit an applied one.
- `desktop/` is **not modified**. Windows client behaviour must be unchanged (every new frontend path is a no-op without `electronAPI.customerDisplay` / `platform === 'android'`).
- UI text Thai; code, comments, commits, docs English.
- Totals, prices, VAT, points, PromptPay payload are never recomputed in the display or in Kotlin; they come from `cart-store.ts` getters (`shared/src/pricing.ts`) and `lib/promptpay-qr.ts`.
- Scan path stays `lib/pos/scan-burst.ts` + `routeScan` in `use-pos-controller.ts`; display publishing is fire-and-forget, never awaited on the scan path.
- Nothing new in `shared/src/public-exposure.ts` allowlist (tunnel stays closed to `/customer-display` and `/api/customer-display/*`).
- Customer screen never shows a full phone number or full name; points ARE shown after cashier confirmation (owner decision).
- Limits: image JPG/PNG/WebP ≤ 10 MB (default 8 s); video MP4 ≤ 100 MB, muted; idle delay default 30 s; ads during sale default on; thanks screen ≈ 5 s; snapshot coalescing ≤ 1 per 50 ms; keypad digits only, max 15.
- Android job in the release workflow runs only when signing secrets exist; it must never fail a Windows release.
- UI changes: BEFORE/AFTER screenshots at 1366×768, 1920×1080, 1093×614 (deviceScaleFactor 2); customer display also 1280×800 and 1920×1080. Never commit PNGs or build outputs (`android/**/build`, APKs).
- Commit trailer on every commit:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01JivLwQZ6HtsbeB4YjF5UCq`

## Review Focus

1. **Scan while a member request is pending** — the barcode goes to the cart, the panel stays, no key is swallowed (Task 6 test).
2. **Customer display reloads mid-bill** (unplug/replug, page reload, app resume) — it sends `hello` and gets the current snapshot at once, never a blank/stale bill (Task 4 + Task 14 tests).
3. **Payment edge cases** — bank with no PromptPay ID (uploaded QR image), split payment, ฿0 bill, payment cancelled → display returns to cart (Task 3 tests).
4. **Long bills / long names** at 1280×800 — total stays visible, newest line on top, no horizontal overflow (Task 5 test).
5. **Bad ad media** (missing file, unsupported codec, empty playlist) — skip to next item; empty playlist = shop name screen, never black (Task 10 test).

---

## Part A — Web: customer display contract and screens

### Task 1: Display protocol, name masking, snapshot builder

**Files:**
- Create: `frontend/src/lib/customer-display/protocol.ts`, `frontend/src/lib/customer-display/mask-name.ts`, `frontend/src/lib/customer-display/snapshot.ts`
- Test: `frontend/src/lib/customer-display/__tests__/mask-name.test.ts`, `.../snapshot.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const DISPLAY_PROTOCOL_VERSION = 1;
  export type DisplayMode = 'idle' | 'cart' | 'payment' | 'thanks';
  export interface DisplayLine { key: string; name: string; qty: number; unitName: string; unitPrice: number; lineTotal: number; discountNote: string | null; thumbUrl: string | null }
  export type DisplayMember = null | { maskedName: string; points: number } | { pending: true } | { notFound: true } | { rejected: true };
  export type DisplayPayment = null | { method: 'CASH'; total: number; received: number; change: number }
    | { method: 'QR'; amount: number; qrPayload: string | null; qrImageUrl: string | null; accountName: string }
    | { method: 'SPLIT'; total: number; cash: number; qrAmount: number; qrPayload: string | null; qrImageUrl: string | null; accountName: string };
  export interface DisplayAd { id: string; kind: 'IMAGE' | 'VIDEO'; url: string; durationSec: number }
  export interface DisplayAds { items: DisplayAd[]; idleSec: number; duringSale: boolean }
  export interface DisplaySnapshot { v: 1; mode: DisplayMode; storeName: string; lines: DisplayLine[]; discount: number; total: number; itemCount: number; member: DisplayMember; payment: DisplayPayment; ads: DisplayAds }
  export type DisplayEvent = { v: 1; type: 'hello' } | { v: 1; type: 'memberRequest'; query: string };
  export function parseDisplayEvent(raw: unknown): DisplayEvent | null;   // rejects wrong v, non-digit / >15 digit queries
  export function maskMemberName(name: string, isCompany: boolean): string;
  export function buildDisplayLines(items: CartItem[], getLineTotal: (i: CartItem) => number, thumbOf: (productId: string) => string | null): DisplayLine[]; // newest first
  ```

- [ ] **Step 1: Write failing tests**
  - `maskMemberName('สมชาย ใจดี', false) === 'สมชาย ใ***'`; `maskMemberName('สมชาย', false) === 'สมชาย'`; `maskMemberName('  สมชาย   ใจดี มาก ', false) === 'สมชาย ใ***'`; `maskMemberName('บริษัท ปุริมการค้า จำกัด', true) === 'บริษัท***'` (first 6 chars + `***`); `maskMemberName('0812345678', false)` never contains `'0812345678'`.
  - `buildDisplayLines` with 3 cart items returns them newest-first, `lineTotal` equal to the getter's value, `thumbUrl` from `thumbOf`, `discountNote` from `orderLineDiscountNote`-style text (`"฿5.00/หน่วย"`) when a per-unit baht discount is set, else `null`.
  - `parseDisplayEvent({ v: 1, type: 'memberRequest', query: '0812345678' })` ok; `query: '08a'` → null; 16 digits → null; `v: 2` → null.
- [ ] **Step 2:** `cd frontend && npx vitest run src/lib/customer-display` — FAIL (modules missing).
- [ ] **Step 3:** Implement. Reuse the existing per-unit discount text helper from `lib/receipt-mapper.ts` (`orderLineDiscountNote`) or `@shared/pricing` `recordedLineDiscountNote`; do not write a new formula.
- [ ] **Step 4:** Re-run — PASS.
- [ ] **Step 5:** Commit `feat(customer-display): protocol, name masking, snapshot lines`.

### Task 2: Bridge typing and Android awareness in existing code

**Files:**
- Modify: `frontend/src/lib/electron-api.ts`, `frontend/src/app/(backoffice)/(main)/settings/page.tsx` (devices tab, ~lines 1020–1250), `frontend/src/lib/pos-data-policy.ts` (read only; confirm Android counts as desktop)
- Test: `frontend/src/lib/__tests__/electron-api.test.ts`

**Interfaces:**
- Produces (added to `ElectronAPI`):
  ```ts
  platform?: 'windows' | 'android';
  customerDisplay?: {
    available: () => boolean;                       // a secondary display is attached
    publish: (snapshot: DisplaySnapshot) => void;   // fire-and-forget
    onEvent: (cb: (e: unknown) => void) => () => void; // returns unsubscribe
  };
  export function isAndroidApp(): boolean;          // getElectronAPI()?.platform === 'android'
  export function getCustomerDisplay(): ElectronAPI['customerDisplay'] | undefined;
  ```
- Decision: the Android bridge sets `isDesktop: true` (offline catalogue + outbox policy same as desktop) and `platform: 'android'`; `printCapabilities: { labelPages: 0 }`.

- [ ] **Step 1:** Failing tests: `isAndroidApp()` false with no bridge, false with `{ isDesktop: true }`, true with `{ platform: 'android' }`; `getCustomerDisplay()` undefined without bridge.
- [ ] **Step 2:** Run vitest — FAIL. **Step 3:** Implement.
- [ ] **Step 4:** Settings › devices tab: when `isAndroidApp()`, hide the Windows printer dropdowns / kick method / GPU items and show a read-only line "เครื่องพิมพ์ในตัว: <name from getPrinters()[0]>" plus a "พิมพ์ทดสอบ" button using the existing test-print path. Windows rendering unchanged (BEFORE/AFTER screenshots of the devices tab on Windows-like and Android-faked bridges).
- [ ] **Step 5:** `npx tsc --noEmit && npm run lint && npx vitest run` — all pass. Commit `feat(android): bridge typing, Android-aware device settings`.

### Task 3: Payment state for the display

**Files:**
- Create: `frontend/src/lib/customer-display/payment-display-store.ts`
- Modify: `frontend/src/components/pos/PaymentModal.tsx` (write into the store from existing state: `step`, `method`, `cashReceived`, `qrReceived`, `selectedBank`, `selectedPromptPay`, `total`)
- Test: `frontend/src/lib/customer-display/__tests__/payment-display-store.test.ts`

**Interfaces:**
- Produces: `usePaymentDisplay` (zustand) with `{ phase: 'none' | 'paying' | 'done'; payment: DisplayPayment; set(p): void; clear(): void }` and pure `toDisplayPayment(input: { method: 'CASH'|'QR'|'SPLIT'|'CARD'|'CREDIT'; total: number; cashReceived: number; qrReceived: number; bank: { accountName?: string; promptpayType?: string|null; promptpayId?: string|null; qrImageUrl?: string|null } | null }): DisplayPayment`.
- QR payload uses `promptPayQr(type, id, amount)?.payload` from `lib/promptpay-qr.ts`; no PromptPay ID → `qrPayload: null, qrImageUrl: bank.qrImageUrl`.

- [ ] **Step 1:** Failing tests: CASH total 320 received 500 → change 180; QR with PromptPay → payload equals `promptPayQr(...)!.payload`; QR bank without PromptPay → `qrPayload null`, `qrImageUrl` set; SPLIT cash 100 + QR 220 → QR payload for 220; total 0 → `null`; CARD / CREDIT → `null` (display stays on cart).
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement store + `toDisplayPayment`; in `PaymentModal`, `step === 'PROCESS'` → `phase 'paying'`, `'SUCCESS'` (not a payment edit) → `phase 'done'`, close/cancel → `clear()`. Payment edits from history (`orderToEditPayment`) never write.
- [ ] **Step 4:** Run vitest + existing PaymentModal tests — PASS.
- [ ] **Step 5:** Commit `feat(customer-display): payment state from PaymentModal`.

### Task 4: Cashier publishing hook

**Files:**
- Create: `frontend/src/lib/customer-display/use-customer-display.ts`, `frontend/src/lib/customer-display/build-snapshot.ts`
- Modify: `frontend/src/app/(backoffice)/pos/page.tsx` (mount the hook once)
- Test: `frontend/src/lib/customer-display/__tests__/build-snapshot.test.ts`, `.../use-customer-display.test.ts`

**Interfaces:**
- Consumes: Task 1 types, Task 2 `getCustomerDisplay()`, Task 3 `usePaymentDisplay`, `useCartStore` getters (`getTotal`, `getItemLineTotal`, `getBillDiscountAmount`, `getPointsDiscountAmount`, `getClaimDiscountAmount`, `getItemCount`), `useProductStore` (cover `thumbUrl`), store settings `storeName`.
- Produces: `buildSnapshot(input: { items; totals: { total; discount; itemCount }; member: DisplayMember; paymentPhase; payment; ads: DisplayAds; storeName; emptySinceMs: number | null; nowMs: number }): DisplaySnapshot` and `useCustomerDisplay(): { member: DisplayMember; setMember(m: DisplayMember): void; lastEvent: DisplayEvent | null }` (state shared with Task 6 via a small zustand store `useDisplayMemberStore`).
- Mode rule: `paymentPhase 'paying'` → `payment`; `'done'` → `thanks` for 5 s; items > 0 → `cart`; empty → `cart` until `idleSec` elapsed, then `idle`. `discount` = bill + points + claim discounts.

- [ ] **Step 1:** Failing tests for `buildSnapshot` mode rules (empty 29 s → cart, 30 s → idle with `idleSec 30`; done → thanks; paying → payment) and that totals equal the getters' values. Hook test (fake bridge with `publish` spy, fake timers): 10 cart changes within 50 ms → 1 publish; `hello` event → immediate publish of the current snapshot; no bridge → no throw, no publish.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement (subscribe to stores, coalesce with a 50 ms timer, `publish` in a try/catch).
- [ ] **Step 4:** Run vitest — PASS; `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `feat(customer-display): cashier publishes display snapshots`.

### Task 5: `/customer-display` page

**Files:**
- Create: `frontend/src/app/customer-display/page.tsx`, `frontend/src/app/customer-display/layout.tsx`, `frontend/src/components/customer-display/{CartView,PaymentView,ThanksView,IdleView,MemberKeypad,AdPlayer}.tsx`, `frontend/src/lib/customer-display/display-receiver.ts`
- Modify: `frontend/src/proxy.ts` only if needed so the route is treated like other LAN staff pages (not public)
- Test: `frontend/e2e/62-customer-display.spec.ts`

**Interfaces:**
- Consumes: Task 1 types. Receiver: `subscribeSnapshots(cb: (s: DisplaySnapshot) => void): () => void` — listens to `window` `message` events posted by the native side (`{ type: 'purim-display', snapshot }`), sends `{ v:1, type:'hello' }` via `getCustomerDisplay()` on mount.
- No API calls with staff credentials; images via `thumbUrl`; QR rendered with `lib/promptpay-qr.ts` from `qrPayload` (or `<img qrImageUrl>`).
- Layout per spec §6.3 sketch: cart list (≈62% width) + ads panel when `ads.duringSale && ads.items.length`, else list full width; payment = QR large centred + amount; cash = ยอด / รับเงิน / เงินทอน; thanks = "ขอบคุณครับ"; idle = `AdPlayer` full screen.
- `MemberKeypad`: button "กดเบอร์สะสมแต้ม" (cart mode only) → digit pad (0–9, ลบ, ยกเลิก, ตกลง), sends `memberRequest`; shows "รอพนักงานยืนยัน" / "ใช้สมาชิกแล้ว: <maskedName> · แต้มสะสม <points, th-TH grouping> แต้ม" / "ไม่พบสมาชิก กรุณาแจ้งพนักงาน" / "พนักงานไม่ได้ยืนยัน" from `snapshot.member`. Hidden in payment mode.

- [ ] **Step 1:** Write Playwright spec (fake bridge injected with `addInitScript`; snapshots pushed with `window.postMessage`): renders each mode at 1280×800 and 1920×1080; 120 lines with 80-char names → total visible in viewport, first rendered row is the newest, `scrollWidth <= clientWidth`; QR with payload → `<canvas>`/`<svg>` QR present; QR with only image URL → `<img>` present; keypad sends exactly `{v:1,type:'memberRequest',query:'0812345678'}`; 16th digit ignored; `hello` sent once on load.
- [ ] **Step 2:** Run `npx playwright test e2e/62-customer-display.spec.ts --trace off` — FAIL.
- [ ] **Step 3:** Implement page + components (Tailwind, `docs/ui-style.md` colours, large type; touch targets ≥ 56 px).
- [ ] **Step 4:** Re-run — PASS. Take screenshots of every mode at 1280×800 and 1920×1080 (not committed).
- [ ] **Step 5:** Commit `feat(customer-display): customer screen page`.

### Task 6: Cashier member confirm panel

**Files:**
- Create: `frontend/src/components/pos/MemberRequestPanel.tsx`, `frontend/src/lib/customer-display/member-request.ts`
- Modify: `frontend/src/lib/pos/use-pos-keyboard.ts` (Enter/Esc gate), `frontend/src/app/(backoffice)/pos/page.tsx` (render panel)
- Test: `frontend/src/lib/customer-display/__tests__/member-request.test.ts`, `frontend/e2e/63-pos-member-request.spec.ts`

**Interfaces:**
- Consumes: `memberForCode(customers, raw)` (`lib/pos/member-scan.ts`), `loadCustomers()` (`lib/customer-service.ts`), `useCartStore.getState().setCustomer(id, name, priceLevel)`, Task 4 `useDisplayMemberStore`, Task 1 `maskMemberName`.
- Produces: `resolveMemberRequest(customers, query): { kind: 'match'; customer } | { kind: 'notFound' }`; `panelOwnsKeys(state: { scanBoxValue: string; dropdownOpen: boolean; dialogOpen: boolean; pending: boolean }): boolean` (true only when pending and scan box empty and no dropdown and no dialog).
- Behaviour per spec §6.3: one pending request (new replaces old), ignored in payment mode; panel text "ลูกค้าขอใช้สมาชิก: <full name> (<price level name>) · Enter = ยืนยัน · Esc = ไม่ใช้" or "เปลี่ยนจาก X เป็น Y"; buttons ยืนยัน / ไม่ใช้; `role="status"` (never `role="dialog"`), never takes focus. Accept → `setCustomer` (same path as member picker) + display `{ maskedName, points }`; reject → `{ rejected: true }`; not found → `{ notFound: true }` + small toast only. Bill finished clears it.

- [ ] **Step 1:** Unit tests for `resolveMemberRequest` (phone match, code match, duplicate phone → notFound) and `panelOwnsKeys` truth table.
- [ ] **Step 2:** Playwright (fake bridge emits `memberRequest`): panel shows; Enter with empty scan box applies member and price level (cart line price changes to the member level); Esc rejects (bridge publish shows `rejected`); **scanner burst while panel shown adds the product and panel stays**; text in scan box + Enter does the normal scan-box action, member NOT applied; Enter while F2 quantity dialog open goes to the dialog; request during payment ignored. Type human input at ≥ 90 ms/key.
- [ ] **Step 3:** Run — FAIL. **Step 4:** Implement. **Step 5:** Run unit + e2e 63 + existing POS keyboard suites (`13-keyboard-layout`, `44`, `45`, `60-pos-scan-focus`, `61-pos-start-member`) — PASS. BEFORE/AFTER POS screenshots at the 3 sizes with panel shown.
- [ ] **Step 6:** Commit `feat(pos): cashier confirms member requested on customer display`.

---

## Part B — Ads (backend + back office + playback)

### Task 7: Schema and settings

**Files:**
- Modify: `backend/prisma/schema.prisma` (new model + 2 `StoreSettings` fields), `backend/src/settings/update-settings.dto.ts` (+ allowed keys list ~line 139), `frontend/src/lib/types.ts` (settings type)
- Create: `backend/prisma/migrations/20261222000000_customer_display_media/migration.sql`
- Test: backend e2e in `backend/test/store-flow.e2e-spec.ts` (settings round-trip)

**Interfaces:**
- Produces: model `CustomerDisplayMedia` (`customer_display_media`): `id uuid`, `kind` enum `CustomerDisplayMediaKind { IMAGE VIDEO }`, `originalName`, `mimeType`, `sizeBytes Int`, `sha256 String`, `fileExt String`, `durationSec Int @default(8)`, `sortOrder Int @default(0)`, `isActive Boolean @default(true)`, timestamps; index `(isActive, sortOrder)`. `StoreSettings.customerDisplayIdleSec Int @default(30) @map("customer_display_idle_sec")`, `customerDisplayAdsDuringSale Boolean @default(true) @map("customer_display_ads_during_sale")`.

- [ ] **Step 1:** Failing e2e: PATCH settings `{ customerDisplayIdleSec: 45, customerDisplayAdsDuringSale: false }` → GET returns them; idle < 5 or > 3600 → 400.
- [ ] **Step 2:** Write migration (additive), `npx prisma generate`, DTO fields with `@IsInt @Min(5) @Max(3600)` / `@IsBoolean`.
- [ ] **Step 3:** Run e2e on a fresh `pos_e2e_test` DB — PASS; `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url ...` empty.
- [ ] **Step 4:** Commit `feat(customer-display): media model and display settings (additive migration)`.

### Task 8: Media API

**Files:**
- Create: `backend/src/customer-display/{customer-display.module.ts,customer-display.controller.ts,customer-display-files.controller.ts,customer-display.service.ts,media-sniff.ts,media-sniff.spec.ts}`
- Modify: `backend/src/app.module.ts`, `backend/src/events/events.service.ts` (`RealtimeEntity` + `'customerDisplay'`)
- Test: `backend/src/customer-display/media-sniff.spec.ts`, e2e block in `backend/test/store-flow.e2e-spec.ts`, `shared/test/public-exposure.spec.ts` (assert `/customer-display` and `/api/customer-display/media/x/file` are NOT allowed on the shop host)

**Interfaces:**
- Routes: `GET /api/customer-display/media` (any logged-in staff) → `{ items: Array<{ id; kind; url; durationSec; isActive; sortOrder; originalName; sizeBytes }> , version: string }` where `url = /api/customer-display/media/<id>/file?h=<sha256 first 16>`; `POST /api/customer-display/media` (ADMIN/MANAGER, multipart `file`), `PATCH /api/customer-display/media/:id` `{ durationSec?: 3–120; isActive?; }`, `PUT /api/customer-display/order` `{ ids: string[] }`, `DELETE /api/customer-display/media/:id`; `GET /api/customer-display/media/:id/file` public (like `product-images`), `Range` support, `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`.
- `media-sniff.ts`: `sniffMedia(buf: Buffer): { kind: 'IMAGE'|'VIDEO'; mime: string; ext: string } | null` by magic bytes (JPEG `FF D8 FF`, PNG `89 50 4E 47`, WebP `RIFF....WEBP`, MP4 `....ftyp`).
- Storage: `<PURIM_INSTALL_DIR or ..>/data/customer-display/<sha256>.<ext>`; write to temp then rename; same sha reused; delete removes the file when no other row uses the hash. Multer limit 100 MB; images > 10 MB rejected after sniff ("รูปต้องไม่เกิน 10MB"). Emits `customerDisplay` realtime event on every change.

- [ ] **Step 1:** Failing unit tests for `sniffMedia` (each format, a `.mp4`-named PNG sniffs as PNG, random bytes → null).
- [ ] **Step 2:** Failing e2e: upload PNG ok; text file → 400; 11 MB JPEG → 400; CASHIER upload → 403; list order follows `PUT order`; `GET file` with `Range: bytes=0-9` → 206 and 10 bytes; delete → file gone from disk; request with tunnel headers on the shop host → 403/404.
- [ ] **Step 3:** Implement. **Step 4:** `npx tsc --noEmit -p tsconfig.json && npx jest && npm run test:e2e` — PASS; frontend `npx vitest run` (shared tests) — PASS.
- [ ] **Step 5:** Commit `feat(customer-display): ad media API with disk storage`.

### Task 9: Back-office "จอลูกค้า" settings tab

**Files:**
- Create: `frontend/src/components/settings/CustomerDisplaySettings.tsx`, `frontend/src/lib/customer-display/media-service.ts`
- Modify: `frontend/src/app/(backoffice)/(main)/settings/page.tsx` (new tab id `customerDisplay`, label "จอลูกค้า", after `devices`)
- Test: `frontend/e2e/64-customer-display-settings.spec.ts`

**Interfaces:**
- Consumes: Task 8 routes, Task 7 settings fields.
- UI: idle delay field (`DraftNumberInput`), "แสดงโฆษณาระหว่างคิดเงิน" toggle, upload button (accept `image/jpeg,image/png,image/webp,video/mp4`), table `.tbl` with thumbnail / ชนิด / เวลาแสดง (images) / เปิดใช้ / ลำดับ; ↑/↓ row nav (`use-row-nav.ts`), Alt+↑/Alt+↓ move row, buttons เลื่อนขึ้น/ลง, delete with confirm dialog (Enter = confirm only on the dialog button).

- [ ] **Step 1:** Playwright: upload an image fixture → row appears; Alt+↓ reorders and persists after reload; toggle off persists; delete confirm removes; layout check (`e2e/layout.ts`) at 1366×768, 1920×1080, 1093×614; CASHIER does not see the tab.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run spec + `28-style-pass` + `13-keyboard-layout` — PASS. BEFORE/AFTER settings screenshots.
- [ ] **Step 5:** Commit `feat(settings): customer display ads management`.

### Task 10: Ad playback

**Files:**
- Modify: `frontend/src/components/customer-display/AdPlayer.tsx`, `frontend/src/lib/customer-display/use-customer-display.ts` (fetch playlist from `GET /api/customer-display/media` + settings; refetch on `customerDisplay` / `settings` realtime events; put in `snapshot.ads` with only `isActive` items)
- Create: `frontend/src/lib/customer-display/playlist.ts`
- Test: `frontend/src/lib/customer-display/__tests__/playlist.test.ts`, extend `frontend/e2e/62-customer-display.spec.ts`

**Interfaces:**
- Produces: `nextAdIndex(items: DisplayAd[], current: number, failedIds: ReadonlySet<string>): number | null` (skips failed; null when none playable).
- Player: image shown `durationSec`; video `muted playsInline autoplay`, advances on `ended`; `error` → mark failed, advance; empty / all failed → `IdleView` fallback showing `storeName`. Playlist change keeps playing the current item if still present.

- [ ] **Step 1:** Unit tests for `nextAdIndex` (wrap, skip failed, all failed → null). Playwright: playlist with a missing file URL then a valid image → valid image shown; empty playlist → store name visible; `duringSale false` → no side panel in cart mode.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run — PASS.
- [ ] **Step 5:** Commit `feat(customer-display): ad playback with failure skip`.

---

## Part C — Android app

### Task 11: Android shell, server setup, bridge injection

**Files:**
- Create: `android/` Gradle project (`settings.gradle.kts`, `build.gradle.kts`, `gradle/libs.versions.toml`, wrapper), `android/app/src/main/java/com/purim/pos/{MainActivity.kt,ServerConfig.kt,SetupActivity.kt,bridge/PosBridge.kt,bridge/BridgeScript.kt,bridge/OriginRule.kt}`, `android/app/src/main/assets/bridge-shim.js`, `android/README.md` (build steps, SDK setup)
- Modify: `.gitignore` (`android/**/build`, `android/.gradle`, `*.apk`, `local.properties`, `*.jks`), `.github/workflows/ci.yml` (job: `./gradlew testDebugUnitTest assembleDebug`)
- Test: `android/app/src/test/java/com/purim/pos/{OriginRuleTest.kt,ServerConfigTest.kt}`

**Interfaces:**
- Produces: `PosBridge` (`@JavascriptInterface`, name `PurimNative`): `getTerminalId(): String?`, `setTerminalId(id: String): Boolean`, `getAppVersion(): String`, `call(method: String, argsJson: String, callbackId: String)` (async → result via `window.__purimNativeResolve(callbackId, json)`), `displayAvailable(): Boolean`, `displayPublish(json: String)`, `displaySend(json: String)` (customer page → cashier). `bridge-shim.js` builds `window.electronAPI = { isDesktop: true, platform: 'android', printCapabilities: { labelPages: 0 }, getTerminalId, setTerminalId, getAppVersion, getPrinters, printSilent, kickDrawer, getConfig, saveConfig, reloadApp, checkAppUpdate, installAppUpdate, customerDisplay: { available, publish, onEvent } }` (Promises where `desktop/preload.js` returns Promises).
- `OriginRule.forServer(url: String): Set<String>` → exact `scheme://host:port` only. Injection with `WebViewCompat.addDocumentStartJavaScript(webView, shim, rules)`; `addJavascriptInterface` object refuses calls when `webView.url` origin ∉ rules.
- minSdk 28, targetSdk current stable, landscape, immersive, `FLAG_KEEP_SCREEN_ON`; network security config allows cleartext only for private LAN ranges (server is `http://<lan-ip>:3000`).
- Viewport (spec §6.7): `ViewportPolicy.initialScale(widthPx: Int, density: Float): Int` picks the WebView scale so the cashier CSS viewport is 1366 wide when the panel is < 1920 px, else 1920 (tested). Soft keyboard: `WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN` on the activity; the device checklist verifies it with a USB scanner attached.
- Start: stored URL → `<server>/start`; load failure / none → `SetupActivity` (Thai: "ที่อยู่เครื่องแม่", "ทดสอบการเชื่อมต่อ", "บันทึก") testing `GET <url>/api/version`.

- [ ] **Step 1:** Install Android SDK command-line tools (platform + build-tools) into `$HOME/android-sdk` per `android/README.md`; `./gradlew --version` works.
- [ ] **Step 2:** Failing tests: `OriginRule.forServer("http://192.168.1.10:3000/pos")` == `{"http://192.168.1.10:3000"}`; `ServerConfig.normalize("192.168.1.10")` → `"http://192.168.1.10:3000"`; `ViewportPolicy.initialScale(1920, 1.0f) == 100`, `initialScale(1280, 1.0f)` gives a 1366-wide CSS viewport; public host `"http://example.com"` allowed but flagged `isPrivateLan=false`.
- [ ] **Step 3:** Run `./gradlew testDebugUnitTest` — FAIL. **Step 4:** Implement. **Step 5:** `./gradlew testDebugUnitTest assembleDebug` — PASS.
- [ ] **Step 6:** Emulator smoke (if KVM available; else note as skipped in the report): app loads a local dev server's `/start`; `window.electronAPI.platform === 'android'` on that origin and `undefined` on `https://example.com`.
- [ ] **Step 7:** Commit `feat(android): WebView shell, server setup, origin-locked bridge`.

### Task 12: Receipt rasterising and LAN ESC/POS printer

**Files:**
- Create: `android/app/src/main/java/com/purim/pos/print/{SlipRenderer.kt,Raster.kt,PrinterAdapter.kt,EscPosLanPrinter.kt,PrintService.kt}`
- Test: `android/app/src/test/java/com/purim/pos/print/{RasterTest.kt,EscPosLanPrinterTest.kt}`

**Interfaces:**
- Produces:
  ```kotlin
  interface PrinterAdapter { val name: String; fun printBitmap(bmp: Bitmap1Bit); fun cut(); fun openDrawer(); fun status(): PrinterStatus }
  class Bitmap1Bit(val width: Int, val height: Int, val rows: ByteArray) // MSB-first, width padded to 8
  object Raster { fun toMono(argb: IntArray, width: Int, height: Int): Bitmap1Bit; fun gsV0(b: Bitmap1Bit): ByteArray }
  sealed class PrinterStatus { object Ok; object NoPaper; object CoverOpen; data class Error(val msg: String) }
  ```
- `Raster.toMono` must use the same luminance + threshold as `desktop/escpos-raster.js` (read it; port the constants verbatim, cite the line). `SlipRenderer` renders `printSilent` HTML in an off-screen WebView 576 px wide (layout at width 576, measure content height, draw to `Bitmap`). `PrintService.printSilent(optsJson)` resolves `{ success, printer, mode: 'raster' | 'a4-dialog', failureReason? }` — `format 'a4'` → `PrintManager` dialog; `'label'` → `{ success:false, failureReason:'ไม่รองรับบนเครื่อง Android' }`. Thai failure texts: "กระดาษหมด", "ฝาเครื่องพิมพ์เปิดอยู่".

- [ ] **Step 1:** Failing tests: a 16×2 image half black/half white → expected bytes; `gsV0` header `1D 76 30 00 xL xH yL yH`; golden: `desktop/test-fixtures` slip PNG (decode in test) → same mono bytes as the desktop algorithm's output (generate the expected file once with a Node script using `desktop/escpos-raster.js` functions; commit the small `.bin` fixture, not a PNG). `EscPosLanPrinter` against a local `ServerSocket` receives `ESC @`, raster, feed, `GS V 66 0` cut, drawer `ESC p 0 25 250`.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run — PASS.
- [ ] **Step 5:** Commit `feat(android): slip rasterising and LAN ESC/POS printer`.

### Task 13: Built-in printers (Sunmi, iMin) and selection

**Files:**
- Create: `android/app/src/main/java/com/purim/pos/print/{SunmiPrinter.kt,IMinPrinter.kt,PrinterSelector.kt}`, `android/app/src/main/java/com/purim/pos/SettingsActivity.kt`
- Modify: `android/app/build.gradle.kts` (vendor SDK deps — check licences first; record in `android/README.md`)
- Test: `android/app/src/test/java/com/purim/pos/print/PrinterSelectorTest.kt`

**Interfaces:**
- Consumes: Task 12 `PrinterAdapter`, `Bitmap1Bit`.
- Produces: `PrinterSelector.choose(manufacturer: String, override: String?, lanAddress: String?): PrinterKind` where `PrinterKind = SUNMI | IMIN | LAN | NONE`; override values `"auto" | "sunmi" | "imin" | "lan"`. Settings screen (long-press top-left corner 3 s or menu from `SetupActivity`): printer kind, LAN address `ip:9100`, test print, server URL.
- Vendor adapters print the mono bitmap as an image via the vendor SDK, cut, open drawer through the vendor API; when the vendor service is absent at runtime → `PrinterStatus.Error("ไม่พบเครื่องพิมพ์ในตัว")`.

- [ ] **Step 1:** Failing tests: `choose("SUNMI", null, null) == SUNMI`; `("iMin", null, null) == IMIN`; `("Samsung", null, "10.0.0.5:9100") == LAN`; `("Samsung", null, null) == NONE`; override wins.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** `./gradlew testDebugUnitTest assembleDebug` — PASS.
- [ ] **Step 5:** Commit `feat(android): Sunmi / iMin built-in printer adapters`.

### Task 14: Customer display host and media cache

**Files:**
- Create: `android/app/src/main/java/com/purim/pos/display/{CustomerPresentation.kt,DisplayRelay.kt,MediaCache.kt}`
- Test: `android/app/src/test/java/com/purim/pos/display/{DisplayRelayTest.kt,MediaCacheTest.kt}`

**Interfaces:**
- Consumes: Task 11 `PosBridge.displayPublish/displaySend`, Task 1 protocol (JSON).
- Produces: `DisplayRelay` keeps `lastSnapshotJson`; `publish(json)` stores + forwards to the customer WebView (`postWebMessage` / `window.postMessage({type:'purim-display', snapshot})`); customer `hello` → re-forward `lastSnapshotJson` immediately and forward the event to the cashier (`electronAPI.customerDisplay.onEvent` listeners). Messages > 512 KB dropped with a log line. `CustomerPresentation` on `DisplayManager.DISPLAY_CATEGORY_PRESENTATION`, recreated on `onDisplayAdded/Removed` and `onResume`; loads `<server>/customer-display`. `MediaCache`: `shouldInterceptRequest` for `/api/customer-display/media/<id>/file?h=<hash>` → local file `<filesDir>/ads/<hash>` if present, else download in background and pass through; `prune(keepHashes)` from each snapshot's `ads.items`.

- [ ] **Step 1:** Failing tests: relay replays last snapshot on `hello`; event from customer reaches cashier listener; oversize dropped; `MediaCache.hashFromUrl` parses `h`; `prune` deletes others only.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run tests + `assembleDebug` — PASS. Emulator smoke with a simulated secondary display (Developer options › Simulate secondary displays 1280×800) if available; else record as not run.
- [ ] **Step 5:** Commit `feat(android): customer display presentation, relay, media cache`.

### Task 15: Updates and release packaging

**Files:**
- Create: `android/app/src/main/java/com/purim/pos/update/{UpdateChecker.kt,VersionCompare.kt}`, `Installer/android/new-signing-key.ps1`, `Installer/Server/คู่มือ-แอป-Android.txt`
- Modify: `.github/workflows/release.yml` (new job `android`, `if: secrets present` via an env check step; outputs `Purim-POS-Android.apk`, `android-version.json`, appended to `SHA256SUMS.txt` only when built), `Installer/Server/setup/update-from-github.ps1` (download Android assets when present, tolerate absence), `backend/src/version/client-app.controller.ts` (+ `GET /api/client-app/android` info + file; same dirs; missing → 404 with Thai message "ยังไม่มีแอป Android บนเครื่องแม่")
- Test: `android/.../VersionCompareTest.kt`, `backend/src/version/client-app.spec.ts`

**Interfaces:**
- `android-version.json`: `{ "version": "1.5.20", "versionCode": 10520, "sha256": "...", "size": 123, "file": "Purim-POS-Android.apk" }`; `versionCode = X*10000 + Y*100 + Z`.
- `VersionCompare.isNewer(remote: String, local: String): Boolean`. App checks on start; prompt "มีแอปเวอร์ชันใหม่ <v> · ติดตั้งเลย / ภายหลัง"; downloads, verifies sha256, launches installer (`REQUEST_INSTALL_PACKAGES`, `FileProvider`).
- Secrets: `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Key script creates the keystore on the owner's PC and prints the exact secret values to paste; guide says to keep an offline copy.

- [ ] **Step 1:** Failing tests: `isNewer("1.5.20","1.5.19")`, not `("1.5.19","1.5.19")`, `("1.10.0","1.9.9")`; backend spec: android info found when `android-version.json` + APK exist, null when missing, sha mismatch ignored like the Windows client.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Implement. **Step 4:** Run Android tests, backend `npx jest`; validate workflow YAML (`actionlint` if available, else `python -c "import yaml"` parse) and that the Windows job is untouched (diff review).
- [ ] **Step 5:** Commit `feat(android): in-app updates and signed APK release job`.

### Task 16: Docs and full verification

**Files:**
- Create: `docs/android-pos.md` (architecture, decisions, what was not done), `docs/android-pos-device-checklist.md` (Thai steps: Thai slip print + cut, drawer, scanner adds items + soft keyboard stays hidden, customer touch keypad, QR scan by phone, unplug LAN mid-sale, display unplug/replug, update install, ads play)
- Modify: `PROJECT_STATUS.md` (dated entry), `docs/architecture-map.md` (new `android/` row, `/customer-display` route, `customer-display` module, model, migration count), `AGENTS.md` table (Android row)

- [ ] **Step 1:** Write docs.
- [ ] **Step 2:** Full verification (AGENTS.md §5): backend tsc / jest / e2e on fresh DB; `prisma migrate diff` empty; frontend tsc / lint 0 errors / vitest / `next build` / full Playwright; `desktop npm test`; `android ./gradlew testDebugUnitTest assembleDebug`. All pass; record results in `PROJECT_STATUS.md`.
- [ ] **Step 3:** AFTER screenshots (POS with panel, settings devices + จอลูกค้า at 3 sizes; customer display modes at 1280×800 / 1920×1080).
- [ ] **Step 4:** Commit `docs: Android dual-screen POS` and push.
