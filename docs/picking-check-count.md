# Picking check: count typed by hand, tick = full count

Owner 2026-12-22:

> หน้าเช็คของ ต้องสามารถคีย์จำนวนเองได้ เพราะบางทียิงเกิน บางทียิงไม่ได้เพราะสินค้าชิ้นใหญ่ แล้วเวลาติ๊กถูกหน้ารายการเอง
> ก็ให้ขึ้นจำนวนว่าครบด้วย

This builds on the check window in [quotations-and-picking-check.md](quotations-and-picking-check.md) section 2. The
same window is used for the POS bill (F6), LINE orders and บิลสั่งของ.

## Behaviour

- Each line shows a **count box** in the line's unit, then `/quantity unit` and the state:
  - `ยังไม่ครบ` (not complete yet);
  - `ครบ` (complete);
  - `ครบ (ติ๊ก)` (complete, ticked by hand);
  - `เกิน` (over the bill, red).
- **Typing the count:**
  - Click the box, or select the line with ↑/↓ and press **F2**.
  - Type a number and press **Enter**. Leaving the box also keeps the value. **Esc** puts the old count back and does
    not close the window.
  - ↑/↓ inside the box change it by 1.
  - After Enter or Esc, focus goes back to the scan box.
  - A typed count replaces the scans and removes the tick.
- **− / +**: with the scan box empty, these keys take one away from or add one to the selected line. Use them for one
  scan too many, or for a big piece that cannot be scanned.
- **Tick (checkbox, or Space on the selected line):**
  - Ticking makes the count show the full quantity (a count already at or over it stays).
  - Unticking gives back the count from before the tick.
  - A line that is ครบ from scans or a typed count is left as it is when its box is clicked, so scans are never thrown
    away. Fix it in the count box or with − instead.
- The red "over" notice and the green "จัดของครบแล้ว" notice work as before. A typed count or a step that goes over the
  bill raises the red notice.

## Code

- `frontend/src/lib/pos/picking-check.ts`:
  - `tickLine`, `setLineCount`, `countInUnit`;
  - `CheckLine.countedBeforeTick`;
  - `carryCounts` keeps it.
- `frontend/src/lib/pos/picking-check-store.ts`: `toggleTick` (uses `tickLine`), `setCount`, `stepCount`.
- `frontend/src/components/picking-check/PickingCheckDialog.tsx`: `CountBox`, F2 and − / + in the scan box.

Frontend only: no migration and no API change. Update the server; no desktop reinstall is needed.

## Tests

- vitest `src/lib/__tests__/picking-check.test.ts`: describe "count typed by hand, tick = full count".
- Playwright `e2e/86-picking-check-count.spec.ts`:
  - over-scan then −, and +;
  - F2 + Enter;
  - Space tick / untick;
  - checkbox click;
  - Esc in the box;
  - cart unchanged;
  - 3 window sizes.
- `e2e/71` still passes unchanged.
