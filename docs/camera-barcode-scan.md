# Phone camera barcode scanning (2026-12-16)

Owner: "when I use the program on a phone I want to scan barcodes with the phone camera". Owner's choices:
1. screens: POS (หน้าขาย), เช็คของ, product / stock search;
2. phones reach the program through the shop domain (`pos.<domain>`, https, docs/staff-remote-access.md);
3. POS: continuous scanning (every look adds one, then the next piece).

## How it works

- `components/camera/CameraScanDialog.tsx`: back camera (`facingMode: environment`), ZXing (`@zxing/browser` +
  `@zxing/library`, pure JS: Chrome on Android and Safari on iPhone; loaded only when the camera opens). Formats:
  EAN-13/8, UPC-A/E, Code 128/39, ITF, QR. Aiming frame, beep + vibration on a read, the result under the camera
  (green = done, red = not found / over), "สแกนแล้ว N ครั้ง", optional manual field, ปิดกล้อง (Esc too). Closing the
  window stops the camera.
- `lib/camera-scan.ts` (Vitest `camera-scan.test.ts`): `cameraSupport` (https needed), Thai error texts
  (permission refused, no camera, camera busy), `createRepeatGuard`: a code held in front of the camera counts once;
  it counts again after it was out of view 1.5 s (the next piece) or right away when another code comes.
- POS: the camera button of both layouts (touch: next to the search; list: in the search box, icon changed from a
  chevron to a camera) opens the camera dialog (replaces the old type-only `BarcodeScanModal`). Each code goes through
  `routeScan` (use-pos-controller.ts), exactly like a USB scan: cart, start-of-bill dialog, payment success screen,
  member picker. `lib/pos/pos-camera-scan.ts` tells the result back (line name x quantity / "ไม่พบบาร์โค้ด ...");
  when the scan opened a question (start-of-bill member choice, no-price popup, document search) the camera closes
  so the question can be answered.
- เช็คของ: camera button next to the scan box (touch screens only) -> `pickingCheckCameraScan` (counts "name 1/2
  ชิ้น", red when over); "not on the bill" and "all ครบ" close the camera so the replace window / fireworks show.
- Search: `CameraSearchButton` (touch screens only, `pointer: coarse`) next to the search of /products, /inventory
  and the /m stock tab: one code, then the camera closes and the code is in the search.

## Limits / not done

- The camera opens only on https (the shop domain) or localhost. On the shop Wi-Fi address (`http://192.168.x.x`)
  the browser refuses: the dialog says so (and the manual field still works). Making the LAN address https was not
  done (owner chose the shop domain).
- The Electron client on the shop PCs loads http: its POS camera button shows the same message (USB scanners there).
- New buttons in เช็คของ and the search boxes are hidden on mouse PCs (no change to the desktop screens).
- Torch / camera choice not added.

## Tests

- Vitest: `lib/camera-scan.test.ts`, `lib/pos/pos-camera-scan.test.ts`.
- Playwright `75-camera-scan.spec.ts`: Chromium with a fake camera filming an EAN-13 barcode
  (`e2e/fake-camera.ts` writes the .y4m): POS on a phone adds once per look and keeps going (2 after the loop),
  the camera stops when closed; unknown code says so and adds nothing, manual field; เช็คของ 1/2 then ครบ closes the
  camera; /m stock search; /inventory and /products search; button hidden on a 1366 mouse PC.
