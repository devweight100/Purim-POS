# Claim above the customer's claim quota: manager PIN at payment

Owner 2026-12-23:

> กรณี มีสิทธิ์ 2 ชิ้น เพราะลูกค้าซื้อกับโปรแกรมใหม่ไปแค่ 2 ชิ้น แต่ก่อนหน้านี้เคยซื้อไปแล้ว พอจะเคลม 3 ชิ้นกลับเคลมไม่ได้
> ต้องการให้เมื่อไม่มีสิทธิ์ให้เด้งให้ใส่ PIN เพื่อยืนยัน ... ลองไม่ใส่สมาชิกแล้วทำเคลมก่อน แล้วค่อยใส่สมาชิกทีหลังกลับทำได้
> อันนี้ก็เท่ากับว่าเป็นบัคของโปรแกรมแก้ไขด้วย

## What was wrong

The POS claim window (`components/pos/ItemClaimModal.tsx`) checked the claim quota only when it opened, and
inconsistently:

- If the member had some quota left, any quantity above it was refused ("เกินโควตาสิทธิคงเหลือ"), and "+" stopped there.
  A member who also bought before the program could not be served.
- If the member had none left, or no member was picked yet, any quantity was accepted. Picking the member afterwards
  re-checked nothing.

The server (`orders.service.ts` checkout) already turned unbacked claim units into an ordinary discount. So a
cashier over the discount limit got a manager PIN, but only through the discount limit. Managers / owners got no
prompt, and a cashier with a large discount limit got none either.

## Now

- The claim window takes any quantity up to the cart line.
  - Above the quota, with no quota, or with no member, it shows a warning (`data-testid="claim-over-quota"`).
  - The warning says a manager / owner PIN will be asked at payment. For a manager / owner seller it says no PIN is needed.
- At payment the server adds the approval reason `CLAIM_OVER_QUOTA` for every line whose claimed units the
  customer's purchases do not cover. The rule is `claimOverQuotaReasons` in `backend/src/orders/checkout-guards.ts`.
  - It applies whatever the cashier's discount limit.
  - The quota is `claimableBaseQty`: bought minus returned minus claimed.
  - The message says how many are left, that the customer has none, or that no member was picked.
- The check runs at payment with the bill's member, so picking the member before or after the claim gives the same
  answer. This fixes the bug.
- The PIN is the existing approval PIN pad (`ApprovalDialog`). It takes the PIN of a manager / owner (ADMIN,
  MANAGER or `APPROVE_OVERRIDES`), never the cashier's own. A manager / owner selling is exempt, as for every
  other approval reason (`approvalExempt`).

## Tests

- `backend/src/orders/checkout-guards.spec.ts`: `claimOverQuotaReasons`.
- `backend/test/store-flow.e2e-spec.ts` ("manager approval"):
  - 3 claimed with 2 bought needs a PIN, then is accepted;
  - a claim within the quota needs no PIN;
  - a claim with no member needs a PIN.
- Playwright `e2e/89-claim-over-quota-pin.spec.ts`:
  - a member with 2 left claims 3: warning, no sideways scroll at 3 sizes, PIN at payment;
  - claim first, member picked afterwards: PIN at payment.
