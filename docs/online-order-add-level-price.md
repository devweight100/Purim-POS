# Online order: an added product gets the member's price

## Owner report (2026-12-29)

"ลูกค้าสั่งออนไลน์มาพอมาแก้ไขบิลเพิ่มสินค้าในหน้าหลังบ้าน ราคาสินค้ากลายเป็นราคาปลีก ไม่ได้ยึดกับระดับราคาของสมาชิกคนที่สั่ง"

## Cause

In the order window (ออเดอร์ออนไลน์ → "แก้ไขรายการ" → "เพิ่มสินค้า"), the picker `ProductPicker` in
`components/online-orders/OnlineOrderDetail.tsx` set each new line to the unit's `price` from the POS catalogue. That
price is ราคา 1 (retail).

The page always sends `unitPrice`. The server takes a typed price as given and only prices at the order's level when no
price is sent. So the retail price was saved.

Lines the customer ordered in the LINE shop, and a substitute in "เช็คของ", already used the order's level. Only lines
added by hand were wrong.

## Fix

- `ProductPicker` takes the order's price level (`level={d.priceLevel}`, the member's level when the order was made).
- Each unit button shows, and adds at, `shownUnitPrice(product, unit, level)`. This is the same rule as the POS:
  - the unit's price at that level;
  - a pack without its own price = the base unit's level price × pack size;
  - no price at that level = ราคา 1.
- Saving keeps the order's level (`usePriceLevel: false`), so the added lines and the order agree. The price stays
  editable on the line.

Orders saved before the update keep their prices: fix those lines by hand.

## Tests

Playwright `e2e/97-online-order-add-level-price.spec.ts`: a ราคา 2 member's บิลสั่งของ.

- "เพิ่มสินค้า" shows and adds ถุง ฿180 (ราคา 1 = ฿200) and แพค ฿1,700 (ราคา 1 = ฿1,900).
- After "บันทึก", the server has the same prices and the order is still ราคา 2.
- It fails without the fix (picker showed ฿200).

## Updates

Server update only (frontend). No migration, no desktop change.
