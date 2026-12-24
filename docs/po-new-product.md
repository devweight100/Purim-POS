# PO entry: add a new product without leaving the purchase order (owner 2026-12-24)

Owner request (Thai, quoted): "หน้าทำเอกสาร PO ตอนที่กำลังคีย์รายการสินค้า ทำให้สามารถเพิ่มสินค้าใหม่ในหน้านั้นได้เลยด้วย
ใช้หน้าต่างรายละเอียดสินค้าเดียวกับที่ใช้เพิ่มสินค้าปกติเมื่อสร้างแล้วกดบันทึกให้ถามว่าจะเพิ่มรายการสินค้านี้ลงในตารางเลยไหมด้วย"

See `docs/po-grid-entry.md` for the grid and `docs/product-form-bank-logos.md` for the product window.

## How it works
- **From the grid search** (Enter in a code / name cell opens it, as before): a bar under the results has
  **เพิ่มสินค้าใหม่ "…"** (Alt+N). When nothing is found the list says so and points at it.
- **From the header**: the **สินค้าใหม่** button next to สินค้าผู้จำหน่าย (icon only below 1280 px) opens an empty form for
  the empty row at the bottom.
- The window is the **same product window** as สินค้า > เพิ่มสินค้าใหม่ (`ProductFormDialog` + `useProductForm`), with
  every field, Enter / Ctrl+Enter to save, quick "new category / supplier".
- Prefilled: the typed text as the name, or as the barcode when it is only digits (6 or more); the PO's supplier on
  supplier row 1, so the new product is bound to that supplier.
- After **บันทึกสินค้า** it asks **"เพิ่มสินค้านี้ลงในตารางเลยไหม?"**:
  - **เพิ่มลงตาราง** (the focused button, Enter): the row the user was on gets the product (base unit, cost as the price,
    the usual default-price rule), the cursor goes to its quantity.
  - **ไม่เพิ่ม**: the product is created, the grid is unchanged, the cursor goes back to the row's code cell.
- ยกเลิก / Esc in the product window: nothing is created, back to the row.
- The PO's Ctrl+S / Ctrl+Enter does nothing while the product window is open (Ctrl+Enter there saves the product).
- Only users who may create products (MANAGE_INVENTORY, as on the products page) see the button and Alt+N.

## Code
- `purchase-orders/_components/PoNewProductDialog.tsx`: opens the product window (`newProductPrefill`), asks after
  saving, reads the new product (`GET /products/:id`) for the grid.
- `PoItemsGrid.tsx`: `newProduct` request (row + text), `newProductSignal` from the header; fills the row with `choose`.
- `GridProductSearchDialog.tsx`: optional `onCreateNew` (button + Alt+N); the quotation / order grids do not pass it.
- `useProductForm(host, setExpandedRows?, { onSaved })`: the host refresh hooks are optional now; `handleOpenAdd(prefill?)`.
- `ProductFormDialog`: `data-testid="product-form-dialog"`.

No server change, no migration (the product is created by the existing `POST /products`).

## Tests
Playwright `e2e/92-po-new-product.spec.ts`: search not found → Alt+N → prefilled name + supplier → Enter saves → asked →
เพิ่มลงตาราง → row filled, focus on quantity, PO saves; header button + ไม่เพิ่ม; a typed barcode goes to the barcode
field, Esc returns to the row; no sideways scroll at 1366 / 1920 / 1093.
