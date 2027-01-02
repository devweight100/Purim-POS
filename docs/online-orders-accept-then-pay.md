# Online orders: accept, then payment — all on the POS (2027-01-02)

> "คำสั่งซื้อออนไลน์: ไม่ต้องส่งข้อความหาลูกค้าทุกสถานะ เอาสถานะออก มีแค่รับออเดอร์ หลังจากนั้นรอรับชำระเลย และเมื่อลูกค้าสั่ง
> ให้เด้งเข้าบิลพักของ POS ทันที พร้อมปุ่มกดรับงาน เพื่อจัดการทุกอย่างจนจบที่หน้า POS"

## Flow

ใหม่ → รับงาน (รอรับชำระ) → เสร็จ. The POS payment closes the order, **pickup and delivery** (before: a paid delivery
order stayed open for ออกไปส่ง / ส่งเสร็จ).

- Steps shown in the order window: ใหม่ / รับงาน · รอชำระ / เสร็จ. After รับงาน the one step is รับเงิน (เปิดบิลที่หน้าขาย).
  เริ่มจัดของ / จัดของเสร็จ / ออกไปส่ง / ส่งเสร็จ are gone (`frontend/src/lib/online-order-steps.ts`).
- Server (`shared/src/online-shop.ts` `nextStatuses`): from ACCEPTED only DONE (ปิดออเดอร์ by hand; an unpaid one asks
  first, as before) and CANCELLED. Orders left in the old statuses (PREPARING / READY / DELIVERING) get the same and
  show as รอรับชำระ; a paid one still open shows ปิดออเดอร์.
- Payment (`backend/src/online-shop/online-order-payment.ts` `linkOnlineOrder`): every paid order → DONE. Voiding the
  POS bill reopens it (ACCEPTED), as before.
- Picking is not a step any more. The picking slip and เช็คของ stay; checking every line still records "จัดโดย …"
  (shown on the POS), without changing what staff have to do. The จัดเสร็จ filter on the orders page is gone.

## LINE messages to the customer

Only **รับออเดอร์** (total + PromptPay QR) and **ยกเลิก** (with the reason). No message when the customer orders
(the LINE shop page shows the order), none for picking / delivering / done / the payment. Staff LINE group alerts are
unchanged.

## POS held bills (บิลพัก)

- `components/online-orders/PosOnlineOrders.tsx`: a section "ออเดอร์ออนไลน์ใหม่ รอรับงาน" with **รับงาน** on each new
  order (the same accept window as the red bar's Alt+A: items, notes, delivery fee; Enter = รับงาน), above
  "ออเดอร์ออนไลน์ (LINE) รอชำระ" (เปิดบิล → pay → done).
- The list reloads whenever the online counts change (realtime + the slow poll), so an order placed while the sheet is
  open appears at once. The red bar over the sales screen still pops up with the chime.
- The บิลพัก button counts new + waiting-for-payment orders (`บิลพัก · ออนไลน์ N`).

## Tests

- vitest `online-order-steps.test.ts`, `shared/test/online-shop.spec.ts`.
- Backend e2e store-flow: accepted delivery → payment → DONE; old steps refused; only the acceptance is pushed.
- Playwright `105-pos-held-online-accept-pay` (new order in บิลพัก, appears while open, รับงาน with fee, เปิดบิล, cash →
  DONE, 3 window sizes); 15, 16, 43 updated to the new flow.
