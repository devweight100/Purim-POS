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

- Header: cart icon and "N ชิ้น", then ใบจัดของ, เช็คของ, ค่าส่ง and a bin for ล้างตะกร้า (icon, `aria-label="ล้างตะกร้า"`).
- Customer: the name (no 👤) with สิทธิ์เคลม and เลือกลูกค้า on the first line. The price level (and points) with
  รูปบิล (icon), ส่ง LINE and ไลน์ร้าน on the second line.
- Lines: the keyboard strip ("⌨️ คีย์ลัด …") and the "⚡ เลือกอยู่ [F2/F3/F4]" label are gone. The selected line is shown
  by its blue ring (`aria-selected`). Each line shows:
  - the name, with the line total on the right and the bin;
  - the price per unit and the SKU;
  - ส่วนลด / ราคา / เคลม, then the − qty + stepper.
  F2/F3/F4, ↑/↓, +/− and Del work as before, and the button titles still name the keys.
- Summary: the bill note is one input (no label). "ล่าสุด:" stays. ยอดรวม and ส่วนลดท้ายบิล share one row. Then
  ยอดสุทธิ.
- Pay bar: เปิดลิ้นชัก, บิลพัก / พักบิล, and a wider ชำระเงิน.
- Empty cart: "ยังไม่มีสินค้า".

## Toasts

On the wide touch screen (≥ 1024 px), toasts sit over the product side, left of the cart (`globals.css`). An
"added" toast used to cover ชำระเงิน for 2 seconds.

## Checked

- Screens 1093×614, 1366×768, 1920×1080, 1024×768, 768×1024 and 390×844: no sideways scroll.
- Tapping a card and then ชำระเงิน at once opens the payment window.
- POS e2e specs (touch): 12, 13, 14, 16, 17, 23, 25, 28, 29, 30, 32, 33, 37, 48, 53, 61, 63, 64, 68, 71, 80, 89, 98, 105.
- Test `e2e/108-pos-touch-clean.spec.ts`.
