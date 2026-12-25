# Stock of bundles (สินค้าจัดชุด)

## Owner bug (2026-12-25)

C = A + B. A PO of 24 C was received: A and B did not go up; the stock card of C said "+24 คงเหลือ 1023" (C was a normal
product with a made-up stock of 999 before it became a set) while the stock table said 0.

Root cause: a sale, a void and a customer return of a set always acted on the parts, but five other paths wrote the
stock batch on the set itself, where nothing reads it (the stock of a set = the complete sets its parts allow):
PO receive, stock adjustment, supplier return, claim replacement, product file import. Turning a product into a set also
left its old stock on it, unseen.

## Rule

A bundle (`isBundle` with at least one item) has no stock of its own. Every movement of n sets acts on its parts,
n x quantity per set. One place: `backend/src/inventory/bundle-parts.ts` (`bundlePartsOf`, `stockTargets`,
`splitSetCost`). A product flagged as a bundle without items is a normal product (as in the catalogue and at the till).

- **PO receive**: one batch + one `STOCK_IN_PO` log per part (reason names the set). The cost of a set is split by the
  parts' cost price x quantity (selling price when a cost is missing, else the same cost per unit); the sum stays the
  set's cost. The PO, its amount and `receivedQty` stay in sets.
- **Adjustment** (`POST /inventory/adjust`): ADD / SUB n sets adjusts each part, all or nothing; each part keeps its own
  cost price unless a cost is given. SET (a count) is refused: count the parts. Moving a set to the defective stock uses SUB.
- **Supplier return** (overstock) and its cancel, **claim replacement** and its reject: the parts.
- **Product file import** (`bulk-upsert`): the stock column of an existing set is ignored (exports show the computed sets).

## Stock already left on a set

Not moved by a migration: the program cannot know which part is real goods, nor whether the parts were corrected by hand
already. The stock page shows a yellow notice while any set holds stock of its own; "ตรวจสอบและแก้ไข" lists them:
sets to move to the parts (default = what is left from purchase orders), a preview per part, the rest is cleared.

- `GET /inventory/bundle-leftovers`, `POST /inventory/bundle-leftovers/:productId/resolve { moveSets, expectedStock }`
  (MANAGE_INVENTORY). `expectedStock` = the amount seen; 409 when it changed, so a second click adds nothing.
- Moved batches keep date, supplier, PO and (split) cost, PO batches first. Logged as `STOCK_ADJUST_ADD` on the parts and
  one `STOCK_ADJUST_SUB` to 0 on the set. Old log rows are never rewritten.
- "ไปปรับสต็อกเป็น 0" in the delete-with-replacement dialog opens this list for a set.

The stock card of a set says that its movements are on the parts and has a button per part.

## Tests

`bundle-parts.spec.ts`, e2e block "bundle stock" in `store-flow.e2e-spec.ts`, Playwright `98-bundle-stock.spec.ts`.
