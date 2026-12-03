# Claim stock: one supplier rule + defective stock adjustments (2026-12-03)

Page: `/claim-inventory` (สต๊อกของเคลม / สต๊อกของเสีย).

Owner's request:
- Every row on this page showed "ไม่ระบุผู้จำหน่าย". Fix it.
- Let the user adjust the defective stock the same way as the normal stock: ปรับเพิ่ม / ปรับลด / ตั้งยอดตามตรวจนับจริง.

## 1. Bug: every row showed "ไม่ระบุผู้จำหน่าย"

### Root cause

1. **The POS sent a fake supplier.** A claim made at the POS resolved its supplier on the device, in `resolveProductSupplierAndCost` (`frontend/src/lib/supplier-return-service.ts`). That code runs when no suppliers are loaded on the POS.
   - With no supplier found, it sent `supplierId: 'UNKNOWN'` and the name "ไม่ระบุผู้จำหน่าย".
   - Otherwise it often sent the first supplier of the list (`suppliers[0]` / `DEFAULT_SUPPLIERS[0]`).
2. **The server stored it as-is.** `ClaimsService.createClaim` copied `dto.supplierId` / `dto.supplierName` into the claim's `CLAIM_META` audit log. That log feeds `claim_facts` → `claim_records`.
3. **The claim's own value won.** The claim screens (`ClaimScreensService.enrichedSql`) used the claim's own `supplier_id` whenever it was not NULL. So the string `'UNKNOWN'` beat the product's real supplier.
4. **A wrong last fallback.** The fallback chain ended in "the first active supplier". A claim could therefore be put under a supplier that has nothing to do with the product (the seeded "บริษัท เบฟเวอเรจ พลัส จำกัด").

I reproduced it on a copy of shop-like data: all 11 POS claims had `supplier_id = 'UNKNOWN'`, and the page showed "ไม่ระบุผู้จำหน่าย" for every product, although every product has a supplier entry.

### Fix: one rule, in one place (`backend/src/claims/claim-supplier.ts`)

1. The row's own supplier, but only when it is the id of a real supplier row. `'UNKNOWN'`, `''`, and a deleted or made-up id do not count.
2. Else the product's supplier entries (`product_suppliers`, which also hold the per-supplier barcodes), in this order:
   - active supplier first;
   - then the preferred entry;
   - then an entry that has supplier barcodes;
   - then the oldest entry.
3. Else the supplier of the newest purchase order that contains the product and is not cancelled (active suppliers first).
4. Else `UNKNOWN` / "ไม่ระบุผู้จำหน่าย". There is **no** "first supplier" fallback anywhere.

The rule exists in two forms:
- **SQL:** `productSupplierCte`, plus `RESOLVED_SUPPLIER_ID` / `RESOLVED_SUPPLIER_NAME` used with a `LEFT JOIN suppliers own`.
- **Batch helper:** `resolveSuppliers` / `resolveProductSupplier`, which run the same SQL.

It is used by:
- **Claim creation** (`createClaim`): the supplier comes from the server. The client's `supplierId` / `supplierName` are ignored. When no supplier is found, none is stored, so a supplier added to the product later shows up automatically.
- **GET /claims, the claims list and claim details** (`withResolvedSuppliers`): these feed the claims page and the **purchases report** (`calculatePurchasesAndClaimsReport` reads `getAllClaims`).
- **The claim-stock page**: products, suppliers, stats, records and the per-product claims modal (`enrichedSql`).
- **Supplier-return eligibility**: returnable summary and groups (also `enrichedSql`).

Inactive suppliers stay as a fallback (step 2/3 sort active first) so a product whose only supplier was deactivated still names it instead of "unknown".

### Old claims: resolved when read (no data rewrite)

