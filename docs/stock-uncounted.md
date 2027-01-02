# ยังไม่ได้นับ: products whose stock was not counted yet (2027-01-02)

> The stock of most products was typed as 999 so they could be sold before the real count; "นับจริงแล้วจะมาปรับ".
> Owner's choice: a flag "ยังไม่ได้นับ" instead of 999; (1) the 999 products are marked with a button after seeing the
> list; (2) the first count replaces the old figure and is not a gain or loss.

## Data

`products.stock_uncounted` (migration `20270110000000_stock_uncounted`, default false).

## Rules

- **Selling:** an uncounted product sells without the stock check. There is no STOCK_SHORT manager PIN on the server
  (`stockShortReasons`) and no warning on the POS (`cartStockShorts`), also when it is part of a set. Its stock still
  goes down with each sale, as before.
- **Value and alerts:** it is not counted in:
  - the stock value (`/products/page` stats, reports › inventory) or its low / dead-stock counts;
  - the low-stock list of `/inventory/low-stock`;
  - the `low` / `reorder` filters of `/products/page`;
  - "ถึงจุดสั่งซื้อ" in the supplier products report and the PO window (they show a "ยังไม่ได้นับ" chip instead).
- **First count:** a SET (ตรวจนับ, the product form's stock, the count of a disabled product) on an uncounted product:
  - is the opening stock, movement `OPENING` (audit `STOCK_OPENING`, stock card "ยอดตั้งต้น (นับครั้งแรก)");
  - does not enter the P&L stock write-off, which counts `STOCK_ADJUST_SUB` only;
  - clears the flag. The counts after it are normal adjustments.
- **ADD / SUB, PO receipts:** unchanged; the flag stays.
- **Disabling:** an uncounted product is set to 0 through the same opening movement (docs/product-disable-zero-stock.md),
  so this is not a write-off either.

## Marking the 999 products

- **Where:** สินค้า › stock filter "ยังไม่ได้นับ" › "เปลี่ยนสินค้าสต็อก 999 เป็นยังไม่ได้นับ...".
- **Which products:** those in use, counted, not bundles or services, with stock at least 999 (`GET
  /products/uncounted-candidates?min=`). The minimum can be changed in the window, e.g. for 999 products that were
  already sold from.
- **Confirming:** every product is ticked; untick the ones that really hold that much, then confirm (`POST
  /products/mark-uncounted`, up to 5000 at a time, audit `PRODUCT_MARK_UNCOUNTED`).
- **History:** nothing moves on their stock card when they are marked.
- **Finding them:** the same filter lists the products to count; each row shows the "ยังไม่ได้นับ" chip.

MANAGE_INVENTORY for both endpoints.

## Tests

- Backend e2e store-flow "ยังไม่ได้นับ": candidates / marking / permissions; sold 1000 over the stock without a PIN;
  value and low lists; first count = STOCK_OPENING with no write-off, flag cleared, next count normal; disabling an
  uncounted product is not a write-off.
- Vitest `stock-short.test.ts`: never short.
- Playwright `107-stock-uncounted`: the window (3 sizes), untick, mark, chip, first count on the stock card.
