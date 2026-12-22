# Product colour / pattern options (ตัวเลือกสี / ลาย)

## Owner request (2026-12-21)

"สินค้าบางอย่างที่บาร์โค้ดเดียวกันแต่มีหลายสี หรือลาย ต้องให้มีตัวเลือก ซึ่งตัวเลือกนี้จะเอาไว้ให้เลือกในหน้าขายออนไลน์ และ
หน้าขายหน้าบ้าน พอเลือกแล้วให้แสดงลายหรือสีเป็นเหมือนโน๊ตพร้อมจำนวนแต่ละสีหรือลาย ถ้าไม่เลือกคือคละสีคละลาย"

One product = one barcode, one price and one stock, sold in several colours or patterns. The options are a
**note with counts** on the bill line. They are not separate products or stock.

## Rule (`shared/src/variant-picks.ts`, tests `shared/test/variant-picks.spec.ts`)

- `normalizeVariantOptions(raw)`: the product's list. It takes an array or a comma / newline string, trims, collapses
  spaces, drops repeats (case ignored) and empty names. At most 15 options (`VARIANT_OPTIONS_MAX`, owner 2026-12-22) of 40 characters each.
- `normalizeVariantPicks(raw, options, lineQty)`: a line's picks `[{ name, qty }]`. It keeps only the product's options,
  in the product's order, and adds up repeated names. Counts are whole numbers > 0, in the line's unit. The total never
  exceeds the line quantity; anything over is cut from the last options.
- What is not picked is mixed: `variantPicksNote` gives `แดง 2 · น้ำเงิน 1 · คละ 3`, or `คละสี/ลาย` when nothing
  is picked.
- The server always checks picks again against `product.variantOptions` and the line quantity
  (`backend/src/common/variant-picks.ts` `variantPicksOrNull`). A line with no picks stores `NULL`, which means mixed.

## Data (migration `20270101000000_product_variant_options`, additive)

- `products.variant_options TEXT[] DEFAULT '{}'`
- `order_items.variant_picks JSONB` (POS bills)
- `online_order_items.variant_picks JSONB` (LINE orders / back-office orders)
- Quotations store no picks: they are removed before saving.

## Back office: where to set it

หลังบ้าน → สินค้า → เปิดสินค้า (แก้ไข) → **"ตัวเลือกสี / ลาย"**, under the unit / ขนาด fields
(`components/products/form/VariantOptionsField.tsx`). It replaced the old single "สี" box, which was never saved.

- One small box per option (owner 2026-12-22: "ตัวเลือกให้ทำเป็นแบบช่องไม่ต้องใหญ่ กดเพิ่มช่องได้ พื้นๆก็ทำช่องทิ้งไว้ตั้ง
  5 ช่อง แล้วกดเพิ่มได้เรื่อยๆเต็มที่ 15 อัน"):
  - 5 boxes to start; "+ เพิ่มช่อง" adds one, up to 15 (the button then reads "ครบ 15 ช่องแล้ว");
  - Enter goes to the next box, and Enter in the last box adds one;
  - pasting `แดง, น้ำเงิน, เขียว` fills the next boxes;
  - × in a box clears it; "ใส่แล้ว n/15" counts the names;
  - empty boxes and repeats are not saved.
- Products saved before with more than 15 options keep them until edited; the next save keeps the first 15.
- With no options, the product sells as before: no button, no note.

## POS (หน้าขายหน้าบ้าน)

- Each line of a product with options shows a note `🎨 แดง 2 · คละ 1` (or `🎨 คละสี/ลาย`) and a **"สี/ลาย"** button.
  This is in both the touch and list layouts (`components/pos/VariantLineParts.tsx`).
- **Shift+F2** opens the dialog for the selected line (`components/pos/VariantPickDialog.tsx`):
  - One row per option with − / number / +.
  - Keys: ↑/↓ change the row, digits type the number (Thai keyboard digits too), +/− change it by one.
  - Enter saves, Esc closes. "ล้าง (คละทั้งหมด)" clears every count.
- Picking more than the line holds raises the line quantity. Lowering the quantity cuts the picks (from the last option).
- A product without options gives a toast saying where to set them.
- Lines with picks are not rolled into packs (`lib/cart-pricing.ts`). The picks stay on one base-unit line.
- The picks are sent with checkout and kept on the bill.
  - They print on the 80 mm receipt and the A4 receipt as `สี/ลาย: …`.
  - They also go on the picking slip, delivery note and bill picture.
  - Bill history shows them, and reopening a bill brings them back.

## LINE shop (หน้าขายออนไลน์)

- Order sheet: when the product has options and is in stock, "เลือกสี / ลาย (ไม่เลือก = คละสีคละลาย)" lists them with
  − / number / + (`components/shop/ShopVariantPicker.tsx`). The quantity is at least the total picked.
- Cart: each line shows the note. "เลือกสี / ลาย" opens the same picker in the line; "เสร็จ" closes it.
- The checkout sends the picks. The order page shows them.
- Staff: the online-order screen shows the note under the item. The picking slip and delivery note print it.
- "ไปขายที่ POS" carries the picks into the POS cart, where the cashier can still change them before paying.
- Staff edits of an order keep the picks they are sent; staff do not edit picks on the online-order screen.

## Updates

Server update only: backend, frontend and shared, with the migration run on update. No desktop change and no
reinstall on the counter PCs.

## Tests

- shared `variant-picks.spec.ts`; frontend vitest `cart-pricing.test.ts` (picks never rolled into packs).
- backend e2e `store-flow` "colour / pattern options …":
  - the product list and the public shop show the options;
  - a LINE order keeps only known options, fits each line's picks and merges lines;
  - staff edits keep the picks, and the picking slip and delivery note show them;
  - the POS handoff carries them, checkout checks them again, products without options store none,
    and quotations store none.
- Playwright `e2e/81-product-variant-options.spec.ts`:
  - the form boxes (5 to start, Enter, paste, เพิ่มช่อง up to 15, ×);
  - the POS dialog (Shift+F2 and the button), the line note and the receipt;
  - the toast for a product without options;
  - the LINE sheet and cart picker, the order page and the staff screen;
  - no sideways scroll at 1366×768, 1920×1080 and 1093×614.