Old claims stored with `UNKNOWN`, `''` or an id that no longer exists are **not rewritten**. They are resolved at read time, because:
- the rule depends on data that changes (supplier entries, new POs, a supplier deleted); a stored copy would go stale again, while a read-time rule is always current;
- no migration touches live claim rows, so nothing is lost and nothing needs to be rolled back;
- the cost is one LATERAL lookup per distinct product. The new index `purchase_order_items(product_id)` keeps step 3 cheap.

A user who wants a different supplier for a row sets it explicitly (section 3). That writes a real supplier id, so step 1 applies from then on.

### Frontend

- `processClaim` (`frontend/src/lib/claim-service.ts`) no longer sends `supplierId` / `supplierName`.
- `resolveProductSupplierAndCost` became `resolveProductClaimCost`, which only returns the claim cost.

## 2. Defective stock adjustments (ปรับสต๊อกของเสีย)

### Data model (migration `20261217000000_claim_stock_adjustments`, additive)

- **Table `claim_stock_adjustments`:** one row per adjustment.
  - Number `adjust_number`, format `DA` + YYMM-NNNN (`DOC_PREFIX.DEFECT_ADJUST`).
  - `product_id`, `supplier_id` (nullable = no supplier).
  - `kind` (ADD / SUB / SET).
  - Quantities in base units: a **signed** `quantity` (the change), `previous_quantity` and `new_quantity`.
  - The entered quantity with its `unit_name` and `unit_factor`, and `unit_cost`.
  - `reason`, `deducted_from_stock`, `return_doc_id`, and the user and time.
- **View `claim_stock_adjustment_records`:** has the same columns as `claim_records`. `ClaimScreensService` unions it into the claim-stock page and into supplier-return eligibility, so an adjustment counts wherever defective stock counts.

**Why a separate table and not fake claims:**
- A claim carries a customer, a bill and a refund. A stock correction has none of these.
- Adding fake claims would distort the claims list, claim counts and the claims report.

**Stock definition.** The defective stock of a product + supplier is: its in-stock claims + its adjustments that are not yet on a return note.

**Never below zero.** A decrease is checked against exactly that number (`ClaimScreensService.inStockBySupplier`):
- inside the transaction;
- after taking a per-product advisory lock, so two cashiers cannot both pass the check.

**The rule itself** is in `shared/src/claim-stock.ts` (`claimStockAdjust`). The server uses it, and so does the dialog's preview.

### Behaviour

**Types**
- **ADD** adds `+qty`.
- **SUB** adds `-qty`. It is refused when the result would be below 0, with the message "สต๊อกของเสียไม่พอให้ปรับลด (คงเหลือ X ชิ้น ต้องการลด Y)".
- **SET** stores the difference to the counted quantity (the count is ≥ 0).

**Quantity:** entered in any of the product's units and stored in base units. The unit factor must be one of the product's pack factors.

**Reason:** required (at most 300 characters).
- Preset reasons are in `CLAIM_STOCK_REASONS`.
- "อื่นๆ (พิมพ์เหตุผลเอง)" lets the user type one.

**Supplier:** the user can pick any supplier. By default it is the product's resolved supplier.

**ADD with "หักจากสต๊อกสินค้าปกติ":**
- In the same transaction it calls `InventoryService.adjustStock({ type: 'SUB' })`, the normal SUB adjustment:
  - takes the stock out with FIFO;
  - is refused when the normal stock is not enough;
  - writes the stock movement with `referenceType: 'CLAIM_STOCK'` and the DA number;
  - writes the `STOCK_ADJUST_SUB` audit.
- The adjustment's unit cost is the FIFO cost that was taken out.
- Unchecked: only the defective stock changes. The unit cost is the product's cost price.

**Permission:** `MANAGE_INVENTORY`, the same as `POST /inventory/adjust`, checked on the server.
- A cashier with only `MANAGE_CLAIMS` / `POS_SELL` gets 403.
- The page hides the adjust buttons from such users.

**Audit:** every adjustment writes `CLAIM_STOCK_ADJUST` (entity `ClaimStockAdjustment`) with the details.

