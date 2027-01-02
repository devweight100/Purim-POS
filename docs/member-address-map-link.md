# Member address + Google Maps link (2027-01-02)

> "ในหน้าเพิ่มสมาชิกด่วน ให้มีช่องสำหรับที่อยู่ และ url location ด้วย จะเอาไว้ใส่ลิงค์ google map"

## Where

- **POS, เลือกลูกค้า (Ctrl+M) › เพิ่มด่วน** (`components/pos/CustomerSelectModal.tsx`): two optional fields under phone / tax ID:
  "ที่อยู่ (ถ้ามี)" and "ลิงก์แผนที่ (Google Maps)". Enter in any field = บันทึกและเลือกลูกค้า, as before.
- **Back office, สมาชิก › แก้ไข**: "ลิงก์แผนที่ (Google Maps)" under "ที่อยู่จัดส่ง / ติดต่อทั่วไป" (the address field was
  already there).
- **Back office, สมาชิก › ดูข้อมูล**: a box with the address and "เปิดแผนที่ (Google Maps)" (opens in a new tab / the
  Maps app on a phone).

## Rule (`shared/src/map-url.ts` `cleanMapUrl`, used by both forms and the server)

- Any web link (`https://` / `http://`) is kept. Google Maps share links are of several kinds (maps.app.goo.gl/…,
  goo.gl/maps/…, google.com/maps/…).
- Text pasted around the link is dropped ("บ้านลูกค้า https://maps.app.goo.gl/…" keeps the link only).
- Text without a link is refused: "ลิงก์แผนที่ต้องขึ้นต้นด้วย https:// (คัดลอกจากปุ่มแชร์ใน Google Maps)". Other schemes
  (javascript: …) are refused too. At most 500 characters.
- Empty = no link (clears a saved one).
- Stored in `customers.profile.mapUrl` (no migration). The address is the existing `customers.address`.
  `POST /customers` and `PATCH /customers/:id` check it (`checkMapUrl`).

## Tests

- vitest `shared/test/map-url.spec.ts`.
- Backend e2e (store-flow, member delivery fee test): refused texts, pasted text, GET, clear.
- Playwright `104-member-address-map`:
  - POS quick form: refused text, then the pasted link saved with the address;
  - back office: details box + map link; the form clears it;
  - the quick form fits 1366×768, 1920×1080 and 1093×614.
