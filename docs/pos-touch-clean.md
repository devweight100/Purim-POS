# Touch sales screen: clean layout (2027-01-02)

Owner: "ออกแบบหน้าจอสำหรับหน้าจอสัมผัสทุกขนาดให้สะดวก สะอาด ไม่ต้องมีคำอธิบายมากเกินจำเป็น … ขนาดทุกอย่างไม่เล็กและไม่ใหญ่เกินไป
ให้เน้นไปที่หน้าขายอย่างเดียวก่อน". This round changes only the touch layout of /pos (`components/pos/classic/*`). The list
layout, the keys, the scanner and the sale logic stay the same.

## Sizes

- Touch targets are at least 36 px: toolbar 44 px, cart buttons and the − / + steppers 40 px, pay bar 56 px. The search ✕
  and the touch / list switch segments are 36 px inside the 44 px bar.
- Text: product names 15 px, prices 18 px, cart names 15 px, the net total 24–30 px. No text smaller than 12 px.

## Product side

- Toolbar on one line from 768 px. Buttons are icons with a label where there is room: เมนูหลัก, ค้นหาเอกสาร from
  1536 px; ประวัติ, ลูกหนี้, ปิดกะ from 1280 px. Every icon button has an `aria-label` and a `title`. The F3 key chip is
  gone; the key itself still works.
- Search placeholder: "ค้นหาสินค้า".
- The grey bar with "แสดง N จากทั้งหมด M · ↓ …" and "⚡ สแกนเนอร์ทำงานอัตโนมัติ…" is gone. The count now sits under
  the grid (`pos-grid-count`).
- Grid: as many columns as fit, each card at least 152 px wide (168 px from 640 px). Cards have a 4:3 picture.
  Without a picture they show the first letter of the name, not 📦. Then the name (2 lines), the SKU in small grey, and
  the price with /unit. The stock badge stays on every card.

## Cart side (420 px; 450 px from 1280 px; 500 px from 1536 px)

Round 2, same day. The owner said: "ปุ่มด้านบนฝั่งขวามือแสดงมากเกินไป … รวมไว้ในปุ่มเดียว เมื่อต้องการใช้กดเพื่อขยาย" and
"การ์ดสินค้าในตะกร้าใช้ความสูงมากไป … กดที่ราคาเท่ากับการแก้ไขราคา ส่วนลด/เคลมใช้แค่ icon บรรทัดเดียวกับชื่อ ซ่อนไว้ใน ⋯".

- Header row: the customer name (with points and ใช้แต้ม for a member), then เลือกลูกค้า / เปลี่ยน, then ⋯ "เครื่องมือบิล"
  (`pos-cart-more`, `aria-expanded`), then the bin (ล้างตะกร้า). Under it, the price level (`PosLevelControl`).
- ⋯ opens `pos-cart-tools` with ใบจัดของ, เช็คของ, ค่าส่ง, สิทธิ์เคลม, รูปบิล, ส่ง LINE and ไลน์ร้าน. The row folds again
  after one of them is pressed. F6 / F7 / F8 / Shift+F8 still work while it is folded.
- A cart line has two rows:
  - Row 1: the name on one line. The สี/ลาย icon shows only when the product has options. Then ⋯ (`pos-line-more`).
    ⋯ shows ส่วนลด (%), เคลม (shield) and ลบ as 36 px icons.
  - Row 2: the price per unit (dashed underline, `pos-line-price`). Tapping it = แก้ราคา (F4). Then − qty + and the
    line total.
  - Notes (level, ราคาที่แก้เอง, discount, เคลมฟรี, in-bundle) show between the rows only when there is one.
  - The SKU is not shown.
  - A line is at most 100 px high. At 1093×614, 3 lines fit (1.5 before).
- The keyboard strip and the "เลือกอยู่" label are gone. The selected line shows a blue ring (`aria-selected`). F2/F3/F4,
  ↑/↓, +/− and Del work as before.
- Summary: the bill note is one input (no label). "ล่าสุด:" stays. ยอดรวม and ส่วนลดท้ายบิล share one row. Then ยอดสุทธิ.
- Pay bar: เปิดลิ้นชัก, บิลพัก / พักบิล, and a wider ชำระเงิน.
- Empty cart: "ยังไม่มีสินค้า".
- Tests open the folded parts with `openCartTools(page)` / `openLineTools(scope)` (`e2e/helpers.ts`; nothing to do in
  the list view).

## Toasts

On the wide touch screen (≥ 1024 px), toasts sit over the product side, left of the cart (`globals.css`). An
"added" toast used to cover ชำระเงิน for 2 seconds.

## Checked

- Screens 1093×614, 1366×768, 1920×1080, 1024×768, 768×1024 and 390×844: no sideways scroll.
- Tapping a card and then ชำระเงิน at once opens the payment window.
- POS e2e specs (touch): 12, 13, 14, 16, 17, 23, 25, 28, 29, 30, 32, 33, 37, 48, 53, 61, 63, 64, 68, 71, 80, 89, 98, 105.
- Test `e2e/108-pos-touch-clean.spec.ts`.
