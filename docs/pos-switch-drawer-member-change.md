# POS: view switch, cash drawer rule, start-of-bill = Ctrl+M window, change screen time (2026-12-05)

The owner's requests for this round, and what was done for each.

## 1. Touch / list switch instead of a dropdown

> "dropdown ที่เอาไว้เปลี่ยนหน้าต่างหน้าขายเป็นแบบทัชกรีนกับแบบรายการ ให้เปลี่ยนเป็นปุ่ม ... ทำให้ส่วน footer ของหน้าต่างกินพื้นที่เป็นสองบรรทัด"

`frontend/src/components/pos/PosViewModeSwitch.tsx` is a two-segment switch.

Markup and behaviour:
- `role="radiogroup"`, `data-testid="pos-view-switch"`, with segments `pos-view-touch` / `pos-view-list`.
- Click, Enter / Space, or ←/→ switch the mode.
- The segments are 8 px apart, following the spacing rule.

Where it is used:
- **Touch screen:** the product panel header (`ClassicProductPanel`). Labels show from `xl` up.
- **List screen:** the bottom bar (`PosListLayout`).
  - The button group is `flex-1` so the switch stays on the same row.
  - The bar shows the switch as icons only (tooltip + screen-reader names). Below `xl` the bar's buttons use 10 px side padding instead of 12 px; the gaps stay 8 px.
  - Spec 64 puts the longest label ("ดูบิลพัก · ออนไลน์ 99") on the bar and logs the room left. CI renders text about 30 px wider than a local run, so keep a margin.
  - The "ซิงค์ 12:34:56" text of the F5 button also shows only from `2xl`; the time stays in its tooltip. A long "ดูบิลพัก · ออนไลน์ N" label no longer pushes the bar to two lines.
  - The bar is one line at 1093, 1366 and 1920 px. Before, the dropdown took a second line at every size.

## 2. Cash drawer: only cash opens it

> "เวลารับชำระเป็นเงินโอนให้หน้าต่างขายหน้าร้านไม่ต้องเด้งลิ้นชัก แล้วเวลารับชำระหนี้เป็นเงินสดที่เครื่องแคชเชียร์ก็ให้เด้งลิ้นชักด้วย"

**Root cause:** `PaymentModal` recorded a QR / transfer sale's total as "cash received". The kick test `hasCash` included `recordedCashReceived > 0`, so every transfer opened the drawer.

The rule lives in `frontend/src/lib/cash-drawer-service.ts`:
- `paymentTakesCash(payments)`: true only when a `CASH` line has an amount above 0.
- `kickDrawerForCashIn(payments, reason)`: opens the drawer when `paymentTakesCash` is true and this machine's "เตะเปิดลิ้นชักอัตโนมัติเมื่อรับเงินสด" (`openOnCashPayment`) is on. Sales used to ignore that setting.
- `debtCashGoesToThisDrawer(...)` decides for debt payments (`PayDebtModal`), after the payment is saved:
  - **On the POS:** a cash debt payment opens the drawer.
  - **In the back office:** it opens the drawer only when the chosen shift is an open shift of this same terminal (`getTerminalId()`).
  - "ไม่เข้ากะ" (to the safe) and another machine's shift never open it.

| Payment | Drawer opens? |
|---|---|
| Cash sale | Yes |
| Bill edit with cash | Yes |
| Split bill with a cash part | Yes |
| QR / transfer / card / credit | No |
| Cash debt payment on the POS | Yes |
| Cash debt payment in the back office, into this terminal's open shift | Yes |

Tests:
- `frontend/src/lib/cash-drawer-rule.test.ts` (vitest).
- e2e `64-round3-…` "drawer": the desktop bridge is stubbed and a QR sale is shown not to kick.

## 3. Start-of-bill dialog = the Ctrl+M window

> "หน้าต่างค้นหาสมาชิกที่เด้งขึ้นมาก่อนเริ่มการขายให้ใช้หน้าต่างเดียวกับการกด ctrl+m เลย"

`CustomerSelectModal` gains a `start` prop (`{ pending, onMember, onWalkIn }`). `PosStartDialog.tsx` is now a thin wrapper around it. The start window is the same member list, search box (`#pos-member-search`) and quick-add as Ctrl+M.

What is specific to start mode:
- `data-testid="pos-start-dialog"`; walk-in buttons `pos-start-level-N` with an Alt+N hint.
- Enter on an empty search, Esc, or closing the window = ลูกค้าทั่วไป ราคาปลีก. Alt+1..5 = a walk-in level; level 2-5 still needs the right when `walkInLevelNeedsDiscount` is on.
- A product scan = walk-in retail plus the product. A member card scan = that member.
- An unknown code is shown in the search, with a notice (`pos-start-no-member`).
- A scanner's first keys (up to `START_SCAN_PREFIX_MAX` = 6) can land in the search a moment before the rest, on a busy page right after the dialog opens or while the catalogue renders. `startDialogScan` (in `use-pos-controller.ts`) joins them back on, also while it waits for the catalogue. It only does this when the whole code is an exact product / member code; `memberPickerScan` does the same for one key.
- A whole product code typed into the search + Enter is handled like a scan of it: walk-in retail plus the product. This covers a code typed by hand, and a scan on a page so busy that the scanner detector saw its keys as typing.
  - An exact member code still picks the member.
  - `CustomerSelectModal` sends `START_DIALOG_CODE_EVENT`; `use-pos-controller.ts` routes it like a scan.
  - Spec 61 covers this with keys typed 120 ms apart.
- The member list draws at most 60 rows (`MAX_MEMBER_ROWS`), with a note "แสดง X จาก Y · พิมพ์ ... เพื่อค้นหาเพิ่ม" (`pos-member-more`).
  - Every key typed into the search re-renders the list, and at the start of a bill a scanner types its whole code there.
  - Drawing every member of a big shop made each key slow enough to cut a scan in two.
  - The old start dialog drew 6 rows.

## 4. Change screen time

> "ขอตั้งค่าเวลาการแสดงหน้าต่างเงินทอนเองได้ไหมตอนนี้มันหายไปไวมากเลย"

One shop-wide setting in ตั้งค่า > การขายและใบเสร็จ: "เวลาแสดงหน้าต่างเงินทอน".
- Choices: 3 / 5 / 10 / 15 / 20 / 30 / 60 seconds, or "ไม่ปิดเอง".
- Stored as `StoreSettings.posChangeScreenSeconds`: `Int`, default 5 (as before), 0 = no auto close.
- Validated 0-120.

Code:
- Shared rule: `shared/src/pos-change-screen.ts`.
- Migration: `20261223000000_pos_change_screen_seconds`. It is additive: one column with a default.
- The success screen counts down from the setting. With 0 it says "กด Enter / Esc หรือสแกนสินค้าบิลถัดไป เพื่อปิดหน้าต่างและเริ่มบิลใหม่" (`payment-success-countdown`).

## Release

- Backend: the additive migration above.
- No `desktop/` change this round.
- The previous round's desktop focus keeper still needs the new client on every POS PC (release `v1.5.21`).
