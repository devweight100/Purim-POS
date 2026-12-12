# Moving the server to a new Windows PC (runbook)

> **สรุปสำหรับเจ้าของร้าน:** เอกสารนี้คือขั้นตอนย้ายเครื่องแม่ไปเครื่อง Windows เครื่องใหม่ เขียนให้ AI agent (หรือช่าง) ทำตามได้ทีละขั้น
> ใช้สคริปต์ 2 ตัว: `migrate-export.ps1` รันที่เครื่องเดิม และ `migrate-import.ps1` รันที่เครื่องใหม่ ข้อมูลเครื่องเดิมไม่ถูกลบ ถ้ามีปัญหาย้อนกลับไปใช้เครื่องเดิมได้ทันที
> ให้ทำหลังปิดร้าน ใช้เวลาประมาณ 1–2 ชั่วโมง ระหว่างนั้นหน้าร้านขายไม่ได้
> **สิ่งที่เจ้าของต้องทำเอง:** ล็อกอิน Windows/Docker ครั้งแรก, ใส่ GitHub token สำหรับปุ่มอัปเดตใหม่, ตัดสินใจว่าจะลองขาย 1 บิลหรือไม่

---

## 0. For the AI agent: read this first

You are moving a **live** shop's server. The database holds real sales, stock and money. Follow these rules for the whole job:

1. **Never run two servers at the same time.** If both PCs serve on port 3000, cashier PCs can connect to either one and sales split between two databases, which cannot be merged. `migrate-export.ps1` pauses the old PC (stops the server, turns off its logon auto-start, disables its Cloudflare Tunnel). Do not start the old server again unless you are rolling back (§6).
2. **Never delete data on the old PC** (Docker container `pos-purim-db`, its volume, `C:\PurimPOS\backend\backups`). It is the rollback. Removing it is the owner's decision, weeks later (§7).
3. **The move folder holds secrets:** `backend\.env`, `backend\.jwt-secret` and `secrets\cloudflared-token.txt`. Keep it on a USB drive or local disk. Never upload it, paste its contents into chat, or commit it. Delete it when the move is done.
4. **Stop on any red `ไม่สำเร็จ` line.** Read the message and the log (`C:\PurimPOS\logs\migrate-*.log`), fix the cause, and re-run. Both scripts are safe to re-run. Do not work around a failed check, especially the row-count comparison.
5. **Talk to the owner in Thai**, short and plain. Ask before anything this runbook does not cover.

Facts you need:

| Item | Value |
|---|---|
| Install folder (both PCs) | `C:\PurimPOS` (installer default) |
| Database | PostgreSQL 16 in the Docker Desktop container `pos-purim-db`, db `pos_purim`, user `pos_admin`, host port 5433 |
| Ports | 3000 web app (LAN), 3001 API, 3080 online-shop gateway, 3090 staff-remote gateway |
| Scripts | `C:\PurimPOS\Installer\Server\setup\migrate-export.ps1`, `migrate-import.ps1` |
| Cashier PCs | Electron app. It tries the last server address, then this PC, then **scans the LAN** for port 3000 and saves what it finds |
| Things that are not in the database | `backend\.env` (settings such as `SHOP_PUBLIC_HOST`, `STAFF_REMOTE_HOST`, `CF_ACCESS_*`), `backend\.jwt-secret` (login token key), `backend\uploads` (product photos, banners, logo), Cloudflared Windows service (tunnel token), `update-token.dat` (GitHub token, encrypted with DPAPI for one Windows user: **cannot be copied**) |

Run every PowerShell command in **PowerShell opened with "Run as administrator"**.

---

## 1. Before move day: prepare the new PC (shop stays open)

1. Windows 10/11 64-bit with all Windows updates installed. Use the same Windows account that will stay signed in every day. The server starts when this user signs in; it is not a Windows service (see §8).
2. Settings:
   - Power: never sleep or hibernate on AC power.
   - Windows Update: set "Active hours" to cover shop hours.
   - Plug in a LAN cable, not Wi-Fi.
3. **IP address.** Ask the owner which option they want. Recommend option A.
   - **A: new PC gets its own fixed address** (DHCP reservation on the router, or a static IP). The cashier apps find it by LAN scan on move day. Phones and bookmarks that use the old IP must be updated.
   - **B: new PC takes the old PC's IP.** The cashier apps connect with no change. You can only set this after the old PC is off the network (do it during §4).
4. Download `Purim-POS-Server-Setup.exe` from the **latest** GitHub Release (`devweight100/Purim-POS` → Releases) and run it.
   - It installs Node.js and Docker Desktop. A restart is needed the first time. Then open Docker Desktop, accept its terms, and run Start → Purim POS Server → "ติดตั้งหรือซ่อมระบบ Purim POS".
   - At the end `http://localhost:3000/login` must open. The database on the new PC now holds demo data from the seed. That is expected: the import replaces it.
