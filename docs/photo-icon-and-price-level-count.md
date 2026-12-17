# Photo icon on product rows + how many price levels the shop uses

Date: 2026-12-17

## Owner request

> เพิ่มสัญลักษณ์หน้ารายการสินค้าให้หน่อยว่า รายการไหนมีรูปแล้ว ทั้งในหน้าจัดการสินค้า และหน้าขายเลย ทำเป็นไอคอนให้คลิก
> แล้วช่วยทำให้กำหนดได้ทีว่าต้องการใช้ระดับราคากี่ระดับ ตอนนี้มี 5 ระดับซึ่งใช้จริงๆแค่ 3 ระดับ
> ทำให้ระดับราคาที่ไม่ได้ใช้กินพื้นที่ตารางไปเยอะเลย

Owner's choices:
- Hidden levels are hidden on every page, and their stored prices are kept.
- The count cannot be lowered while a member still uses a hidden level.
- On the POS, the icon goes on the search result rows and on the bill rows.

## Photo icon (`components/products/ProductPhotoButton.tsx`)

- A green picture button before the product name, shown only when the product has at least one photo.
  - Uses `productPhotos` from `lib/pos/picking-check.ts`, the same source as the picking check.
  - Label: `ดูรูป {name} (n รูป)`.
- Where it appears:
  - the products table (`ProductTableRow`);
  - POS list layout (`PosListLayout`): the search result rows and the bill (cart) rows.
  - The classic / touch POS layouts are unchanged.
- Clicking it opens `ProductPhotoDialog`:
  - the large photo, ‹ › buttons and ← → keys, a thumbnail strip, and Esc to close;
  - focus returns to the element that was focused before (the POS search box / scan box);
  - the click never opens the edit form or adds the product to the bill;
  - mouse down and Enter / Space are stopped at the button and at the dialog, because React events bubble through portals.

## Price level count (`store_settings.price_level_count`, 1–5, default 5)

- **Setting:** ตั้งค่า > การขายและใบเสร็จ > "จำนวนระดับราคา" (`#price-level-count`).
  - The rule lives in `shared/src/price-level.ts`: `normalizeLevelCount` and `visibleLevels`.
  - Additive migration: `20261229000000_price_level_count`.
- **Server:**
  - `PUT /settings` refuses a lower count while members use a level above it. The message names each level and its member count (`membersAboveLevel` in `customers/customer-list.ts`).
  - Setting a member above the count is refused everywhere: the customer form, the quick member in the POS, member Excel import, and the LINE link request approval.
  - `levelInfo.usedLevels` only lists levels ≤ count.
- **Hidden everywhere (`lib/use-level-count.ts` → `useVisibleLevels`):**
  - products table columns and the "แสดงราคา 4–5" toggle (`product-columns.ts` `maxLevels`);
  - product form prices and the pack prices;
  - customer level filter and level buttons;
  - sticker wholesale level;
  - LINE link request and online shop level pickers;
  - POS quick member;
  - POS "last levels" list.
- **Kept:**
  - prices of hidden levels stay stored and are sent back unchanged when the form saves;
  - the product Excel import / export keeps all 5 columns;
  - raising the count shows them again.

## Tests

- `shared/test/price-level.spec.ts`
- `product-columns.test.ts`
- backend `store-flow` "how many price levels"
- Playwright `e2e/76-photo-icon-price-levels.spec.ts`

## Not done

- No `desktop/` change.
