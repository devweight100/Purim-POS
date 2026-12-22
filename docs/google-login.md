# Google login (Gmail linked to a shop user)

Owner 2026-12-22. The owner was tired of the e-mail one-time PIN at the remote gate every day (Tailscale was the
other way they knew):

> เปลี่ยนเป็น ล็อคอิน google แทนไปเลยสิ แล้วให้ผูก gmail เข้ากับ user ของร้านไปเลย

and

> แล้วล็อคอินนี้ใช้กับหน้าล็อคอินเข้าร้านด้วยเลยนะ

Builds on [staff-remote-access.md](staff-remote-access.md). "หน้าล็อคอินเข้าร้าน" is read as the app login page
`/login`, the one shown after the Cloudflare gate (back office, `/m`, the browser POS). The desktop cashier app on
the shop LAN is not changed.

## Design

- **Gate (Cloudflare Access):** Google is added as a login method. This is a Cloudflare / Google Cloud setting done
  by the owner, with no code. Access then puts the Google-verified address in the `email` claim of its JWT. A longer
  Access session (1 week / 1 month) removes the daily prompt. Steps are in the Thai guide
  `Installer/Server/คู่มือใช้งานโปรแกรมจากนอกร้าน (Cloudflare Access).txt`, section "เข้าด้วยบัญชี Google".
- **Shop login page:**
  - `users.google_email` (unique, lower case) links one Gmail to one shop user. The admin sets it on หลังบ้าน →
    ผู้ใช้งาน.
  - For a request on the staff remote host with a verified Access JWT (`req.staffRemote`),
    `GET /auth/remote-identity` returns the e-mail and the linked active user.
  - The login page then shows **"เข้าสู่ระบบด้วย Google · ชื่อ · gmail"** above the password form, focused, so
    Enter signs in.
  - `POST /auth/login-google` signs in as that user.
- **Why not Google sign-in inside the app:** Google OAuth needs an https origin, and the shop LAN is
  `http://192.168.x.x`. It would also need a Google client id and secret on the server. Reusing the identity
  Cloudflare already verified needs neither, and adds no dependency.

## Security

- The e-mail comes only from the Access JWT that the server verifies itself on every layer (gateway, Next proxy,
  backend middleware; see staff-remote-access.md). The request body is ignored, so a `{ email }` sent by a client
  does nothing.
- LAN requests have no `req.staffRemote`, so they are refused (401) and the button never shows.
- Unlinked e-mail → 401 with the reason. Suspended user → 401, and the button is not offered.
- Suspending a user bumps `tokenVersion`, so their open sessions end.
- Role and permissions apply as with a password login.
- Each Google login is audited as `LOGIN_REMOTE` `{ method: 'google', accessEmail, ip, host }`.
- One Gmail → one user. A duplicate is refused ("อีเมล Google นี้ผูกกับผู้ใช้คนอื่นอยู่แล้ว"). `''` / `null`
  unlinks. Shape check: `shared/src/linked-email.ts`.
- What the Access policy allows is still the owner's choice. Whoever passes the gate with a linked Gmail is that
  user, so the policy should list only staff Gmails. A one-time PIN to the same address proves the same e-mail, so
  it is accepted the same way.

## Password / PIN login

Unchanged everywhere. In the shop (LAN, desktop app) there is no Google button. From outside, the username /
password form stays under the Google button, for users with no linked Gmail. A user who must change a default
password is still asked to after a Google login (`mustChangePassword` as before).

## Code

- Migration `20270103000000_user_google_email`: `users.google_email` + unique index. Additive.
- `backend/src/auth/auth.service.ts`: `remoteIdentity`, `loginWithGoogle`, `linkedEmailFor` (register / update).
  `getAllUsers` / `updateUser` return `googleEmail`.
- `backend/src/auth/auth.controller.ts`: `GET /auth/remote-identity`, `POST /auth/login-google`.
- `shared/src/linked-email.ts` (`normalizeLinkedEmail`).
- Frontend:
  - `app/(backoffice)/login/page.tsx`: the Google button and the "not linked" note;
  - `app/(backoffice)/(main)/users/page.tsx`: the Gmail field and the row label;
  - `lib/api.ts`, `lib/store/auth-store.ts` (`loginWithGoogle`), `lib/types.ts`.

Server update (the migration runs by itself), then the owner's Cloudflare / Google setup. No desktop change.

## Tests

- `shared/test/linked-email.spec.ts`.
- Backend e2e `store-flow.e2e-spec.ts`, block "staff remote access": "Google login …":
  - link rules;
  - LAN refused, and a body e-mail ignored;
  - remote identity and login;
  - permissions;
  - audit;
  - unlinked;
  - suspended + token revoked;
  - unlink.
- Playwright `e2e/88-google-login.spec.ts`:
  - users-page Gmail field on the LAN, with no button there;
  - through the staff gateway with an Access cookie: the button, focus, Enter signs in as the linked user, no
    sideways scroll at 3 sizes + phone;
  - a Gmail that is not linked.
