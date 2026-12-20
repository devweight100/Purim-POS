# Program icon = the rainbow "P" everywhere (2026-12-11)

> "เปลี่ยนไอคอนโปรแกรมเป็นรูปที่ส่งให้" — "ทุกที่รวมไอคอนเว็บ"

The owner sent the rainbow "P" (already `frontend/public/brand/purim-logo.png`, 512 px transparent). It is now the
icon of every place the program shows one; the logo in ตั้งค่า > ข้อมูลร้าน no longer changes the icon (it stays on
slips and documents).

| Where | File |
|---|---|
| Web tab, phone home-screen shortcut, installed app (`/app-icon/<32\|180\|192\|512>`) | `app/app-icon/[size]/route.ts` renders `public/brand/purim-logo.png` (header `X-Icon-Source: brand`) |
| `/favicon.ico` (16–256 px) | `frontend/public/favicon.ico` |
| `icon.svg` (online shop tab, fallback when `sharp` is missing) | `frontend/public/icon.svg` (the P as an embedded PNG) |
| Manifest (`/manifest.webmanifest`) | `app/manifest.webmanifest/route.ts` + `lib/app-manifest.ts`, linked with `crossOrigin="use-credentials"` by `components/common/ManifestLink.tsx` in each area layout (`(backoffice)/layout.tsx`; the customer display has its own `?app=display`, 2026-12-20) |
| PWA files | `frontend/public/icon-192.png`, `icon-512.png` (on white, 12 % margin) |
| Desktop app (window, taskbar, installer, uninstaller) | `desktop/build/icon.ico`; `desktop/package.json` `win.icon`, NSIS icons; `main.js` `BrowserWindow.icon` |
| Server control panel / server installer | `Installer/Server/control/server.ico`; `server-installer.nsi` `MUI_ICON` / `MUI_UNICON` |

- The desktop app and the server installer get the icon from the next release: **each PC must install the new
  desktop client** to see it on the taskbar / desktop shortcut.
- A shortcut already on a phone's home screen keeps its old icon: delete it and add it again.
- Tests: vitest `app-icon.test.ts`; e2e `66-app-icon` ("the rainbow P at every size, also with a shop logo set").

## Phone app on the staff host: manifest with the Access cookie (2026-12-17)

> "ทำทางลัดบนมือถือแล้วแต่ไอคอนยังไม่เป็นโลโก้ตัว P สีรุ้ง ... อยากให้เป็นแอปเลย"

- Root cause: the `app/manifest.ts` file convention renders `<link rel="manifest">` without `crossorigin` (Next adds
  `use-credentials` only on Vercel previews). Browsers then fetch the manifest without cookies; on `pos.<domain>`
  Cloudflare Access answers that request with its login redirect, so the phone never reads the manifest (no icon from
  it, no standalone app). e2e 57 did not catch it: its `fetch()` from the page sends cookies.
- Fix: `app/manifest.webmanifest/route.ts` serves the same manifest (`lib/app-manifest.ts`, `application/manifest+json`,
  5 min cache); the root layout links it once with `crossOrigin="use-credentials"`. The staff host still needs the
  Access JWT for it (no exposure change).
- Owner: after the server update, delete the old shortcut and add it again from `https://pos.<domain>` (Android Chrome:
  ⋮ > "ติดตั้งแอป" / "เพิ่มลงในหน้าจอหลัก"; iPhone: Safari > แชร์ > "เพิ่มไปยังหน้าจอโฮม"). A shortcut made from the
  Tailscale `http://100.x` address cannot install as an app (not https).
- Test: e2e `66-app-icon` checks exactly one manifest link with `crossorigin="use-credentials"`, its content type,
  `display: standalone` and `start_url: /pos`.

The sections below are the earlier rounds; the 2026-12-09 "icon = shop logo" rule is replaced by the above.

## (replaced 2026-12-11) Web app icon from the shop logo (2026-12-09)

> "เอาโลโก้ที่ให้ไปใส่ที่ไอคอนของเว็บด้วย เวลาทำทางลัดบนมือถือจะได้เป็นรูปโลโก้"

The owner now opens the program from outside the shop (`pos.<domain>`, docs/staff-remote-access.md) and adds it to
the phone's home screen. The icon of that shortcut, the browser tab and the installed app is the shop logo set in
ตั้งค่า > ข้อมูลร้าน (`StoreSettings.logoUrl`, the same logo as on slips and A4 documents).

