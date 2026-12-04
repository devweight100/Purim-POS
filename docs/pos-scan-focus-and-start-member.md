# POS: scans lost without a word + member choice at the start of every bill (owner, 2026-12-04)

Branch `ccr-8f8b0741-si1a0o`. Web only (frontend); no backend change, no migration, no `desktop/` change.

## Owner reports
1. "สแกนบาร์โค้ดแล้วหน้าขายไม่มีสินค้าขึ้นมา ไม่มีแจ้งเตือนอะไร แค่สินค้าไม่ขึ้นเฉยๆไปเลย แล้วพอคลิกหน้าจอไปทีนึงก็สแกนขึ้นได้ปกติ
   แต่บางครั้งกดเลือกลูกค้ามาก็สแกนได้ปกติ เหมือนมันหลุดโฟกัส" - sometimes a scan does nothing; one click fixes it.
2. "การบังคับเลือกสมาชิกในทุกครั้งที่จะขาย ให้แสดงหน้าเลือกสมาชิกขึ้นมาเลย ไม่ใช่สแกนไปแล้วตัวนึงค่อยขึ้นมาให้เลือก" - with the
   setting "เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง" the member choice must be on screen when a bill begins, not after the first scan.

## 1. Lost scans: how the POS reads a scanner
A USB scanner is a keyboard. Two paths read it (docs/pos-keyboard-scan.md):
- the hidden **scan box** (`input[data-barcode-input]`, standby focus) collects the keys and handles its own Enter;
- the **global detector** (`use-pos-scan-burst.ts`, window keydown capture) sees every key of the page; >= 4 keys
  <= 35 ms apart + Enter/Tab = a scan, wherever the focus is.

So within the POS document a scan is caught everywhere - except where keys never reach the document or where one of
the two paths drops it. Every state was reproduced in Playwright with scanner timing (8 ms per key + Enter) on the old
code (d92369c). Results (`e2e/60-pos-scan-focus.spec.ts`, log of the run on the old build in the session scratchpad
`pos-scan-focus/before-spec60.log`):

| State | Old code | Cause |
| --- | --- | --- |
| Focus inside an `<iframe>` (receipt / document print frame) | **nothing at all**, no alert; one click fixes it | keys go to the frame's own document; the page's listeners never see them. Nothing put the focus back. |
| Focus on the page itself (body) after a dialog / element went away | scan works (detector), but the focus stayed lost | no safety net; the old code only refocused after payment / on a click |
| Focus moves onto the scan box in the middle of a scan (late refocus `setTimeout(focus, 10..400)` after a previous scan / dialog) | **wrong code**: the scan box held only the END of the code, its Enter ran with it -> "ไม่พบบาร์โค้ด 20783006" | the detector left every Enter in the scan box to the scan box, even when the burst started elsewhere |
| Focus leaves the scan box for a field / dialog mid-scan (a dialog opening: the open-shift prompt, the member window) | **wrong code** (the end only) and the field kept the digits | moving the focus re-renders the page; the next key arrives > 35 ms later and the burst was cut in two; only the first field was restored |
| Scan box focused while a blocking dialog is open (held bills, member window, item edit ...) | **dropped silently** | `processBarcodeScan`: `if (blocked) return;` |
| Scan while the **success screen** of a sale is still up (auto-close 5 s; the cashier starts the next customer) | not added, only a small toast | the detector refused every scan while the payment dialog was open |
| Unknown code, then the next scan at once (spec 52 test 1) | ok with scanner timing | see 52 below |
| After Esc of Ctrl+M / F10 / F2 / F9 / Ctrl+H / F3, payment cancel, clear button, F5, hold | ok (focus back on the scan box or on body, detector works) | - |
| Typing at 90 ms per key | not a scan (unchanged) | - |

The owner's symptom ("nothing at all, one click fixes it, sometimes picking a customer fixes it": both are clicks) is the
frame / lost-focus family: the keys never reach the page, or reach a path that drops them. In the browser the hidden
print frame is the documented source (docs/pos-keyboard-scan.md fixed the main path in 2026-11; other prints and a frame
focused by anything else were not covered). In the desktop app the page prints in a separate hidden window; if a print
job (or a Windows dialog) leaves the POS window without the keyboard, the page cannot see any key until a click - the
web part can only ask for the focus back (see "Desktop" below).

### Spec 52 test 1 flake ("the first two keys of the next scan are lost")
Instrumented on the old code (focus / key log): the test scanned as soon as the scan box existed, before the shift check
answered. The **open-shift dialog opened in the middle of the first scan**: 4 keys landed in the scan box (cleared on
blur), the rest in the dialog's cash field, with a 61 ms gap at the focus change -> the burst was cut, the unknown alert
showed `80484177` (the end of the code) and the cash field kept digits. Same root cause as rows 3-4 above (a focus change
cuts a burst; a partial code wins), plus a test that did not wait for the shift check. Not flakiness of the test runner.

## 2. Fixes (frontend)
- **Bursts survive focus changes** (`scan-burst.ts`, `use-pos-scan-burst.ts`): after a focus change (`focusin`,
  `focusout`, window `blur` / `focus`) the next key may come up to `SCAN_BRIDGE_MAX_GAP_MS = 250` ms later and still
  belong to the burst (vitest: a person at 90 ms per key is still not a scan). Every field the burst typed into gets its
  value back (one snapshot per field, not only the first).
