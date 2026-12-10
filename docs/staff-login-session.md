# Staff login lasts 30 days (owner 2026-12-10)

Owner (Thai, quoted): "การล็อคอินมีการเด้งหลุด ไม่แน่ใจว่ามีการตั้งเวลาหรือเปล่า เหมือนจะต้องหลุดทุกวัน วันละครั้งเลย
ถ้ามีช่วยแก้ไขหน่อย ถ้าจะให้ login ใหม่ทุกวันก็ให้ login ตอนเปิดโปรแกรมครั้งแรกของวัน เอาเป็นทุก 30 วันทีนึงก็ได้"

## Cause
- The staff login token (JWT) was signed with `expiresIn: '24h'` (`backend/src/auth/auth.module.ts`).
- Nothing renewed it. Exactly 24 hours after a login, the next API call answered 401 and the page went back to the
  login screen, often in the middle of work.
- No other timer signs staff out: the frontend auth store and the desktop client keep the token until a 401.

## Change
- `STAFF_LOGIN_TTL = '30d'`: a login now lasts 30 days from the moment of logging in. After that the login page
  appears once.
- `JWT_EXPIRES_IN` in the backend environment still overrides it (no shop sets it today).
- Logins still end at once when the password, PIN, role or permissions change, or the user is deactivated
  (`tokenVersion`, `jwt.strategy.ts`). Nothing about that changed.
- Tokens issued before the update keep their old 24 h end. The next login after the server update gets 30 days.
- Remote staff on `pos.<domain>`: Cloudflare Access has its own session length, set in the Cloudflare dashboard
  (`docs/staff-remote-access.md`). That is separate from this setting.

## Tests
- Backend e2e (`store-flow.e2e-spec.ts`): a login token's `exp - iat` = 30 days.