## How
- `GET /app-icon/<size>` (Next route handler `frontend/src/app/app-icon/[size]/route.ts`):
  - Sizes are 32 (tab), 180 (iPhone home screen), 192 and 512 (Android / installed app, manifest). Any other size is 404.
  - It reads `logoUrl` from the public `GET /api/settings` of the backend (`API_INTERNAL_URL`, default
    `http://127.0.0.1:3001`), then the image from `/uploads/<file>` or an inline `data:image/...` URL.
  - Any other value is ignored: another site, a path with `..` or `/`, or SVG data (`logoSource` in `frontend/src/lib/app-icon.ts`).
  - It renders a square PNG with `sharp` (an optional dependency of Next, installed by `npm ci`, including on Windows).
    - The logo is fitted, not cropped, onto white, with a 12 % margin on each side.
    - The margin keeps it whole where Android crops "maskable" icons to a circle.
  - Fallbacks:
    - No logo, the backend not answering, or an unreadable image: the built-in icon (`public/icon.svg`) as a PNG.
    - `sharp` missing: a redirect to `/icon.svg`.
  - Headers: `Cache-Control: public, max-age=300`. `X-Icon-Source: logo | default` (used by tests).
  - No app login is needed: a phone adds the shortcut from the login page too, and the logo is on every slip anyway.
    - On the staff host the Cloudflare Access check still applies, like every other path.
- `app/layout.tsx` metadata: `icon` = `/app-icon/32`, `apple` = `/app-icon/180`.
- `app/manifest.ts` (since 2026-12-17 `lib/app-manifest.ts` + `app/manifest.webmanifest/route.ts`):
  - `icons` = 192 and 512, each as `any` and as `maskable`.
  - The `/m` shortcut uses the 192 icon.
- `favicon.ico` moved from `app/` to `public/`: Next no longer links it on every page (it was a second, 256 px tab
  icon), and `/favicon.ico` is still served (the shop allow list names it).
- The online shop (`app/shop/layout.tsx`) keeps `/icon.svg`.
  - Its tunnel serves only the allow list in `shared/src/public-exposure.ts`, which has `/icon.svg` and `/favicon.ico`
    but not `/app-icon`.
  - Showing the logo there too would mean adding `/app-icon/*` to that allow list. The owner did not ask for it.

## POS screen (2026-12-10)
> "เปลี่ยนโลโก้ บนซ้ายสีม่วง กับตรงกลางจอให้เป็นโลโก้ ล่าสุด", then with the picture: "ใช้โลโก้อันนี้นะ"

- The POS list layout (`PosListLayout`, "หน้าจอแบบรายการ") shows the owner's rainbow "P" through `PosShopLogo`
  (`frontend/src/components/pos/PosShopLogo.tsx`):
  - top left, the link back to the back office (it was the purple `/icon.svg`);
  - in the middle of an empty bill, 160 px (it was the "POSPOS by PURIM" text with a drawn barcode). The hint text
    under it stays.
- The picture is `frontend/public/brand/purim-logo.png`, the same file as the back-office sidebar logo (`BrandLogo`).
  - Rebuilt 2026-12-10 from the owner's 2048 px original: the faint grey haze (alpha < 24) dropped, cropped to the
    logo with a 3 % margin, 512 px transparent PNG (was 256 px, too soft for the large POS logo).
- It is a fixed program picture, not the logo in ตั้งค่า > ข้อมูลร้าน (that one stays on slips, documents and the
  app icon). Changing the POS logo again means replacing that file.
- The touch layout has no logo spot (its top left is the "เมนูหลัก" button); unchanged.

## For the owner
- A changed logo shows on new shortcuts within about 5 minutes.
- A shortcut already on the home screen keeps the icon it was made with. Phones copy the icon once, so delete the
  shortcut and add it again.

## Tests
- vitest `frontend/src/lib/app-icon.test.ts`:
  - sizes;
  - logo sources (uploads / data URL only);
  - the logo whole on white with the margin;
  - an unreadable image throws;
  - the built-in icon at every size.
- e2e `66-app-icon`:
  - With no logo: the built-in PNG at every size; 404 for other sizes.
  - After uploading a logo through `POST /settings/upload-logo`: every size comes from the logo (the middle pixel is the logo's colour).
  - The login page links `/app-icon/32` and `/app-icon/180`, and the manifest lists the four icons.
  - `/shop` keeps `/icon.svg`.
- e2e `57-staff-remote-access`: through the staff gateway the icon and manifest load with an Access login, and the icon is 403 without one.
- e2e `66-app-icon.spec.ts`: the POS list layout shows `/brand/purim-logo.png` twice, loaded at ≥ 320 px, and no
  "POSPOS" text.
