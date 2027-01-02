# Products by supplier: report + the PO window (2027-01-02)

> "เพิ่มรายงานสินค้าตามผู้จำหน่าย และตอนทำ PO ให้ดูสินค้าทั้งหมดของผู้จำหน่ายนั้นได้ เพื่อดูว่าต้องสั่งอะไรบ้าง
> แม้ยังไม่ถึงเกณฑ์เตือนจำนวนต่ำ"

## Data (`GET /reports/supplier-products?supplierId=`, `backend/src/reports/supplier-products.ts`)

VIEW_REPORTS or MANAGE_PURCHASES. Every **active** product (not bundles / services) that is
- bound to the supplier on the product (`product_suppliers`), or
- on a PO of the supplier that is not cancelled (chip "เคยสั่งซื้อ": not bound yet).

Per product:
- stock;
- จุดสั่งซื้อ = the product's low-stock level, else the shop's (settings);
- `low` = stock ≤ that level;
- sold in the last 30 days (base units, bills not voided / refunded);
- ค้างรับ = ordered from this supplier and not received (open POs, base units);
- the last purchase from this supplier: date, PO no., quantity and unit, cost (for cost viewers only);
- the supplier's own code.

Low ones first, then by name. Counts `all` / `low`.

## Report page: รายงาน › สินค้าตามผู้จำหน่าย (`/reports/suppliers`)

- Pick a supplier (kept in the address: `?supplier=<id>`).
- Filter: ทั้งหมด (n) / ถึงจุดสั่งซื้อ (n). Search by name, SKU or the supplier's code.
- Low rows are tinted with a chip. Excel / CSV of what is shown.
- Permissions: (VIEW_REPORTS or MANAGE_PURCHASES) and a supplier-list permission (`lib/permissions.ts`).

## PO: ⋯ "สินค้าผู้จำหน่าย" window (`PoSupplierCatalogDialog.tsx`)

The window that listed only the bound products now uses the same data:
- every product of the supplier, low ones first;
- ทั้งหมด / ถึงจุดสั่งซื้อ filter;
- per row: stock with จุดสั่งซื้อ, ขาย 30 วัน, ค้างรับ, last purchase;
- the +1 unit buttons add any of them to the grid, including products still above their level.

If the report cannot load, the window shows the bound products as before.

## Tests

- Backend e2e store-flow "products by supplier": bound / bought / inactive / another supplier's / cancelled PO,
  levels, sold, on order, last purchase, permission, 400 / 404.
- Playwright `106-supplier-products-report`: report, filter, search, 3 sizes; PO window rows, filter, +1 adds to the
  grid.
