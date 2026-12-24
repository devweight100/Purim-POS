# LINE shop: sharp photos, owner-chosen home page, "show in LINE shop" per product (owner 2026-12-23)

Owner request (Thai, quoted): "ภาพที่แสดงในเว็บขายของไลน์ไม่ชัดเลย เป็นเพราะการ์ดขนาดใหญ่ไปหรือเปล่าถ้าใหญ่ไปลดขนาดลงที
แล้วสามารถจัดเองได้ไหมว่า ในหน้าแรกจะให้โชว์สินค้าหมวดหมู่ไหน หรือสินค้าเข้าใหม่ แล้วช่วยเพิ่มตัวเลือกในรายละเอียดสินค้าด้วยว่า
จะแสดงในหน้าเว็บขายหรือไม่"

See `docs/online-shop-home.md` (home page), `docs/online-shop-card-layout.md` (card settings), `docs/product-photos.md`.

## 1. Blurry photos: the cause
The card size was not the cause. The back office saves each photo twice: the photo (longest side up to 900 px) and a
thumbnail of **240 px**. Every shop card showed only the thumbnail. A 2-per-row card on a phone is about 165-180 CSS px
wide, which is 330-540 screen pixels on a 2x / 3x phone, so the 240 px picture was stretched about 2x and looked blurry.

Fix (`frontend/src/lib/shop/shop-photo.ts`): the card, the row card and the order sheet give the browser both files
(`srcset` "thumb 240w, ?size=full 900w") and how wide the card is drawn (`sizes`, from the owner's cards per row:
`cardPhotoSizes`). The browser takes the thumbnail only where it is sharp enough and the full photo elsewhere. No server
or data change; the full photo route already existed for the zoom viewer and is cached by the phone for a day.

The cards keep their size. An owner who wants smaller cards picks 3 per row in การ์ดสินค้าร้านออนไลน์.

## 2. Home page: owner picks the categories and where สินค้าใหม่ goes
Back office: หน้าแรกร้านออนไลน์ (`/online-shop-home`, MANAGE_SETTINGS), new card **สินค้าที่แสดงในหน้าแรก**
(`components/online-shop/HomeSectionsCard.tsx`):

| Setting | Values (default **bold**) |
|---|---|
| แถวหมวดหมู่ | **อัตโนมัติ (3 หมวดแรกที่มีสินค้า)** = the page before this setting; เลือกเอง = up to 8 categories in the owner's order (search to add, ↑ ↓ ✕), none chosen = no category rows |
| สินค้าใหม่ล่าสุด | **ท้ายหน้า** (the long grid that loads more), บนสุด (a sideways row of the newest 8 under the category strip), ไม่แสดง |

- Its own บันทึก, a บันทึกแล้ว / ยังไม่ได้บันทึก chip, Ctrl+S while the focus is in the card (the page's Ctrl+S still saves
  the popular words), asks before leaving with unsaved changes.
- The category strip (round pictures) and สั่งบ่อย are unchanged.
- A chosen category that later has no shop products, or is turned off, is skipped on the shop page.

Rule in one place: `shared/src/shop-home.ts` — `normalizeHomeSections`, `homeCategoryRows`, `HOME_NEWEST_PLACES`,
`DEFAULT_HOME_SECTIONS`. Stored in `online_shop_config.home_sections` (JSONB, NULL = default). `PUT
/api/online-shop/home/sections` `{ sections }` (MANAGE_SETTINGS; an unknown / inactive category = 400; audit
`ONLINE_SHOP_HOME_SECTIONS`). `GET /api/online-shop/home` and the public `/config` carry `homeSections`.

## 3. "แสดงในหน้าเว็บขาย LINE" per product
- Product form, ข้อมูลเพิ่มเติม, under ชื่อผู้ผลิต: a checkbox, **on** for every product (existing ones too). Off: the
  product stays sold at the POS and everywhere in the back office.
- `products.show_online` (boolean, default true). Off hides it from every shop path: the list / search / home rows /
  favourites / สั่งบ่อย, category counts, the product, its photos, ♥, banners pointing at it (refused on save) and the
  preview sample of the card page. An order with it is refused ("มีสินค้าที่ร้านไม่ได้ขายแล้ว กรุณาลบออกจากตะกร้า").
  Staff editing an online order may still use it (`priceLines` `staff: true`).
- Absent in a save (file import) = unchanged.

## Data
Migration `20270104000000_product_show_online_home_sections` (additive): `products.show_online BOOLEAN NOT NULL DEFAULT
true`, `online_shop_config.home_sections JSONB`. Nothing changes for customers until the owner turns a product off or
saves home sections.

## Tests
- Vitest: `lib/__tests__/shop-photo.test.ts`, `lib/__tests__/shop-home-sections.test.ts`.
- Backend e2e (store-flow, online shop): hidden product nowhere in the shop but found by staff; home sections
  permissions, normalizing, audit, public config.
- Playwright `e2e/91-shop-photos-home-visibility.spec.ts`: the product form checkbox (Space, 3 window sizes), the
  back-office card (keyboard, Ctrl+S, 3 window sizes), the shop home following the setting, the hidden product absent,
  the card asking for the full photo on a 2x phone.
