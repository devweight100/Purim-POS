# Supplier bills (เจ้าหนี้): bill lines, supplier document number / date, blurry dialogs (2026-12-26)

Owner: "สินค้าไม่ขึ้นชื่อ ราคาทุนก็ไม่ขึ้น / รับของครบก็ไม่ต้องเขียนจำนวนประกบ ... อันไหนไม่ปกติให้เขียนด้วยจำนวนจริงสีแดง แล้วขีดฆ่าเลขเก่า /
ตารางหน้าเจ้าหนี้เพิ่มเลขที่เอกสารผู้จำหน่ายและวันที่บิลของผู้จำหน่าย / บางหน้าตัวหนังสือเหมือนเบลอ".

## Root causes
- The bill dialog read `productName` / `sku` / `unitPrice` / `receivedQuantity`; the server sends `product`, `docName`,
  `unitCost`, `receivedQty`. So names and costs were blank and every line looked fully received.
- The "วันที่ในบิลผู้จำหน่าย" field of the receive dialog was never sent or stored.
- The supplier number could not be corrected on a fully received PO (`update` refused it).
- Blur: dialogs were centred with `translate(-50%)`, which lands on half pixels (e.g. y = 40.92) when the size is odd.
  The desktop client draws without the graphics card by default, so this and `backdrop-filter` blur show / cost more.

## Behaviour
- Lines: name for the PO's name mode (`PoLineName`), SKU, one quantity column. Received differently from ordered:
  ordered quantity and line total struck through, real ones in red (total = received x `grossPerUnit`).
- Bills table: เลขที่เอกสารผู้จำหน่าย and วันที่บิลผู้จำหน่าย columns.
- New column `purchase_orders.supplier_invoice_date` (migration `20270106000000_po_supplier_invoice_date`, NULL for
  old bills). Typed at receiving (now starts empty, not today) or later from the bill's "⋯" menu. Number and date can
  be edited on any PO that is not cancelled.
- Dialogs are centred with `inset-0 m-auto h-fit`; overlays dim without blurring. No graphics card is needed and no
  desktop client update. Not verified on the shop's POS PC.

Test: `frontend/e2e/93-payable-bill-details.spec.ts`.

## 2026-12-27
Owner: bill window almost full screen (16 px margin, compact head so more lines show); bills table with a shorter
paid bar and smaller text.
