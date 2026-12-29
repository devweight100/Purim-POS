# Server did not start again after an update (stale pid file)

Owner 2026-12-29: after updating to v1.5.44 from /monitor, the server program did not start again by itself. It had
to be started by hand on the server machine. Every earlier update had brought it back.

## Not caused by v1.5.44

Nothing in the update / restart path changed between v1.5.43 and v1.5.44. The files are `update-from-github.ps1`,
`install-server.ps1`, `purim-server.js` and the control panel `ServerControl.cs`. The 9 commits changed only
screens and the backend features listed in the release.

## Cause: a pid file left behind, and Windows reusing the number

1. The update stops the launcher with `node purim-server.js --stop`, which runs `taskkill /PID … /T /F`. A forced
   kill skips the launcher's exit handler, the only code that deleted `logs\purim-server.pid`. `--stop` itself never
   deleted it, so the file still named the old PID.
2. The update then runs `npm ci` and both builds for 5–10 minutes. These start hundreds of processes, and Windows
   gives the freed PID numbers to new programs.
3. At the end, `install-server.ps1` starts the tray control panel with `--autostart`. It starts the server only
   `if (!LauncherRunning())`. `LauncherRunning()` read the pid file and asked only "is a process with this PID
   alive?". When the old number now belonged to another program, the answer was yes, so the server was not started.
   `purim-server.js` had the same check ("เซิร์ฟเวอร์ทำงานอยู่แล้ว").
4. The script waited 2 minutes, printed "เซิร์ฟเวอร์ยังไม่ตอบ" in the log, and the update still finished. The new
   version was installed, but nothing was running.

Whether this happens depends only on whether Windows happened to reuse that number. That is why it showed up once
and on no earlier update.

## Fix

- **`purim-server.js`:**
  - `--stop` deletes the pid file.
  - `readPid()` trusts the file only when that PID is a `node.exe` (`tasklist /FI "PID eq n"`).
  - A start that finds a stale file deletes it and starts.
- **`ServerControl.cs` `LauncherRunning()`:** the process must also be named `node`.
- **`install-server.ps1`:**
  - Step 5 deletes the pid file after stopping.
  - At the end, if the server does not answer within 2 minutes of the control panel start, the script deletes the
    pid file, starts `start-server.cmd` directly and waits 2 more minutes.

## When the fix takes effect

- **From the next update on**, the update runs the new `install-server.ps1` and `purim-server.js`, and copies the new
  control panel before the restart. The updater script that starts the update is the old one, but it only downloads
  and copies files.
- **Until then**, if the server does not come back after an update, open "เปิดเซิร์ฟเวอร์ Purim POS" from the Start
  menu, or the tray icon → "เริ่มเซิร์ฟเวอร์".

## Checks

- `node --check` passes for `purim-server.js`.
- The `tasklist` CSV pattern was tested against node, svchost and "no task" lines.
- `ServerControl.cs` is compiled by the release workflow (`build-installers.ps1`, csc / C# 5). There is no compiler
  in the cloud session, so it was not compiled here. The change uses only `string.Equals` with
  `StringComparison.OrdinalIgnoreCase`, which this file already uses.