- **The scan box no longer wins with half a code**: a strict burst that ends in the scan box is taken over by the
  detector when the box holds only the end of the code (`burstTakesOverBarcodeField`); the box is emptied, its Enter
  stopped, the whole code used. When the box holds the whole code (or more: keys typed into it across a pause of a busy
  page) it handles its Enter as before.
- **No silent drop in the scan box**: a scan there while a blocking dialog is open is routed like any other scan
  (`onBlockedScan` -> `routeScan`).
- **Success screen = next bill**: a scan while the success screen of a sale is shown closes it (like Enter: cart
  cleared, member picker / start dialog skipped, walk-in retail when the start choice is on) and adds the product.
  While paying (method / cash / QR screens) the scan is still refused with the notice "ปิดหน้ารับเงินก่อนสแกนสินค้า".
- **Focus safety net** (`use-pos-focus-guard.ts`): when no dialog / question / start dialog / document search is open and
  the focus is lost (body, html, none, an `<iframe>`), the scan box gets it back - at once when the focus goes into a
  frame (window `blur`), when the window comes back (`focus`), when a focused element disappears (`focusout` without a
  target), on opening, and once a second as a catch-all. Inputs, selects, buttons and dialogs keep their focus. Off on
  devices without a mouse (phones / tablets: focusing would open the on-screen keyboard).
- **Desktop print**: after a silent print through the desktop app, if the page had the focus before and lost it, the
  page calls `window.focus()` (best effort; the guard then puts the scan box back).
- **Notices instead of nothing**: catalogue not loaded yet -> "ยังโหลดรายการสินค้าไม่เสร็จ สแกน ... ใหม่อีกครั้ง"
  (was "barcode not found"); unknown code while the start dialog is open -> shown in its search + toast (the unknown-code
  alert sits under a modal dialog).
- Thai keyboard layout: unchanged - the detector passes the typed characters on and the scan processor converts them
  (`convertThaiToEnBarcode`, also for member codes); the IME guard (`isComposing` / keyCode 229) does not trigger for the
  Kedmanee layout (not an IME). Vitest covers a Thai-layout burst.

## 3. Start-of-bill member choice on every new bill
Setting "เลือกลูกค้าก่อนเริ่มบิลทุกครั้ง" (`posAskCustomerAtStart`, unchanged storage; label and description now say it
opens at the start of every bill).
- **Opens by itself** (`use-pos-controller.ts`, `openStartDialog`) when a new empty bill begins and nothing else is open:
  POS opened with an empty cart and an open shift, after a completed sale, after clear (Ctrl+E / ล้างตะกร้า), after hold.
  Not for a recalled held bill, an edited bill, an online order, or a bill that already has a member / chosen level.
- Keyboard as before: focus in the search, ↑/↓ + Enter = member, Enter on an empty search / Esc = ลูกค้าทั่วไป ราคาปลีก,
  Alt+1..5 = walk-in level. The search keeps the focus against late focus returns (payment dialog, print frame).
- **Scans while it is open** (`routeScan` -> `startDialogScan`, `addToCart`): a member card (member code / phone, also in
  the Thai layout) picks the member; a **product = ลูกค้าทั่วไป ราคาปลีก + that product** (same as Esc, consistent with the
  after-sale member picker); any other code is shown in the search with "ไม่พบสินค้าหรือสมาชิกรหัส ...".
- **Catalogue still loading**: the dialog opens as soon as the shift is known, often before the product list is in
  memory. A scan then that is not a member waits for the load (up to 8 s, re-checked every 200 ms) and goes on as a
  product (walk-in retail + the product); it is no longer shown in the search as an unknown code (found by the full
  Playwright run; `61` "catalogue is still loading" fails on the build before this fix).
- Bill shortcuts on the auto-opened dialog (nothing waiting in it): F9, F10, Ctrl+P, Ctrl+H, Ctrl+M close it without a
  choice and do their job; it opens again when that window closes and the bill is still new and empty.
- **Fallback kept**: if the dialog is not open, the first item of a new bill still opens it and waits (old behaviour).
- **Both settings on** ("เปิดหน้าเลือกสมาชิกรอไว้หลังรับชำระเงิน" too): after a sale only the start dialog opens (it has the
  member search); the after-sale member picker is skipped. The settings page says so under that option.

## Tests
- vitest: `scan-burst.test.ts` (+3: bridge rule, person not bridged, scan-box take-over rule), `cart-price-level.test.ts`
  (start dialog: first scan waits; product while open = walk-in retail).
- Playwright `60-pos-scan-focus` (9; 7 fail on the old build, see the table), `61-pos-start-member` (4: auto-open on
  load / after sale / clear / hold, product scan = walk-in, member card, unknown code, F10 + recall, both settings = one
  dialog, success-screen scan, scan while the catalogue loads, setting off, settings text). `29` start-dialog test follows the new flow; `52` test 1 waits
  for the shift check and the catalogue and types at scanner speed.
- `60-shots-start-member.spec.ts`: screenshot helper (skipped unless `E2E_SHOT_DIR`).

## Desktop
No `desktop/` change. Silent printing already happens in hidden windows of the desktop app; the page now asks for the
focus back after a print (`window.focus()`), which Electron maps to focusing the POS window. If the shop still sees
"nothing until a click" in the desktop app after this update, the next step is a desktop change (focus the main window
after each print job / Windows print dialog) - not done here because it needs every client PC reinstalled and could not
be reproduced on Linux.

## Screenshots (session scratchpad `pos-scan-focus/`, DSF 2)
`before-` / `after-` + `pos-new-bill`, `pos-after-payment`, `pos-after-payment-both-settings`, `settings-sales`, each at
1366x768, 1920x1080, 1093x614.
