# Disabling a product: stock to 0, not listed any more (2027-01-02)

> "เวลากดปิดใช้งานสินค้า ให้ปรับสินค้าที่ถูกปรับเป็น 0 เสมอ ทันที ... ไม่ต้องการให้มีค้างอยู่ในปิดใช้งานเพราะมันสับสน"
> then: "ไม่ต้องลบจริง ประวัติไม่ต้องเปลี่ยนแปลง แค่เมื่อกดปิดใช้งาน ให้ปรับสต็อกเป็น 0 ทันที และไม่ต้องแสดงสินค้านั้นใน
> รายการสินค้าและในสต็อกการ์ด"

## Server (`ProductsService.setActive`, `update`)

- Disabling sets the stock to 0 at once:
  - applies to ⋯ ปิดการใช้งาน, the bulk bar, "ปิดการใช้งานแทน" and a PATCH with `isActive: false`;
  - done in the same transaction, through the audited adjustment (`InventoryService.adjustStock` SET 0);
  - the stock card row reads "ปิดใช้งานสินค้า" (`STOCK_ADJUST_SUB` for stock above 0, `STOCK_ADJUST_ADD` for negative stock);
  - the written-off value counts as a normal stock write-off.
- Bundles hold no stock of their own and services none: they are not adjusted.
- `POST /products/set-active` answers `zeroed` (how many products were set to 0).
- Nothing is deleted:
  - bills, documents, the stock card history and reports keep the product;
  - enabling again does not bring the stock back (a count does).
- `/products/page` stats respect `status=active`: the inventory page cards count products in use only.

## Back office

- รายการสินค้า (`/products`) lists products in use only:
  - the status filter (ใช้งาน / ปิดใช้งาน / ทั้งหมด) was removed;
  - "จากทั้งหมด N" counts products in use.
- คลังสินค้า & สต็อก (`/inventory`) asks for `status=active` (list, cards, reorder list). The stock card picker already
  left disabled products out.
- The confirm text (`DISABLE_EXPLAINED`) says the stock becomes 0.
- Product export still offers "ปิดใช้งาน" for a file of them.

## Tests

- Backend e2e store-flow "disable hides a product…": `zeroed: 1`, stock 0, the audit row with reason ปิดใช้งานสินค้า.
- Playwright:
  - `24-product-delete`: disabled = not listed, no status filter, stock 0, not on the inventory page.
  - `28-style-pass`: the ⋯ menu and the bulk bar offer ปิดการใช้งาน; the disabled product is not listed.
