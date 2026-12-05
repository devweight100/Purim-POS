# Type-to-pick dropdowns and the picker sort order (2026-12-05)

Owner request: "ช่อง dropdown หมวดหมู่ หรืออะไรต่างๆที่เอาไว้เลือกให้ใช้เป็นแบบพิมพ์เลือกได้ด้วย พร้อมทั้ง การเรียงข้อมูลที่ค้นหามาแสดงต้องเรียงจาก น้อยไปมาก ก-ฮ A-Z แต่ถ้าข้อมูลพวกนั้นมีวันที่ เลขที่เอกสารกำกับก็ให้ยึดตาม วันที่ เลขที่เอกสาร ตัวอักษร".

The owner chose these limits when asked:
- Only dropdowns whose choices come from **data** become type-to-pick and sorted. Examples: categories, suppliers, customers, staff, money and bank accounts, shifts and printers.
- Short **fixed** choices keep their own order and stay native `<select>`s. Examples: status, type, price level 1-5, page size, barcode presets, view modes.
- Only the choices **inside dropdowns** are sorted. POS product search results keep their order.

## The rule: `shared/src/option-sort.ts`

`compareOptions(a, b)` takes `{ label, date?, docNo? }` and compares in this order:
1. **`date` ascending.** Choices without a date come after the dated ones (e.g. "ไม่เข้ากะแคชเชียร์" after the open shifts).
2. **`docNo`** in natural order (`SH2612-0002` before `SH2612-0010`).
3. **`label`** by group: numbers first, then Thai (ก-ฮ), then Latin (A-Z, any case), then anything else. Inside a group, `Intl.Collator('th', { numeric: true, sensitivity: 'base' })`.

Helpers:
- `sortOptions(options)` sorts option objects.
- `sortByName(items, key)` sorts any list (a stable sort).

Tests are in `shared/test/option-sort.spec.ts`.

## The component: `frontend/src/components/common/SearchableSelect.tsx`

It is a combobox (`role="combobox"` text box plus a `role="listbox"` list).

**Keyboard and mouse:**
- Typing filters the list: every typed word must appear in the label or the `hint`, in any case.
- ↑/↓ move the highlight, Enter picks, Esc closes the list and puts the chosen name back.
- Click or Alt+↓ opens the list.
- The list only keeps Enter and Esc while it is open. When it is closed, a form's "Enter = save" and a dialog's "Esc = close" work as before.

**Choices:**
- Sorted with `sortOptions` unless `keepOrder` is set.
- `emptyLabel` adds the "all / none" choice (value `''`), always first.
- An option may carry `hint`, `date`, `docNo` and `disabled`.

**Where the list appears:**
- It is portaled into the open dialog (`[data-slot="dialog-content"]` / `[role="dialog"]`) or into the page. A table or a scrolling dialog cannot cut it off, and the dialog's focus trap still holds.
- It opens upwards when there is no room below.
- It draws at most 300 rows, with a note "แสดง X จาก Y · พิมพ์เพื่อค้นหาเพิ่ม".

**Test hooks:**
- The wrapper `div` carries `testId`. The list is `${testId}-list`, and `id` goes on the text box.
- e2e helpers in `frontend/e2e/helpers.ts`:
  - `pickOption(boxOrWrapper, text)`: click, type, click the option.
  - `comboOptions(boxOrWrapper)`: the choices in the order shown.

## Converted dropdowns (testId)

| Area | Dropdowns |
|---|---|
| POS payment (split bill) | bank account `split-bank-select` |
| Debt payment (`PayDebtModal`) | bank `pay-debt-bank`, shift `pay-debt-shift` (dated by `openedAt`, `docNo` = shift number) |
| Finance | account filter, transfer from/to, expense category, account (`finance-*`, `transfer-*`, `expense-category`), recurring and reconcile panels |
| Returns / claims | return bank `return-bank`, claim refund account `claim-refund-account` |
| Payables | `settle-money-account`, `settle-bank`, supplier filter `payables-supplier` |
| Cash drawer | `drawer-expense-category`, `drawer-bank` |
| Products | filters `product-filter-category` / `product-filter-supplier`, supplier rows `supplier-entry-N` (aria-label `ผู้จำหน่าย N`), export supplier `export-supplier`, Supplier Excel `supplier-excel-supplier` |
| Stock | `inventory-category`, `adjust-product`, claim stock `claim-inv-supplier` / `claim-inv-category` |
| Supplier returns | `supplier-returns-supplier` |
| Billing note (A4) | customer `billing-note-customer-select` |
| Settings / labels | printers `receipt-printer-select`, `a4-printer-select`, `barcode-printer` |
| Shifts | cashier `shifts-cashier` |

Pickers that are not dropdowns are only sorted (`sortByName`):
- the supplier button grid of `CreateSupplierReturnModal`;
- the supplier list of the PO create view.

The shop catalogue category (LINE shop) stays a native select. It is the customer-facing page and is out of scope.
