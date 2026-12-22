# Staff remote access through Cloudflare Access (owner 2026-12-04)

Owner: "ตอนนี้อยากใช้โปรแกรมได้จากเน็ตภายนอกร้าน ไม่ต้องการใช้ vpn แล้ว". The owner's answers: put an e-mail
one-time-code gate in front (Cloudflare Access, free plan) so strangers never reach even the login page; use the
shop's existing Cloudflare Tunnel with a SEPARATE host name (e.g. `pos.<domain>`; the online shop stays on
`shop.<domain>`); every page in a normal browser (back office, reports, stock, purchasing, `/m`, the POS sale page,
printing through the browser's print dialog / PDF). Desktop (Electron) clients outside the shop are not needed.

Setup guide (Thai, for the owner): `Installer/Server/คู่มือใช้งานโปรแกรมจากนอกร้าน (Cloudflare Access).txt`.
Script: `Installer/Server/setup/setup-staff-remote.ps1`.

## Threat model
- Assets: the whole back office (prices, costs, customers, money, users) — far more sensitive than the shop.
- Attackers on the internet can send any request to `pos.<domain>` (any headers, cookies, paths). Cloudflare
  Access stops anyone without a verified e-mail, BUT the origin must not rely on Cloudflare alone: a missing or
  wrong Access application, a public hostname pointed at the wrong port, or a request that reaches the origin some
  other way must never open the app. So every layer verifies the Access JWT itself.
- Cloudflare is trusted for what it signs (the JWT) and for `cf-connecting-ip` (it overwrites that header).
- People with a valid Access login are staff; they still need the app's own login (password / PIN) and the app's
  permissions apply unchanged. Exports still need the manager PIN.
- Out of scope: a compromised staff e-mail account (the one-time PIN goes there — guide: revoke + change passwords),
  a compromised server PC.

## Decisions
1. **Feature flag = `STAFF_REMOTE_HOST`.** Empty (default) = exactly the old behaviour: no staff gateway listener,
   and the shop / LAN decision is the old rule (`classifyRequest(get, shopHosts, [])` = old `isPublicHeaders`,
   tested on a table of cases).
2. **One decision, three layers.** `shared/src/public-exposure.ts` `classifyRequest` answers `lan` / `shop` /
   `staff`:
   - gateway mark `x-purim-public` → `shop` (output of the shop gateway can never become staff)
   - Host / X-Forwarded-Host is a shop host → `shop` (the shop host keeps its exact allow list)
   - Host / X-Forwarded-Host is the staff host → `staff`
   - any Cloudflare header (`cf-ray`, `cf-connecting-ip`, …, `cdn-loop: cloudflare`) → `shop` (a spoofed or
     unknown host through Cloudflare keeps the shop-only rule)
   - else `lan`.
   `staff` requests reach the app only with a valid Access JWT; otherwise **403** (Thai page for pages, JSON for
   the API). They are enforced by
   - the **staff gateway** (`backend/src/remote-access/staff-remote.ts`, `127.0.0.1:${STAFF_GATEWAY_PORT:-3090}`,
     only when STAFF_REMOTE_HOST is set): Host must be the staff host (else 404), JWT checked BEFORE anything is
     forwarded to Next (so without Access not even `/login` or `_next/static` is served); drops client `x-purim-*`
     headers and sets `x-forwarded-for` = `cf-connecting-ip`; no response timeout (SSE); upgrades refused;
   - the **Next proxy** (`frontend/src/proxy.ts`, Node runtime): verifies the JWT itself (in case cloudflared
     points the staff host at :3000 by mistake) and serves the same 403 page;
   - the **backend middleware** (`publicExposureMiddleware`, first `app.use` in main.ts + AppModule): verifies the
     JWT itself (the Next `/api` rewrite forwards `x-forwarded-host`, cookies and `cf-*` headers) and sets
     `req.staffRemote = { email, ip, host }`.
3. **JWT verification** (`shared/src/cf-access.ts`, pure; signature + fetch injected: `node:crypto` in the backend,
   WebCrypto in the Next proxy, `frontend/src/lib/remote/staff-access.ts`):
   - token: header `Cf-Access-Jwt-Assertion`, else cookie `CF_Authorization` (a present but invalid header is not
     rescued by the cookie);
   - header `alg` must be `RS256` (`none` / `HS256` refused), `kid` required;
   - `iss` = `https://<team>.cloudflareaccess.com`, `aud` contains `CF_ACCESS_AUD`, `exp` / `nbf` with 60 s leeway;
   - optional `CF_ACCESS_ALLOWED_EMAILS` (the `email` claim, lower case; tokens without e-mail, e.g. service tokens,
     are then refused);
   - keys from `<team>/cdn-cgi/access/certs`, cached 6 h, refetched on an unknown `kid`; every fetch (the first one
     too) at most once per 30 s, so forged tokens cannot make the server hammer Cloudflare; a failed refresh keeps
     the old keys; never fetched → `certs-unavailable` (403);
   - cheap claim checks run before any key fetch; a verified token's signature is cached (500 tokens), its claims
     (exp) are re-checked on every request;
   - incomplete configuration (STAFF_REMOTE_HOST set, team domain / AUD missing or malformed) → every staff request
     403 (`not-configured`), logged once by the backend.
   No new dependency (`jose` is not in the repo).
4. **Login protection keeps working.** All browser traffic reaches the backend from the Next rewrite (127.0.0.1),
   so LAN login throttling was effectively per server. Remote (verified) attempts are now counted under
   `remote:<Access e-mail>` (`loginSource` in `login-throttle.ts`): a new IP does not reset it, and failures from
   outside can never lock the cashiers in the shop out of PIN login (and vice versa). `clientIp` returns the
   visitor address for verified remote requests (approval / export audit details).
5. **Audit**: every successful remote login (password or PIN) writes `audit_logs` `LOGIN_REMOTE` with
   `{ method, via: 'remote', host, accessEmail, ip }`.
6. **Store monitor / shift "continue here"**: `telemetryClientIp` uses `req.staffRemote.ip` (= `cf-connecting-ip`).
7. **Auth storage** is unchanged: the app's JWT lives in `localStorage` (`auth-storage`) and is sent as a Bearer
   header, so no cookie Secure / SameSite change was needed; Cloudflare's own `CF_Authorization` cookie is sent by
   the browser on same-origin requests (pages, `/api`, `EventSource`).
8. **Browser POS outside the shop** works like a LAN browser today: the terminal id comes from `localStorage`
   (`lib/terminal-id.ts`), so a remote browser is its own terminal with its own shift; printing goes through the
   browser print preview; cash drawer kick / silent ESC/POS printing need the desktop app (not available remotely).
   No UI change in the app was needed.
9. **Installer**: `setup-staff-remote.ps1` writes `STAFF_REMOTE_HOST`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`,
   `CF_ACCESS_ALLOWED_EMAILS` into `backend/.env` (refuses a host equal to SHOP_PUBLIC_HOST, checks the team key
   URL), and with `-Check` verifies after the restart: staff port 403 without login, 404 for another host name,
   Next 403 for the staff host without login, shop port still 404 for `/login`, `/pos`, `/api/products`.
   `purim-server.js` passes the same variables to `next start` (like SHOP_PUBLIC_HOST).

## Configuration
| Env (backend/.env) | Meaning |
|---|---|
| `STAFF_REMOTE_HOST` | staff host name(s), comma separated; empty = feature off |
| `CF_ACCESS_TEAM_DOMAIN` | `myteam`, `myteam.cloudflareaccess.com` or `https://myteam.cloudflareaccess.com` |
| `CF_ACCESS_AUD` | Access application AUD tag(s), comma separated |
| `CF_ACCESS_ALLOWED_EMAILS` | optional extra e-mail allow list; empty = trust the Access policy |
| `STAFF_GATEWAY_PORT` | staff gateway port (default 3090, `0` = off) |
| `CF_ACCESS_CERTS_URL` | TESTS ONLY: override of the key URL (fake Access server); not passed to Next by purim-server.js |

Cloudflare (owner, guide): tunnel public hostname `pos.<domain>` → `http://localhost:3090`; self-hosted Access
application for `pos.<domain>` (no path), policy Allow + Emails, login method One-time PIN; copy AUD tag + team
domain into the script.

## Tests
- `shared/test/cf-access.spec.ts` (jest + vitest): config parsing, token source, base64url/JWT decode, claims
  (iss / aud / exp / nbf / e-mails), RS256 with wrong key / alg none / HS256 / tampered payload, key cache + rotation
  + rate-limited refetch + offline fallback, fail closed, 403 page, host decision (feature off = old rule).
- `backend/src/remote-access/staff-remote.spec.ts`: staff gateway (403 without / with bad JWT and nothing forwarded,
  404 for other hosts, header or cookie JWT, every method, `x-purim-*` stripped, visitor address, allowed e-mails),
  shop gateway never serves staff paths.
- `backend/test/store-flow.e2e-spec.ts` block "staff remote access through Cloudflare Access" with a local fake
  JWKS (`backend/test/fake-cf-access.ts`): feature off = shop rule; 403 for no / bad aud / bad iss / expired / nbf /
  wrong key / unknown kid / alg none / tampered / bad cookie / missing AUD config; valid → full API, app login
  still required, `LOGIN_REMOTE` audit, monitor IP, exports still need the PIN token; shop host unchanged; spoofed
  host and gateway mark keep the shop rule; remote PIN throttle per Access e-mail separate from the LAN;
  allowed-e-mails filter.
- Playwright `57-staff-remote-access` (the global setup starts the fake Access key server and the backend's staff
  gateway): through the gateway with Cloudflare headers + `CF_Authorization` cookie the login page, `/products` and
  the realtime SSE stream work; without / expired token the 403 page; Next refuses the staff host on its own; the
  shop gateway stays 404.

## Google login
Google as the Access login method, and a Gmail linked to a shop user for one-press login on `/login`: see
[google-login.md](google-login.md) (owner 2026-12-22).

## Not done / open
- Websocket upgrades are refused by the staff gateway (the app uses SSE only).
- When the Access session expires while a page is open, `/api` calls are redirected by Cloudflare to its login
  page; the app shows "ติดต่อฐานข้อมูลไม่ได้" until the page is reloaded (guide explains). No special handling.
- No UI to read `LOGIN_REMOTE` entries yet (they are in `audit_logs`).
- Not added to ServerControl.cs (script + guide, like the shop tunnel).
- Rate limits stay in memory (one backend process).