5. If the owner uses Tailscale (`Installer\Server\คู่มือเข้าดูจากนอกร้าน (Tailscale).txt`), install it on the new PC with the owner's account.
6. **Update the old PC to the same latest version:** open `/monitor` → "อัปเดตระบบ (GitHub)". This makes both PCs run the same migrations, and it puts `migrate-export.ps1` on the old PC.
   - Check: `C:\PurimPOS\VERSION.json` shows the same `version` on both PCs.
   - If the old PC cannot be updated, copy `migrate-export.ps1` from the new PC to the USB drive and run it from there with `-InstallDir C:\PurimPOS`. The import still works when the new PC's version is newer. It is refused when the new PC is older.

---

## 2. Move day, after closing: freeze the old PC

1. On **every** cashier PC, open the POS. If a yellow banner says "มีข้อมูลรอการยืนยัน — รอส่ง N", wait until it is gone, so offline bills reach the old server first. A bill still waiting on a cashier PC after the export is sent to the new server later. That works (it is idempotent), but it is cleaner to have none waiting.
2. Ask the cashiers to close their shifts (recommended). An open shift still moves and stays open on the new PC.
3. Close the Purim POS app on every cashier PC.
4. Plug in the USB drive (example `E:`) and on the **old PC** run:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File C:\PurimPOS\Installer\Server\setup\migrate-export.ps1 -OutDir E:\purim-move
   ```

   - Add `-IncludeBackups` to also copy `backend\backups`, the old automatic backups. This can be large. It is optional because the new PC starts its own backups.
   - Expected result: a green "ส่งออกข้อมูลเสร็จแล้ว" with the last bill time and counts. **Write down** the last bill time, products, bills and members it prints. The owner will check them on the new PC.
   - `E:\purim-move` now contains `database.dump`, `manifest.json`, `backend\` (.env, .jwt-secret, uploads) and possibly `secrets\cloudflared-token.txt`.
5. Optional: shut the old PC down. It will not start the server by itself any more.

---

## 3. Import on the new PC

1. Plug the USB drive into the new PC. Copy the folder to a local disk; it is faster and safer than reading from USB (example `C:\purim-move`).
2. Run:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File C:\PurimPOS\Installer\Server\setup\migrate-import.ps1 -FromDir C:\purim-move
   ```

   The script:
   - checks the dump's SHA-256 and that this version knows every migration;
   - backs up this PC's current (demo) database to `backend\backups\pre-migrate-*.dump`;
   - stops the server, re-creates `pos_purim` and restores in one transaction;
   - copies .env, .jwt-secret, uploads and backups;
   - runs `prepare-database.js`;
   - compares the row count of **every table** and the last bill time with the old PC;
   - starts the server and installs the Cloudflare Tunnel from the copied token (`-SkipTunnel` skips that).
   - Expected result: a green "ย้ายข้อมูลเข้าเครื่องแม่ใหม่เสร็จแล้ว และตรวจนับตรงกับเครื่องเดิม".
3. It refuses (`มีบิล/กะอยู่แล้ว`) when this PC's database already has bills or shifts, so a working database is never overwritten by mistake. Only add `-Force` if the owner confirms the new PC holds nothing to keep.

---

## 4. Point the shop at the new PC

1. **IP option B only:** turn the old PC off or unplug its network cable, then give the new PC the old IP and restart it. Check that `http://localhost:3000/login` opens.
2. Open the Purim POS app on each cashier PC. It tries the old address, then scans the LAN, finds the new PC and remembers it. If it shows the connect screen ("เชื่อมต่อระบบเซิร์ฟเวอร์"), press "สแกนหาเครื่องแม่ในวง LAN", or type `http://<new IP>:3000` and press "บันทึกและเชื่อมต่อ".
3. On each phone or tablet, update the bookmark to `http://<new IP>:3000/m`.

---

## 5. Verify with the owner (all must pass)

