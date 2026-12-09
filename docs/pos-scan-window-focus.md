# POS search shows every match + ✕ clear, and scans that vanish until a click (2026-12-05)

Owner (2026-12-05):

> เจอปัญหาค้นหาสินค้าในช่องค้นหาในหน้าขายแล้ว สินค้าแสดงขึ้นมาไม่หมด
> แล้วปัญหาสแกนบาร์โค้ดในหน้าขายสินค้าแล้วไม่เกิดอะไรขึ้นเลยยังอยู่ แต่เป็นช่วงๆ ... ต้องคลิกที่พื้นที่ว่างทีนึงแล้วก็สแกนได้ปกติ
> แล้วในช่องค้นหาต้องการให้มีปุ่มกากบาท ที่เอาไว้กดเพื่อลบตัวหนังสือในช่องค้นหาออกด้วย

## 1. Search showed only part of the matches

Root causes:

- **List screen (`PosListLayout.tsx`)** cut the result list at the first **10** rows (`.slice(0, 10)`) without saying so. A
  search with more matches looked complete but was not.
- **Both screens** matched only the whole typed text: `ปูน ช้าง` did not find `ปูนซีเมนต์ ตราช้าง 50 กก.`.

Fix:

- One rule for both POS screens: `posProductMatches` / `filterPosProducts` in `frontend/src/lib/pos/use-product-filter.ts`.
  A product matches if the whole text, or **every word** of it (any order, `searchWords` from `@shared/product-names`),
  is in its name, SKU, **any** barcode (unit barcodes and every `barcodes` row), unit name, or another name
  (`matchesOtherNames`). No cap.
  - Fix 2026-12-07: the units carry only a product's first barcode. A part of a second or later barcode found
    nothing, even though scanning or typing the whole code always worked. The search now also reads `barcodes`
    (objects from the server, plain strings in the offline cache). Covered by vitest and e2e 63.
- **Order (owner 2026-12-08):** "ให้แสดงจากชื่อที่ใกล้เคียงที่สุดก่อน ... ให้เน้นชื่อเป็นหลักก่อนโดยที่ให้ดูตัวอักษรจากซ้ายไปขวา".
  The matches are sorted by `nameRank` in `use-product-filter.ts`. Both screens show this order, and Enter adds the
  first result (unless the text is an exact code: that is a scan).
  1. The name holds the text exactly as typed, spaces included. The name is read with a space before and after it.
     " 35 " therefore finds "ว่าวนก 35 ซม." and "35 ซม. …" here, but not "ท่อ 350 มม.".
  2. The name holds the text without its outer spaces ("35" inside "350").
  3. Every word is somewhere in the name.
  4. The match is only in the SKU, a barcode, a unit name or another name.
  - Within a group: where the match starts in the name (left first), then the shorter name, then the catalogue order.
  - Empty text keeps the catalogue order.
  - Tests: vitest `use-product-filter.test.ts`, e2e 63 "order" (both screens, Enter). Spec 37's names were set so its intended order matches this rule.
- List screen: every match, drawn 30 rows at a time (`LIST_PAGE`) so a 1-letter search stays fast. Scrolling near the
  bottom of the list, ↓ on the last drawn row (it no longer jumps back to the top), or the **แสดงเพิ่ม** button draws
  30 more. A sticky footer (`pos-search-count`) says **แสดง X จาก Y รายการ** or **พบ Y รายการ**.
- Touch (grid) screen already paged with "load more"; it gets the every-word rule.

## 2. ✕ in the search box

Both screens show an ✕ (`pos-search-clear`, "ล้างคำค้นหา") while the box has text. It clears the text, closes the list,
and keeps the keyboard in the search box (the button never takes the focus: `onMouseDown` prevents it).

## 3. Scans that vanish until the cashier clicks

