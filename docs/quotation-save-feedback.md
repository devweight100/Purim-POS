# Quotation save: clear success / failure message, back to the list (บันทึกใบเสนอราคา)

## Owner request (2026-12-21)

"ตอนนี้กดบันทึกแล้วหน้าจอนิ่งเลย แบบดูไม่ออกว่าบันทึกแล้วหรือยัง จริงๆน่าจะมีเด้งบอกหน่อยว่าบันทึกสำเร็จหรือไม่ ติดอะไร
แล้วสำเร็จก็เด้งกลับไปหน้าหลักของใบเสนอราคารอ"

Before: saving showed a small grey message in the bottom-right corner, over the save button, and the editor stayed open
as it was. It was easy to miss whether the save went through.

## Now (`components/quotations/OrderDocEditor.tsx`, `app/(backoffice)/(main)/quotations/page.tsx`)

- **Saved** (new or changed quotation):
  - A green message at the top centre of the window: "บันทึกใบเสนอราคา QT… แล้ว" (or "สร้างใบเสนอราคา QT… แล้ว"), 6 s.
  - The page goes back to the quotation list. The quotation is picked out (highlighted and focused, so Enter opens it
    again) under "รออนุมัติ"; the search box is cleared so it is not hidden.
  - The message has a **"เปิดอีกครั้ง"** button that opens the quotation again, to print A4 or change it into a
    บิลสั่งของ.
- **Not saved**:
  - A red message at the top centre: "บันทึกไม่สำเร็จ" with the reason, 8 s.
  - A red box above the footer: "ยังไม่ได้บันทึก: <reason>". It stays until the next save or ✕.
  - The editor stays open with every change, and the field to fix gets the focus where there is one.
  - Reasons are the page's own checks (no customer name, no product, a bad row, a duplicate row, the delivery fee) and
    the server's message as it is. A dropped connection shows "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ลองใหม่อีกครั้ง".
- While saving, the button reads "กำลังบันทึก…" and cannot be pressed twice.
- The same box and red message apply to the back-office "สร้างบิลสั่งของ" editor (shared form). It already opens the
  new order on success, as before.

## Updates

Server update only (frontend). No migration, no desktop change.

## Tests

- Playwright `e2e/83-quotation-save-feedback.spec.ts`:
  - saving shows the green message at the top, goes back to the list with the row focused and the new total, and
    "เปิดอีกครั้ง" opens it;
  - the page's own check (no name) and a server refusal both show the red message and the box, keep the changes and
    save nothing;
  - 1366×768, 1920×1080 and 1093×614 have no sideways scroll.
- `e2e/71-quotations-picking-check-fee.spec.ts` follows the new flow: save, back to the list, Enter opens the
  quotation, then print and convert.
