# POS: no selling beyond the stock without a manager PIN

## Owner request (2026-12-27)

"ตอนนี้สินค้าถ้าเหลือ 1 ชิ้น แต่สามารถขายมากกว่า 1 ชิ้นได้ ทำให้สต๊อกติดลบ"

Asked how strict: block, block with a manager PIN, or warn only. Answer: "ข้อ 1 ใส่ PIN ได้" (block, a manager PIN
allows it).

This replaces the earlier decision "overselling stays allowed" (PROJECT_STATUS round 1 owner decisions). Stock can
still go negative, but only with a manager's PIN, from an offline bill, or when the owner / a manager sells.

## Why it happened

- The server took any quantity at checkout and let the stock go negative (`InventoryService.deductFIFO`: "ขายเกินสต็อกได้").
- The POS only greyed out a pack button when the stock was under one pack. Scanning again or typing a larger quantity
  was never checked.

## What happens now

On the sales screen:

- When the cart needs more than the stock the POS knows, a warning toast appears at once:
  `"<สินค้า>" เหลือในสต็อก 1 ก้อน แต่ในบิล 3 ก้อน · ตอนชำระเงินต้องให้ผู้จัดการใส่ PIN`.
  - The need counts all lines and units of a product (1 pack of 12 + 1 piece = 13).
  - For a set, it counts the set's parts.
  - The warning comes when a product goes over, and again when its quantity grows. One toast per product, never stacked.
  - The scan box keeps the focus.
  - `PosStockShortWatcher` with `lib/pos/stock-short.ts`.
- At payment the server checks the real stock (another terminal may have sold meanwhile).
  - More than the stock adds the approval reason `STOCK_SHORT`, e.g. `"…" เหลือในสต็อก 1 ก้อน แต่ขาย 3 ก้อน` or
    `"…" ไม่มีสต็อก (0 ก้อน) แต่ขาย 1 ก้อน`.
  - The usual manager-PIN window opens (same as claim above the quota). A manager / owner PIN, or a remote approval,
    lets the bill through.
  - The cashier's own PIN does not.
  - Nothing is saved until it is approved.

Not stopped:

- **Owner / manager selling** (ADMIN / MANAGER): they are the approvers, as for the other approval rules.
- **Bills sold offline** and sent when the connection is back (`offlineReplay: true` from the outbox,
  `POST /orders/sync-offline`): they are already sold, and no PIN can be asked any more. They are saved as before and
  may take the stock negative. The stock page's "สต็อกติดลบ" filter shows them.
- **Services** (ค่าส่ง, `isService`): no stock.

## Code

- `backend/src/orders/checkout-guards.ts` `stockShortReasons`.
- `orders.service.ts` checkout: `stockUse` per product, recorded at each deduction with the stock before the bill;
  bundle parts included. The reason is added after the other rules, unless the seller is exempt or `offlineReplay`.
- `frontend/src/lib/order-sync-service.ts` sends `offlineReplay: true` when the outbox resends.
  A first send at payment does not (a PIN can still be asked then).

## Update notes

- Server and frontend update. No migration, no `desktop/` change.

## Tests

- Backend:
  - jest `checkout-guards.spec.ts`;
  - e2e `store-flow` "more than the stock": 1 left / 3 sold (two lines) refused with the reason and nothing saved;
    within the stock no PIN; none left, the owner PIN allows it (the cashier's own PIN refused); offline replay and
    `sync-offline` saved; the owner not stopped; a set's parts checked.
  - The debt and bill-line setups now give their products stock.
- Vitest `stock-short.test.ts`.
- Playwright `94-pos-stock-short.spec.ts`: 3 scans of 1 left warn, PIN at payment, stock -2; within the stock no warning
  or PIN.