The page already catches a scan **anywhere inside itself** (2026-12-04, `docs/pos-scan-focus-and-start-member.md`):
in a field, on the body, in a frame, during a dialog, with an unknown-code alert. So "nothing at all happens, not even
'not found', and one click fixes it" means the keys never reached the page: **the desktop window, or the page inside
it, did not have the keyboard.** A click gives both back. Nothing in a web page can see keys it does not receive, so
this is fixed in the desktop app.

When Windows takes the keyboard away from the POS page:

- after a silent print or a drawer kick: the hidden print window, the PowerShell print helper, or the printer driver
  takes the foreground for a moment and does not give it back;
- inside the window, the page (webContents) loses the keyboard while the window keeps it (a hidden window closed, a
  native dialog, Alt / the menu bar).

`desktop/focus-keeper.js` (`createFocusKeeper`, wired in `main.js`):

| State | Action |
| --- | --- |
| POS window has the keyboard, page inside does not | give it to the page (`webContents.focus()`), always safe |
| one of the app's own hidden windows (print / render / kick) has it | back to the POS window |
| another window of the app has it | leave it |
| nobody in the app has it (another program, or a helper) | back to the POS **only within 3 s after a print / drawer job that started while the POS had the keyboard** (`AFTER_JOB_MS`) |
| minimized | nothing |

So a cashier who switches to another program on purpose is never pulled back. The rule is `decideRepair` (pure,
tested in `desktop/focus-keeper.test.js`).

- `print-silent` and `kick-drawer` run inside `focusKeeper.job(...)`: repair right after the job and again 400 ms later.
- Every window the app creates besides the POS window is tracked as "ours" (`browser-window-created`).
- The POS window's `focus` event gives the page the keyboard; `blur` logs who took it.
- New IPC `ensure-page-focus` (`window.electronAPI.ensurePageFocus()`): the page's focus guard
  (`use-pos-focus-guard.ts`, `askDesktopForKeyboard`) asks once a second, and after a window blur, while the page is
  visible but `document.hasFocus()` is false. Older clients do not have it; the page then does nothing.
- Log lines start with `[Focus]` (client log). If a scan still vanishes, they say who took the keyboard
  (`window lost the keyboard to ...`) and whether it was given back.

**Desktop change: every POS PC needs the new client installed.** The search and ✕ parts are server-only.

## After a scan: back to the scan box, never over a field the cashier picked (2026-12-09)

- The scan path focuses the scan box 10 ms after a scan (`refocusAfterScan` in `frontend/src/lib/pos/scan-burst.ts`,
  used by `use-pos-scanner.ts` and `PosListLayout.tsx`).
- It does so only when the focus is still where it was at the scan, or is lost (page / frame). A field focused inside
  those 10 ms keeps the focus (found by a CI focus log of e2e 60; it used to be taken back).
- e2e scanner bursts send keys back to back: Playwright's own ~10-14 ms per key plus an 8 ms delay left too little
  room under the 35 ms key gap on a busy runner and split one code in two (specs 52, 60, 61, 64).

## Tests

- `frontend/src/lib/pos/scan-burst-refocus.test.ts`: a field picked after the scan keeps the focus; an unchanged or
  lost focus goes back to the scan box.

- `frontend/src/lib/pos/use-product-filter.test.ts`: every word / any order / every field, no cap, category.
- `frontend/src/lib/pos/use-pos-focus-guard.test.ts`: asks the desktop only when the visible page lacks the keyboard;
  older clients and failures are harmless.
- `desktop/focus-keeper.test.js`: the decision table; a print job that leaves nobody with the keyboard gives it back;
  another program keeps it after the grace time; a job started while another program had the keyboard never pulls
  the POS forward; hidden windows recognised; every local `require` is packed into the installer (`build.files`).
- `frontend/e2e/63-pos-search.spec.ts`: list screen 45 matches (30 + scroll, count text, ↓ draws more), every-word
  search, ✕ clears and keeps the focus, no horizontal scroll at the 3 sizes; touch screen every-word + ✕.
