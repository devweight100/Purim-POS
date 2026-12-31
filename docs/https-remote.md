# HTTPS only from outside the shop (2026-12-31)

> "เป็นตอนเข้า pos.purimtoy.com นะ ใส่รหัส otp cloudflare เสร็จแล้วถึงขึ้น" — "แก้โค้ดให้เป็น https ทั้งหมด"

Chrome on a phone warned that the site was unsafe after the Cloudflare Access e-mail code, on the way back into the
POS through the staff host.

## What was checked

- The pages use relative addresses only (`/api`, `/uploads`, `/app-icon`); uploads are stored as `/uploads/<file>`.
  No page, script, API call or realtime stream names `http://` or `ws://`.
- Checked in a browser over real https: a local https front (self-signed certificate) in front of the staff gateway,
  with a valid Access login. 27 pages and routes were opened: login, POS, monitor, every back-office menu, the shop,
  the customer display, the manifest, the icon and the old redirects. No http request, no http redirect, no
  "Mixed Content" message, and `window.isSecureContext` was true. That test database had no uploaded logo or product
  pictures, so stored picture addresses were not tried.
- So the page itself does not load anything over http. If Chrome still shows a full red "Dangerous site" page, that
  is Google Safe Browsing flagging the domain, not the code: the owner asks Google to review it in Search Console. If it
  says "Your connection is not private", it is the certificate setting at Cloudflare.

## What changed

- `frontend/src/proxy.ts` (rule 4): a page answer for the staff host or the shop (not the LAN) that the visitor opened
  with https (Cloudflare's `cf-visitor` `{"scheme":"https"}`) carries
  - `Content-Security-Policy: upgrade-insecure-requests`: any `http://` address a page names (a picture address typed
    in by hand, an old stored link) is fetched over https, so it can never make the page "not secure";
  - `Strict-Transport-Security: max-age=31536000`: the phone opens that host with https from then on (only that host,
    no `includeSubDomains`).
  - The shop's own machines (`http://<server IP>:3000`, LAN) get neither, so nothing changes for them. A visitor on
    plain http through Cloudflare gets neither either (nothing to upgrade to).
  - `/api` answers go through the Next rewrite and do not get the headers: they are data, not pages, and the page's
    own headers cover them.
- Staff LINE group alerts (`line-staff.service.ts` `defaultBackOfficeUrl`): when the owner left "ที่อยู่หลังบ้าน" empty, the
  links point at `https://<STAFF_REMOTE_HOST>` when staff remote access is on (they open from any phone). Without it,
  they still point at the LAN address `http://<server IP>:3000` (shop Wi-Fi only). The settings card says this.

## Tests

- e2e `57-staff-remote-access` (last test): the headers on `/login`, `/pos` and `/products` for the staff host
  (straight to Next and through the staff gateway) and the shop page; none for plain http through Cloudflare or for
  the LAN.
- jest `line-staff-link.spec.ts`: the alert link default.
