# POS slowness report (2026-12-24), stock card load, product photos

## Owner request (2026-12-24)

"แคชเชียร์หน่วงตั้งแต่เมื่อวานนะ ช้าหมดเลย ลิ้นชักเด้งช้า สแกนบาร์โค้ดก็ช้า พืมพ์ก็ช้าหน่วงๆ / อีกเรื่อง ประวัติสต๊อกการ์ดตอนนี้เป็นการโหลดมาไว้ที่เครื่องทั้งหมดเลยหรอ จะทำให้เครื่องช้าโดยไม่จำเป็นไหม ตัวเลขที่วงเล็บหลังประวัติสต๊อกกสร์ดก็ไม่ต้องแสดง / รูปที่อัปโหลดขึ้นโปรแกรมเป็นสาเหตุที่ทำให้แคชเชียร์ช้าหรือเปล่า"

## What was checked (v1.5.34 → v1.5.37)

How the three slow actions work on the POS:

- **Scan**: looked up in the POS's own product list in the browser (`use-pos-scanner.ts`). No server call per scan.
  `GET /products/barcode/:code` exists but no screen calls it.
- **Drawer**: opened by the desktop app (`desktop/kick-drawer.*`) right after the server has saved the bill
  (`PaymentModal` → `kickDrawerForCashIn`). A slow server answer delays the drawer.
- **Print**: also after the bill is saved; the desktop app prints locally.
- `desktop/` did not change between v1.5.34 and v1.5.37.

Changes in v1.5.35–v1.5.37 that run on the sales screen:

- the customer display LINE QR (`line-qr-store`, `publisher.lineQrOf`): only does work while a QR is shown;
- the claim-over-quota check at payment: only for claim lines;
- the transfer window layout: CSS only.

None of these runs a loop, a poll, or a large download. The POS catalogue sync never carried photo data
(`catalogRows`: photo id / name / cover only).

**Conclusion.** Scanning is local, and it got slow together with the drawer and printing. That points to the
machine or its Windows / browser (CPU, memory, disk, antivirus, updates), or to the server PC if it is also slow.
The program changes do not explain it. This needs checking on the shop's PCs (Task Manager on the cashier PC and the
server PC; whether the server moved to a new PC on 12-23).

## Fixes made anyway (server waste found while checking)

1. **Product answers no longer carry photo data.** `productInclude` read every photo's full data URL (up to ~1 MB each,
   plus the thumbnail) for:
   - `GET /products/:id` (opening a product, the PO "สินค้าใหม่" add, a stock card deep link),
   - `GET /products/barcode/:code`,
   - create and save of a product.

   Now it reads only id / name / cover / order, and adds `url` / `thumbUrl` (`/api/product-images/:id`), like the POS
   catalogue already does. The product form shows photos through these URLs. A save that sends a photo back by id
   keeps its data (unchanged).
2. **Stock card (ประวัติสต็อกการ์ด).**
   - It was already paged on the server (20 rows a page by default, never the whole history). But it was read as soon
     as the inventory page opened. Now it is read only when its tab is opened.
   - The tab no longer shows "(N)".
   - The second count of every movement, made on each filtered page, is now made only when `allCount=1` is asked
     (`meta.allCount` is null otherwise when filtered).
   - New partial index `audit_logs_stock_created_at_idx` (`created_at DESC, id DESC WHERE left(action, 6) = 'STOCK_'`,
     migration `20270105000000_stock_movement_index`). The stock card's newest-first page and count no longer read the
     whole audit log, which grows with every sale line.

## Photos and the cashier

Photos are stored as resized JPEG (editor output too) and are served by URL with long caching. On the POS they appear
only as small pictures and on the iPad customer display, which loads them itself. They do not slow scanning or
payment. The only place they made answers heavy was fix 1, which is outside the sales screen.

## Update notes

- Server update with one additive migration (index only). No desktop change.

## Tests

- Backend e2e `store-flow.e2e-spec.ts`:
  - product answers carry no `dataUrl`; the photo bytes are checked through `GET /product-images/:id` (full / thumb);
  - movements page `allCount` is null when filtered unless `allCount=1`.
- Playwright `28-style-pass.spec.ts`: the tab text is exactly "ประวัติสต็อกการ์ด", no `/inventory/movements/page`
  request before the tab is opened, then the list pages on the server.
