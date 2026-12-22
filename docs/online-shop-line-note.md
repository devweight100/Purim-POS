# LINE shop: customer note per item

Owner 2026-12-22:

> หน้าเว็บในไลน์ต้องมีให้ใส่โน๊ตได้เวลาเลือกสินค้าแต่ละรายการ

## Behaviour

- **Order sheet** (product → "เพิ่มลงตะกร้า"): a box "โน้ตถึงร้าน (ถ้ามี เช่น ขอสีเข้ม, ตัดยาว 2 เมตร)" under the
  quantity and the colour / pattern picker.
- **Cart:** every item has the same box and can be changed there. The note is kept on the phone with the cart.
- Adding the same item again (same product and unit) keeps both notes, each one once, joined with " / ".
- Note rules:
  - one line of text;
  - spaces are collapsed;
  - at most 120 characters (`ONLINE_LIMITS.lineNoteMax`);
  - empty = no note.
- **Where the note shows:**
  - the customer's order page: "📝 …" under the item;
  - the staff order screen: an amber "📝 โน้ตลูกค้า: …" under the item;
  - the picking slip and the delivery note: "หมายเหตุ: …" on the line, after any "สี/ลาย: …".
- Staff edits of the order keep the note.
- **"ไปขายที่ POS":** POS bill lines have no per-line note, so the notes are added to the bill note as
  "ชื่อสินค้า: โน้ต". This bill note prints on the receipt.
- Quotations and back-office orders take no customer note.

## Code

- `shared/src/online-shop.ts`: `cleanLineNote`, `mergeLineNotes`, `ONLINE_LIMITS.lineNoteMax`; tests in
  `shared/test/online-shop.spec.ts`.
- DB: `online_order_items.note TEXT NULL`. Migration `20270102000000_online_order_line_note` is additive: old lines
  stay NULL.
- `backend/src/online-shop/online-shop.service.ts`:
  - `priceLines` reads `items[].note` and merges the notes of merged lines;
  - order answers return `note`;
  - `slipNote` adds it to the slip and the delivery note;
  - the POS handoff puts it in the bill note.
- Frontend:
  - `components/shop/ShopLineNoteField.tsx`;
  - `lib/shop/shop-store.ts` (`CartLine.note`, `setNote`, `add(…, note)`);
  - `components/shop/ProductSheet.tsx`;
  - `app/shop/cart/page.tsx`, `app/shop/checkout/page.tsx`, `app/shop/orders/[id]/page.tsx`;
  - `components/online-orders/OnlineOrderDetail.tsx`.

Needs a server update; the migration runs by itself on update. No desktop change.

## Tests

- backend e2e `store-flow.e2e-spec.ts`: "customer note on a LINE order line …".
- vitest `src/lib/__tests__/shop-line-note.test.ts`.
- Playwright `e2e/87-shop-line-note.spec.ts`:
  - order sheet → cart edit → reload → order page;
  - staff screen at 3 window sizes;
  - picking slip.
