# Online shop product cards: owner-chosen layout (owner 2026-12-05)

Owner request (Thai, quoted): "ช่วยแก้ไขหน้าขายของไลน์ให้หน่อยที่เป็นหน้าให้ลูกค้าเลือกของเอง ช่วยสร้างหน้าจัดการ การ์ดที่แสดงในเว็บบนเมนูหลังบ้าน
ของโปรแกรมให้หน่อย ต้องการปรับแต่งการแสดงรายการสินค้าได้เอง เช่น ขนาดรูป ขนาดชื่อสินค้า ราคา รหัสสินค้า หรือจะซ่อนอะไรบ้าง แสดงอะไรบ้าง
อยากปรับเองได้"

The LINE shop grid (`/shop`, `components/shop/ProductCard.tsx`, see `docs/online-shop-catalog-redesign.md`) now follows a
card layout the owner sets in the back office. **Nothing changes for customers until the owner saves a layout**: the
default layout is exactly the 2026-12-03 card.

## Back office: การ์ดสินค้าร้านออนไลน์ (`/online-shop-cards`)
- Sidebar: งานขาย & ลูกค้า, right after ออเดอร์ออนไลน์. Needs `MANAGE_SETTINGS` (page, API) — admins and managers with
  that permission; cashiers do not see it.
- Left: settings in 6 cards; right: a phone-sized preview (376 px frame, 16 px side padding like `ShopShell`) of the
  REAL `ProductCard` with real products (those with a photo first, search box to pick others; stand-in cards when the
  shop has no products). The first preview card shows "สั่งแล้ว 3 ครั้ง" so that option can be seen.
- Settings:

| Group | Setting | Values (default **bold**) |
|---|---|---|
| การจัดวาง | cards per row on a phone | 1, **2**, 3 (wider screens add columns: 1→1/2/3/4, 2→2/3/4/5, 3→3/4/5/6 at phone / ≥640 / ≥1024 / ≥1280 px) |
| รูปสินค้า | show photo | **on** / off |
| | photo size | เตี้ย 4:3, **จัตุรัส 1:1**, สูง 3:4 |
| | fit | **เห็นทั้งรูป** (contain), เต็มกรอบ (cover) |
| ชื่อสินค้า | font size | เล็ก 15, กลาง 16, **ใหญ่ 18**, ใหญ่มาก 22 px |
| | max lines | 1, **2**, 3 |
| รหัสสินค้า (SKU) | show | on / **off** |
| | font size | **เล็ก 14**, กลาง 15, ใหญ่ 16, ใหญ่มาก 18 px |
| ราคา | show | **on** / off (the cart still shows prices before ordering) |
| | font size | เล็ก 16, กลาง 18, **ใหญ่ 20**, ใหญ่มาก 26 px |
| | "/ ชิ้น" after the price | **on** / off |
| ส่วนอื่นบนการ์ด | "N หน่วย" / หมด badge, ♥ button, "สั่งแล้ว N ครั้ง" | all **on** |

- **2026-12-10 (docs/online-shop-home.md):** the round green cart button is always shown and opens the order sheet,
  which always has the unit choice and the quantity. The two old options "ปุ่มเลือกหน่วย" and "ช่องจำนวน − 1 +"
  (`showUnitChoice`, `showQtyStepper`) are no longer on the page or the card; saved values are kept and ignored.
  `cardShowsQtyStepper` stays in the shared module and is no longer used by the shop.
- Photo off: the badge and ♥ move to a small row at the top of the card, the cart button to its bottom right, and the
  name opens the sheet.
- Keyboard: Tab / arrow keys inside each choice row (native radios), Space toggles, **Enter moves to the next setting**
  (Shift+Enter back; never saves), **Ctrl+S saves**. Buttons: คืนค่าเริ่มต้น (asks first, then needs บันทึก),
  ยกเลิกที่แก้, บันทึก; a chip shows บันทึกแล้ว / ยังไม่ได้บันทึก; leaving the tab with unsaved changes asks first.

## Data and API
- Migration `20261222000000_online_shop_card_layout` (additive): `online_shop_config.card_layout JSONB NULL`
  (NULL = default card).
- Rule in one place: `shared/src/shop-card-layout.ts` — `DEFAULT_SHOP_CARD_LAYOUT`, allowed values, px tables
  (`CARD_FONT_PX`), photo ratios, Thai labels, `normalizeShopCardLayout` (unknown fields dropped, bad values = default),
  `shopGridColumns`, `cardShowsQtyStepper`. The server normalizes on save and on every read; the pages use the same
  module.

| Route | Who | What |
|---|---|---|
| `GET /api/online-shop/card-layout` | MANAGE_SETTINGS | `{ layout, updatedAt }` (always complete) |
| `PUT /api/online-shop/card-layout` | MANAGE_SETTINGS | body `{ layout }`; normalized, saved, audit log `ONLINE_SHOP_CARD_LAYOUT` (before / after) |
| `GET /api/online-shop/card-layout/sample?q=` | MANAGE_SETTINGS | up to 8 public products for the preview (photo first, retail price, SKU), also while the shop is closed; never cost / stock |
| `GET /api/public/shop/config` | shop | now includes `cardLayout` |
| `GET /api/public/shop/products` (and `/favorites`, `/frequent`) | shop | items carry `sku` **only while the layout shows the SKU** |

No new public path: the tunnel allow lists are unchanged. The shop page reads the layout with the config it already
loads when it opens, so a saved change reaches a customer the next time the shop is opened / reloaded.

## Tests
- Shared `shared/test/shop-card-layout.spec.ts` (jest + vitest): defaults = old card, normalization, columns, stepper.
- Vitest `components/shop/__tests__/product-card-layout.test.tsx`: default card markup ("N หน่วย", cart button, no
  unit / quantity on the card), everything hidden but the cart button, "หมด", SKU / sizes / ratio / fit / lines, grid
  classes = `shopGridColumns`.
- Backend e2e block "product card layout" (4): permissions (401 / cashier 403), default, normalized save + audit log
  + public config, SKU sent only while shown, preview sample (closed shop, search, no cost).
- Playwright `62-shop-card-layout.spec.ts` (3): default shop card unchanged; menu → page, arrow keys + Enter moves on,
  live preview (SKU, no ♥, no stepper, tall photo), Ctrl+S saves, 3 window sizes without sideways scroll and with the
  spacing rule, the customer's shop follows (3 columns, SKU, no ♥, add to cart), reset to default; cashier has no page.
  `13-keyboard-layout` sidebar order includes the new item.

## Not done / open
- One layout for every customer (not per member / per category).
- Layout changes reach a shop page that is already open after a reload (no live push to customers).
- Card colours, button texts and the order of the blocks are not configurable (not asked).
