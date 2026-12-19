# Receiving more than the PO (รับสินค้าเกินใบสั่งซื้อ)

## Owner bug (2026-12-19)

Receiving more than a PO line still expected left a yellow bar at the top of every back-office page for good:
"ใบรับสินค้ารอฐานข้อมูล: <PO id> — ต้องเปิดใบสั่งซื้อเพื่อตรวจสอบและแก้ไข รายการรับไม่อยู่ในใบสั่งซื้อหรือจำนวนรับเกินยอดคงเหลือ".

Root causes:
1. The receive screen sent the over quantity without asking; the server refused it (400) — correct, nothing was saved.
2. `frontend/src/lib/purchase-receipt-sync.ts` kept every refused receipt in `localStorage`
   (`purim-pending-po-receipt:<poId>`, `failed: true`), and the status bar (`ClientDbSync`) showed it with no way to
   clear it. Only receipts whose result is UNKNOWN (network dropped) need to be kept: their idempotency key makes the
   retry safe. A refused one changed nothing in the database.

## Behaviour now

- The receive form shows "เกินใบสั่งซื้อ +N" under a quantity above what the line still expects.
- "ยืนยันรับสินค้าและปรับสต็อกเข้าคลัง" with any such line opens **"รับสินค้าเกินจำนวนในใบสั่งซื้อ"**: the lines, ordered,
  received in total and the extra, and the choice "ต้องการแก้ใบสั่งซื้อไหม" (↑/↓ choose, Enter confirms, Esc / "ย้อนกลับไปแก้ไขจำนวน" returns):
  - **คงใบสั่งซื้อเดิม (ยอดเงินไม่เปลี่ยน)** — default (the owner's message ended at "ถ้าให้คงไว้"; this is the reading
    that changes no money). All goods go into stock (stock batch at the line's cost per unit). The PO line quantity and
    the PO amount stay; `receivedQty` is above `quantity` (the over-receipt is kept on the line) and an audit log
    `PO_OVER_RECEIVE` records the lines and the extra. The amount owed stays the PO amount (`payableNow` is capped by
    `remainingPayable`).
  - **แก้ใบสั่งซื้อให้ตรงกับที่รับจริง** — the over lines' quantity becomes what arrived, the bill is re-priced with the
    same discounts and VAT (`priceBill`, bill discount capped), `remainingPayable` grows by the difference of the total
    (also after a payment; a PAID PO becomes PARTIALLY_PAID).
- Then, as before, lines below the order ask how to close the PO (`PoUnderReceiveDialog`). With "ปรับยอด PO & ปิดเอกสาร"
  and KEEP_PO, an over line stays at the ordered quantity.
- The server (`PurchaseOrdersService.receive`) needs `overReceive: 'ADJUST_PO' | 'KEEP_PO'` for any over line, else
  400 "จำนวนรับเกินใบสั่งซื้อ: <name> เกิน N — กรุณาเลือก…"; the choice is part of the receipt fingerprint
  (same `clientReceiptId` = same result). Rule in `shared/src/po-receive.ts` (screen and server).
- A refused receipt is never stored; refused rows left by older versions (and unreadable rows) are removed when a page
  loads (`refreshReceiptSyncStatus` → `dropRejectedReceipts`). A stuck row such as
  `d15af356-016d-46f7-b6ac-3df23d07dad8` disappears by itself on that PC after the server update (nothing to do there).
- The receive dialogs' footers no longer hang 24 px below the dialog (the shared `DialogFooter` has `-mx-6 -mb-6` for
  padded dialogs; these have `p-0`): the confirm button was off-screen on 1093×614.

## Tests

- `shared/test/po-receive.spec.ts` (jest + vitest): extra quantity, lines, PO quantity per choice.
- `frontend/src/lib/purchase-receipt-sync.test.ts`: refused receipt not kept; unknown result keeps its key; old refused rows removed on load.
- Backend e2e (`store-flow`): no choice = 400 and nothing changes; invalid choice = 400; KEEP_PO (amount, stock 12,
  same key replay, audit log, payable 50 / 51 refused); ADJUST_PO after a partial payment (total 100, owed 80, PARTIALLY_PAID, then paid in full).
- Playwright `79-po-over-receive.spec.ts`: hint, dialog, keyboard, no horizontal scroll, buttons inside the window at
  the 3 sizes, keep / change / back, stuck row removed.

## Not done

- No migration (the over-receipt is `receivedQty > quantity` + the audit log).
- Reports' "ordered not received" already ignore over lines (`max(0, quantity - receivedQty)`).
