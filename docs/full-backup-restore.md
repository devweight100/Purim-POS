# Full backup and restore (ตั้งค่า > ระบบ > สำรองข้อมูล)

Owner (2026-12-16): "ทำปุ่ม backup ข้อมูลทั้งหมดในโปรแกรมให้หน่อย แล้วทำปุ่ม restore ไว้ให้ด้วยเอาไว้ใช้ในกรณีข้อมูลหาย
หรือย้ายเครื่อง server โดยข้อมูลจะต้องมาทั้งหมด" — a button that backs up everything, and a restore button for lost
data or for moving the server PC; everything must come back.

## What the owner sees

- **สำรองข้อมูลทั้งหมด** (green, ADMIN + MANAGER): makes one `purim-full-<db>-<time>.purimbak` file in `backend/backups`.
  For an ADMIN the browser then saves it straight to this computer. The off-site folder (if set) gets a copy too.
- **สำรองข้อมูลตอนนี้** (outline): the existing database-only `.dump` (same as the daily 23:30 automatic backup).
- **กู้คืนจากไฟล์...** (ADMIN): pick a `.purimbak` or `.dump` on this computer; it is uploaded to the server PC first.
- Every file in the list has a badge (ข้อมูลทั้งหมด / ก่อนกู้คืน / ไฟล์ที่อัปโหลด / ฐานข้อมูล / สำรองฉุกเฉิน) and the buttons
  ตรวจสอบไฟล์ (.dump), ดาวน์โหลด (ADMIN) and **กู้คืน** (ADMIN, .purimbak and .dump).