| # | Check | How |
|---|---|---|
| 1 | Login works | Same users and passwords as before. Users who were signed in stay signed in, because `.jwt-secret` was copied |
| 2 | Data is complete | Back office: the last bill matches the time written down in §2; product, bill and member counts match; today's report matches what the owner saw yesterday |
| 3 | Photos | Product photos, online-shop banners and the logo show |
| 4 | Every cashier PC | Connects, opens the POS, scans a barcode, test-prints a receipt / opens the drawer (printing runs on the cashier PCs, so nothing changes there) |
| 5 | Sale | **Ask the owner** whether to do one real test sale. It creates a real bill, stock movement and money entry, so a void would also be on record. Otherwise the first real sale tomorrow is the test: watch it |
| 6 | Online shop (if used) | From mobile data, not shop Wi-Fi: `https://<SHOP_PUBLIC_HOST>/shop` opens and `https://<SHOP_PUBLIC_HOST>/pos` gives Not Found. Send a LINE message to check the webhook / notifications |
| 7 | Staff remote (if `STAFF_REMOTE_HOST` is in .env) | Open `https://<STAFF_REMOTE_HOST>` from outside, log in through Cloudflare Access |
| 8 | Backups | ตั้งค่า > ระบบ → "สำรองข้อมูลตอนนี้" creates a `.dump` file, not `.json`. Set the off-site backup folder again if the import warned that it does not exist on this PC |
| 9 | Update button | `/monitor` → "อัปเดตระบบ (GitHub)": the owner pastes the GitHub read-only token again (the old one was encrypted for the old PC) |
| 10 | Restart test | Restart the new PC and sign in. Docker Desktop and the server tray icon start by themselves, and `http://localhost:3000/login` opens within a few minutes |

When all pass, delete the move folder from the USB drive and from `C:\purim-move`.

---

## 6. Rollback (the new PC has a problem)

Only before the shop has sold on the new PC. After that, sales on the new PC would be lost by going back.

1. New PC: close Purim POS Server (tray icon → stop, or run `node C:\PurimPOS\Installer\Server\setup\purim-server.js --stop`). If the tunnel was installed there, run `setup-cloudflare-tunnel.ps1 -Uninstall`.
2. Old PC (switch it back on and connect it to the network, if it was off):

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File C:\PurimPOS\Installer\Server\setup\migrate-export.ps1 -Undo
   ```

   This restores the logon auto-start, re-enables and starts the Cloudflared service, and starts the server.
3. Cashier apps find the old PC again on their next start (or use "สแกนหาเครื่องแม่ในวง LAN" on the connect screen).

---

## 7. After the move

- Keep the old PC and its data **untouched for at least 2 weeks**. Then, with the owner's OK, it can be wiped or reused.
- If the old PC will be used for something else, do **not** run `migrate-export.ps1 -Undo` on it, and do not open the Purim POS Server program there.
- Add a dated entry to `PROJECT_STATUS.md` noting the date of the move and the new PC. Never write the new IP's secrets or tokens.

---

## 8. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Docker ยังไม่ทำงาน` | Open Docker Desktop, wait for "Engine running", re-run |
| Export: `พอร์ต 3000 ยังเปิดอยู่` | Another Purim POS window or dev server is still running: close it (Task Manager → node.exe of Purim POS), re-run |
| Import: `ไฟล์ database.dump ไม่ตรงกับตอนส่งออก` | The copy is damaged: copy the folder again from the USB drive (or export again on the old PC into a new empty folder) |
| Import: `ฐานข้อมูลเครื่องเดิมใหม่กว่าโปรแกรมเครื่องนี้` | Install the latest Server Setup on the new PC, re-run |
| Import: `pg_restore ไม่สำเร็จ` | Nothing is half-restored (single transaction). Read the error above it, fix, re-run |
| Import: `จำนวนข้อมูลไม่ตรงกับเครื่องเดิม` | **Do not open the shop on the new PC.** Keep the log, tell the owner, and investigate (usually the wrong folder or an old export). Re-export from the old PC if needed: `-Undo` first, then export into a new folder |
| Cashier app keeps showing the old IP / "ไม่พบเครื่องแม่" | Firewall on the new PC: re-run "ติดตั้งหรือซ่อมระบบ Purim POS" (opens TCP 3000 for the LAN). Or type the new address on the connect screen |
| Online shop 502 / unreachable | `Get-Service Cloudflared` on the new PC must be Running. On the old PC it must be Stopped/Disabled. Two connectors with one token share the traffic |
| Backup creates `.json` instead of `.dump` | The backend cannot run `docker exec pos-purim-db`: Docker is not running, or the container has another name |

## 9. What the scripts do not do (by design)

- They do not delete anything on the old PC, and they never remove the Docker volume.
- They do not move the GitHub update token (DPAPI, tied to the old Windows user), Tailscale, printers or Windows settings.
- They do not change any code path of the running app; the database is copied with `pg_dump -Fc` / `pg_restore` of the same PostgreSQL 16 image.
- Verified 2026-12-12 on Linux with PostgreSQL 16: a database filled by the full backend e2e suite (60 tables, 614 bills, triggers on claims) was dumped, restored into a fresh database with the same flags, and `prepare-database.js` was run. Every table's row count, trigger/function/view counts, sequence values and a full-row checksum of `orders` were identical. The PowerShell scripts parse cleanly (the CI parser check); they have **not** been run on real Windows yet. Watch the first real run closely.
