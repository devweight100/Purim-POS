# Cancelled bill back into the cart; PO back to draft and copy

## Owner request (2026-12-29)

"เวลายกเลิกบินแล้วอ่ะขอให้สามารถดึงรายการกลับมาใส่ตะกร้าซ้ำได้อีกเพราะบางทีมันต้องยกเลิกเพราะว่าลูกค้าเปลี่ยนของหรือว่าอะไรเนี่ย
ใบ po ถ้าออกไปแล้วให้สามารถย้อนสถานะกลับได้เพื่อแก้ไขข้อมูลแต่ถ้ารับของแล้วย้อนกลับไม่ได้ต้องยกเลิกอย่างเดียวแต่ก็ทำให้คัดลอกรายการได้ด้วยนะคล้ายๆกับบิลลูกค้าแหละ"

## 1. Cancelled sales bill: "ดึงรายการกลับใส่ตะกร้า"

"ออเดอร์ซ้ำอีกครั้ง" / "สั่งซ้ำ (ลงตะกร้า)" already put a bill's lines into the POS cart, but the menus hid it for
cancelled (voided) bills. It is now offered for them too:

- **POS ประวัติ → แท็บ ยกเลิก → เครื่องมือ → "ดึงรายการกลับใส่ตะกร้า"** (`pos-history-repeat`).
- **หลังบ้าน บิลขาย → menu of a cancelled bill → "ดึงรายการกลับใส่ตะกร้า"** (`orders-repeat-cancelled`). It goes to
  the POS.

What it copies and what it doesn't:

- **Copied:** lines, quantities, prices and the member, as for a repeat order. If the cart already has items, the
  POS asks before replacing them.
- **Not changed:** the cancelled bill stays cancelled. Paying makes a new bill.

## 2. Purchase orders

### "ย้อนเป็นร่างเพื่อแก้ไข"

`POST /purchase-orders/:id/revert` (MANAGE_PURCHASES, body `{ reason? }`):

- **Allowed:** an issued PO (ISSUED / ORDERED / PENDING) with **nothing received and nothing paid** goes back to DRAFT.
- **Note:** "ย้อนเป็นร่าง: <reason>" is added to the PO notes.
- **Then:** lines, prices and discounts can be edited, and the PO issued again.
- **Refused:**
  - received, even partly: "ยกเลิก/คืนสินค้าได้อย่างเดียว หรือใช้ คัดลอกเป็นใบใหม่";
  - paid;
  - cancelled.
- **Already a draft:** nothing changes.
- **Race:** the change applies only if the status read is still current, so a receipt in between makes it change
  nothing.

On screen:

- **PO window:** the button "ย้อนเป็นร่างเพื่อแก้ไข" (`po-revert-draft`) shows only when the revert is allowed.
  It reverts, then opens the edit screen.
- **"เปลี่ยน / ย้อนสถานะ" dialog:** offers "ร่าง" for an issued PO.

### "คัดลอกเป็นใบใหม่"

Any PO (draft, issued, received, cancelled) can be copied (`po-copy-new` in the PO window, `po-row-copy` in the list):

- **What it opens:** the create screen with the same supplier and the PO's lines, quantities, costs, discounts and
  VAT. It shows "คัดลอกจาก PO-… (ใบใหม่)".
- **What it doesn't copy:** the supplier's bill number and the notes. Saving makes a new DRAFT. The old PO is not
  changed.

### Not changed

- A received PO can now be cancelled (owner 2026-12-29, docs/po-cancel-received.md). Its stock goes out and it
  leaves the payables. It is refused while money is on it.
- To redo such a PO, copy it.

## Layout fixes found by the new tests

The new tests leave a cancelled bill and a payable PO in the data before the table-layout check (Playwright 21).
That check showed two existing layout faults:

- **หลังบ้าน บิลขาย:** the chip "ยกเลิกแล้ว" made the table 11 px too wide at 1366×768. It now reads "ยกเลิก".
- **SimplePager** (page buttons under the payables and other lists): the buttons were 2 px apart. They now use the
  standard gap (`gap-2`).

## Tests

- **Backend e2e (store-flow):** issue → lines locked → revert with reason → edit (60) → issue again → part receipt →
  revert refused. A cancelled PO is refused. A cashier gets 403.
- **Playwright 100:**
  - a voided bill → POS history tab ยกเลิก → "ดึงรายการกลับใส่ตะกร้า" → the cart has its 3 pieces;
  - issued PO → "ย้อนเป็นร่างเพื่อแก้ไข" → edit screen, status DRAFT;
  - after receiving, no revert button; "คัดลอกเป็นใบใหม่" → Ctrl+S → a new DRAFT with the same line.

## Updates

Server update only (backend + frontend). No migration, no desktop change.