**History:** tab "ประวัติปรับสต๊อก" (`GET /claims/claim-stock/adjustments`, newest first, paged, searchable). It shows the number, date, user, product, supplier, type, quantity (before ➔ after), reason, whether the stock was taken from normal stock, and the return note.

### Where adjustments count

- **Claim-stock page:**
  - products: quantity, cost value and "ปรับสต๊อก N ครั้ง";
  - suppliers and stats: counted only while the product + supplier net is above 0;
  - the per-product modal lists the DA rows;
  - the records tab stays customer claims only.
- **Supplier returns:**
  - Eligibility includes the DA numbers with the product's claims, using the net quantity.
  - Putting them on a return note sets `return_doc_id` on the adjustment (`upsertClaimMetaForReturn` falls back to `claim_stock_adjustments`).
  - Cancelling or editing the note releases them again, with the same relink/unlink path as claims.
- **Reports:**
  - The P&L stock write-off already counts `STOCK_ADJUST_SUB`. An ADD with deduct therefore shows as a write-off, exactly like a normal SUB adjustment.
  - The purchases report "ของเคลม" columns stay **customer claims only**, now under the resolved supplier. Adjustments are stock corrections, not claims, so they are not added there. The e2e parity tests compare the report with GET /claims rows and stay green.

## 3. Change the supplier of a row (เปลี่ยนผู้จำหน่าย)

- **Action:** a row action on the products tab opens a dialog with a searchable select (`SearchableSelect`): type to filter, ↑/↓, Enter picks, Enter again confirms, Esc closes.
- **Endpoint:** `PATCH /claims/claim-stock/supplier { productId, sku, fromSupplierId, supplierId }`, permission `MANAGE_CLAIMS` or `MANAGE_INVENTORY`.
- **What moves:** every claim and adjustment of that product + resolved supplier that is not yet on a return note.
  - Claims: the supplier is merged into the newest `CLAIM_META` log, because later claim edits and supplier returns read the newest log, plus `customer_claims.supplier_id`.
  - Adjustments: `supplier_id` is updated.
- **Audit:** `CLAIM_STOCK_SUPPLIER`.

## 4. UI (keyboard first)

**Adjust dialog** (`components/claims/ClaimStockAdjustDialog.tsx`):
- Focus starts on the type radios; ←/→ change the type.
- Enter moves through supplier → quantity → unit → reason → free text → the "deduct" checkbox. Enter on the last field confirms. Ctrl+Enter confirms from anywhere. Esc closes.
- A live preview shows "current ➔ after" with the below-zero error. The confirm button stays disabled while the form is not valid.
- Opened from a row, the product and supplier are preset. Opened from the header button, the product is chosen with a searchable select.

**Row actions:** "ปรับสต๊อก" and "เปลี่ยนผู้จำหน่าย" are icon buttons with Thai `aria-label` and `title`. In a narrow table (container under 1000 px) the four row actions form a 2×2 grid, so there is no sideways scroll at 1093×614.

**Layout:** no horizontal scroll at 1366×768, 1920×1080 or 1093×614, and the dialog passes the 8 px / 16 px spacing check (`e2e/55-claim-stock-adjust.spec.ts`).

**Endpoint used by the dialog:** `GET /claims/claim-stock/current?productId` returns the resolved supplier and the defective stock per supplier.

## 5. Not done / open points

- Existing claim rows were not rewritten; they are resolved at read time (by design, see above).
- Adjustments are not shown in the claims page (`/claims`) or the claims report. They are stock corrections and only appear on the claim-stock page, in supplier returns and in their own history.
- An adjustment cannot be deleted or edited. Correct it with another adjustment (SET to the counted number). This matches the normal stock adjustment.
- The "deduct from normal stock" option exists for ADD only (as asked). The reverse — moving defective stock back into normal stock — is not implemented. Use SUB with the reason "ซ่อมแล้วนำกลับไปขาย" plus a normal ADD adjustment.
- No `desktop/` change. The POS just stops sending a supplier on claims; old POS builds that still send one are ignored by the server.