- Restore dialog (`frontend/src/components/settings/RestoreDialog.tsx`): upload progress → what the file holds
  (type, date, program version, counts of products / bills / customers / suppliers / POs / users / photos, last bill)
  → amber warning + checkbox "เข้าใจแล้ว..." + the admin's own password → steps with ticks until done →
  **เข้าสู่ระบบใหม่** (clears this machine's product cache, signs out, full reload). Keyboard: focus in the password,
  Enter starts only once the checkbox is ticked, Esc closes (not while uploading / restoring).

## Moving the server PC (the owner's case)

1. Old server: ตั้งค่า > ระบบ > **สำรองข้อมูลทั้งหมด** → the `.purimbak` file is saved (copy it to a USB drive).
2. New PC: install `Purim-POS-Server-Setup.exe` (same version or newer), sign in as admin (fresh install: admin/admin123).
3. ตั้งค่า > ระบบ > **กู้คืนจากไฟล์...** → choose the file → password → เริ่มกู้คืน. Everything comes back: every table,
   users and passwords, shop settings, LINE settings stored in the database, product photos and logos, backend `.env`
   settings (shop host names, remote access) and the signing key.
4. Not in the file (belongs to the machine, set up again): Cloudflare Tunnel / Tailscale service, GitHub update token
   (DPAPI, this Windows user only), static IP, Docker Desktop.

## File format (`.purimbak` = tar, `backend/src/server-control/tar-lite.ts`)

| entry | content |
|---|---|
| `database.dump` | `pg_dump -Fc` of the whole database (all tables, sequences, `_prisma_migrations`) |
| `uploads/...` | everything under `backend/uploads` (dot files skipped) |
| `config/.env` | backend `.env` |
| `config/.jwt-secret` | signing key (logins and online-shop sessions stay valid on the new server) |
| `manifest.json` (last) | `format: purim-full-backup`, `formatVersion: 1`, time, reason, app version (VERSION.json), migrations, counts, last sale, size + SHA-256 of every entry |

The file contains secrets (`.env`, signing key, password hashes): download is ADMIN only, through a 5-minute signed
link (`POST backups/:file/download-link` → `GET backup-download?t=`), so a large file goes straight to disk.

## Restore, step by step (`backend/src/server-control/full-backup.service.ts`)

Before anything stops: password check (bcrypt + `loginThrottle`), refused while an update or another restore runs, the
manifest is read and a backup made by a newer program (unknown migrations) is refused.

1. **check** — extract to `backups/.restore-<time>`, every entry's size + SHA-256 must match the manifest,
   `pg_restore --list` must read the dump. A damaged / cut-off file fails here; nothing has changed.
2. **lock** — maintenance mode (`maintenance.ts`, Nest middleware for every route): all `/api` requests answer 503
   except `GET /api/server-control/restore/status`. POS screens keep selling offline; the outbox sends later.
3. **safety** — a full backup of the current state, `...-before-restore.purimbak`. If it fails, nothing changes.
4. **database** — `pg_restore --no-owner --no-privileges --exit-on-error` into a NEW database `<db>_restore_tmp`;
   its migrations are compared with this program's again.
5. **swap** — `ALLOW_CONNECTIONS false`, terminate sessions, `<db>` → `<db>_before_restore` (previous one dropped),
   `<db>_restore_tmp` → `<db>`. The live database is never overwritten in place; on a failed rename the names are put back.
6. **migrate** — only when the backup is older: `scripts/prepare-database.js` (migrate deploy). Failure → swap back.
7. **files** (.purimbak only) — `uploads` → `uploads-before-restore`, the backup's photos take its place (copy over it if
   the folder is locked on Windows); `.jwt-secret` written (unless `JWT_SECRET` is set); `.env` merged by `mergeEnv`:
   keys from the backup win, except this machine's `DATABASE_URL, PORT, POS_PORT, POSTGRES_CONTAINER, PURIM_INSTALL_DIR,
   NODE_ENV, PG_TOOLS, JWT_SECRET_FILE, FRONTEND_INTERNAL_URL, TZ`; keys only on this machine are kept; old file kept as
   `.env.before-restore`. An audit log row `DATA_RESTORE` is written into the restored database.
8. **finish** — under the launcher (`PURIM_LAUNCHER=1`, set by `Installer/Server/setup/purim-server.js`) the backend
   exits and the launcher starts it again in ~3 s (fresh caches, restored signing key). Without it (dev, tests) Prisma
   reconnects and maintenance ends. Status is kept in `backups/.restore-status.json` so the dialog shows "done" after
   the restart; a restore cut off by a crash shows as failed (data untouched before the swap).

A `.dump` (daily automatic backup) restores the database only; photos and settings stay as they are.

Ways back after a restore: restore the `...-before-restore.purimbak` file, or (technical) rename `<db>_before_restore`.

## Other details

- Upload in 8 MB pieces (`restore/upload/start`, `PUT restore/upload/:id?offset=`, `.../finish`): Next.js buffers at
  most `proxyClientMaxBodySize` (10 MB) of a request body behind `proxy.ts` and silently cuts the rest — one big upload
  through the `/api` rewrite would arrive truncated. Pieces must arrive in order; sizes are checked; the 3 newest
  uploaded files are kept.
- Keeps the newest 5 full backups (`FULL_BACKUP_KEEP`) in `backend/backups` and in the off-site folder.
- `pg-tools.ts`: tools run inside the database container (`docker exec -i pos-purim-db ...`) on the shop server, or the
  local binaries with `PG_TOOLS=local` (CI, tests). The daily `.dump` backup and its verify now use the same async
  helper (they used a blocking `spawnSync` with a 60 s limit before).
- The scheduler skips the automatic backup while a restore runs.

## Tests

- Backend `test/full-backup.e2e-spec.ts` (needs `PG_TOOLS=local`; works on its own `<db>_fullbackup` database):
  file contents + manifest, inspect, cashier refused, signed download link, chunked upload (wrong offset refused,
  wrong extension refused), full restore (data, photos, `.env` merge, `_before_restore` kept, audit row), `.dump`
  restore, newer-program backup refused, older backup migrated, damaged file fails at "check", keeps 5, maintenance
  middleware, `mergeEnv`.
- Playwright `e2e/74-full-backup-restore.spec.ts` (last spec: it replaces the shared database with its own fresh copy):
  click → download → change data → choose the downloaded file → Enter without the tick does nothing → wrong password
  → restore → เข้าสู่ระบบใหม่ → data is the backup's.
- CI sets `PG_TOOLS=local` and installs `postgresql-client` for the backend and e2e jobs.

## Not done

- No automatic scheduled full backup (the daily automatic one stays database-only, small); use the button before
  moving or monthly.
- Restoring a backup from a NEWER program is refused (update the program first) — not converted.
