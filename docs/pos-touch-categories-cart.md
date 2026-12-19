# POS touch screen: compact categories + phone cart button (หมวดหมู่ + ปุ่มตะกร้าลอย)

## Owner request (2026-12-19)

1. The touch POS showed every category as chips above the products; with many categories they wrapped to two or more
   rows and pushed the products down. "ไม่ต้องแสดงทั้งหมดแบบนี้กินพื้นที่มากไป ลองหาวิธีอื่นดู".
2. On a phone the cart sat under all the products: the cashier had to scroll to the bottom to see it, pick a customer
   or pay. "ทำเป็นไอคอนรถเข็นตะกร้าหรือถุงดีกว่าไหม จะได้กดได้จากทุกส่วน".

## Categories: one row + "หมวดหมู่ทั้งหมด" picker

- `components/pos/PosCategoryBar.tsx` (used by `classic/ClassicProductPanel.tsx`), `role="toolbar"`,
  `aria-label="หมวดหมู่สินค้า"`, testid `pos-category-bar`:
  - Always **one row**: "ทั้งหมด", as many category chips as fit, then **"หมวดหมู่ทั้งหมด (N)"** at the right.
  - How many fit is measured: a hidden row with every chip feeds a `ResizeObserver`; `posCategoryFit`
    (`lib/pos/category-bar.ts`, unit-tested) returns how many chips fit next to the two fixed buttons.
  - A category picked from the picker that is not on the row shows its name on the more button (highlighted,
    `aria-pressed`), so the current filter is always visible.
- Picker dialog "เลือกหมวดหมู่สินค้า" (testid `pos-category-picker`):
  - Search box first (`posCategoryMatches`: any part of the name, case ignored); a grid of large tiles with the number of
    products ("N รายการ") from the product store.
  - Keys: type to filter, ↓ or Enter from the box goes to / picks the first tile, ←/→/↑/↓ move between tiles,
    Enter picks, Esc closes. Every open starts with an empty search.
- Fits 1366×768, 1920×1080 and 1093×614 with no sideways scroll (spec 80).

## Phone: floating cart button + full-screen cart

- Below `lg` (1024 px) in the touch view, a round button sits at the bottom right on every scroll position
  (testid `pos-mobile-cart-fab`): cart icon, red count badge, "ตะกร้า" and the total.
- Tap = the cart opens full screen (testid `pos-mobile-cart-sheet`) with the same cart panel as on the PC: customer,
  price level, lines, discounts and pay. "เลือกสินค้าต่อ" (or Esc) goes back to the products. The sheet closes
  by itself when the cart becomes empty (after a sale) or the window grows to `lg`.
- The old "ดูตะกร้า / ชำระเงิน" link and sticky summary bar are gone (the button replaces them).
- Toasts ("เพิ่ม … ลงตะกร้าแล้ว") would cover the button: while it is shown, `globals.css` moves the sonner toasts to
  `bottom: 6rem` (only below 1024 px). The button hides while a dialog is open.
- PC / iPad landscape (≥ 1024 px) is unchanged: cart on the right.

## CI: spec 64 failed on every main run

- `e2e/64-round3-switch-drawer-change-pickers.spec.ts:88` "bar height 1093: expected <76, received 113": the list-view
  bottom bar (`PosListLayout.tsx`) had 2 px to spare at 1093 locally; CI fonts render a little wider and one button
  wrapped to a second line.
- Fix: "ใบจัดของ" and "รูปบิล" in that bar show only their icon below `xl` (1280 px); the name stays in `aria-label`
  and the tooltip. Now 52 px to spare at 1093.

## Tests

- `frontend/src/lib/pos/category-bar.test.ts` (fit + search rule).
- `frontend/e2e/80-pos-touch-categories-cart.spec.ts`: one row at the 3 sizes, picker search / keys / tap,
  phone button from the bottom of the page, toast above the button, cart sheet and back, no sideways scroll.
- `frontend/e2e/75-camera-scan.spec.ts` (เช็คของ on a phone) now opens the cart with the floating button first: on a
  phone the เช็คของ button is in the cart, which is no longer at the bottom of the page.

No migration. Server update only, no desktop change.
