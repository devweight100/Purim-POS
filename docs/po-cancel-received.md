# Cancel a received PO

Owner 2026-12-29: "ทำยกเลิก PO ด้วย". This answers the offer to let a received PO be cancelled, with its stock taken
out and its debt removed.

Before, `POST /purchase-orders/:id/cancel` refused any PO with goods received or money paid. The only way out was
"คืนสินค้าให้บริษัท" (a supplier return / credit note).

## What cancel does now

`PurchaseOrdersService.cancel(id, reason, userName)`, in one transaction:

1. **Nothing received:** only the status changes, as before.
2. **Received (part or all):** for each product, the stock this PO brought in is taken out again. That is the sum of
   `quantityReceived` of the PO's own `StockBatch` rows, in base units. A bundle was received as its parts, so the
   parts go out.
   - Its own batches are used first, then the oldest (FIFO).
   - Each product gets a stock-card line of its own type, `STOCK_OUT_PO_CANCEL` (chip "ยกเลิก PO"), with
     `referenceType: 'PO'` and the reason "ยกเลิกใบสั่งซื้อ … (ตัดสต็อกที่รับเข้าออก)". It is not a write-off: the P&L
     write-offs count only `STOCK_ADJUST_SUB`.
   - One `PO_CANCEL_RECEIVED` audit line is written for the PO.
3. The PO becomes `CANCELLED` with `remainingPayable = 0`, and the note "ยกเลิก: <reason>" is added.
   - The payables list only shows live statuses, so the bill leaves the payables.
   - Reports skip CANCELLED POs.
   - The lines keep their `receivedQty` as history.
4. The status change is conditional on the status that was read. A receipt made at the same moment makes the cancel
   fail with "สถานะใบสั่งซื้อเพิ่งเปลี่ยน กรุณาลองใหม่".

## Refused (nothing changes)

- **Money on it:** `paidAmount > 0`, an ACTIVE payment voucher line, or a payment status other than UNPAID.
  - Message: "…มีการชำระเงินแล้ว ยกเลิกไม่ได้ — ย้อนสถานะการชำระเงินที่หน้าเจ้าหนี้ก่อน".
- **Sold since:** the stock left is less than what the PO brought in. Stock is never clamped and never goes negative.
  - Message: names the product and tells the user to use "คืนสินค้าให้บริษัท" instead.
- **Permission:** `MANAGE_PURCHASES` is required, as before. A cashier gets 403.

## Screens

- **PO window:** "ยกเลิกใบสั่งซื้อ" (`po-cancel`) is shown for any PO that is not cancelled. The list row's cancel icon
  and the status dialog's "ยกเลิก" option work the same way.
- **Received PO:** the cancel dialog shows an amber box (`po-cancel-received-warning`). It says the received stock is
  taken out and the debt removed, and says what to do when the PO was paid or its goods were sold.
- **Errors:** a refusal shows the server's reason in the toast.

## Tests

- **Backend** (store-flow, "cancel a received PO…"):
  - received 5 on top of stock 3 gives 8; cancel brings it back to 3 and removes the payable; a second cancel is a
    no-op; a cashier gets 403;
  - a partly paid PO is refused;
  - a PO whose goods were sold (stock set below what it brought in) is refused and stays COMPLETED.
- **Playwright 100:** a received PO is cancelled from its window. The warning shows, the stock goes back, the status is
  CANCELLED, and the PO is not in the payables.

## Layout fix found by the tests

The stock card's "ประเภท" chip was one line, so long labels ("คืนสต็อก (ยกเลิกบิล)") with this round's data made the
movements table 15 px too wide at 1093×614 (Playwright 39). The chip now wraps below `xl` (`inventory/page.tsx`
`getMovementBadge`).
