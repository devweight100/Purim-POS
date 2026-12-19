# Desktop client: server screen (ตั้งค่าเชื่อมต่อเซิร์ฟเวอร์)

`desktop/connect-server.html` is where a client PC picks the server ("เครื่องแม่"). The address is stored as `serverUrl`
in `purim-pos-config.json` in the app's userData folder (on Windows `%APPDATA%\Purim POS\`, same folder as `purim-pos.log`).

## Ways to open it

| How | Mode |
|---|---|
| Ctrl+Shift+S, or menu "การแสดงผล & เมนู" → "🌐 ตั้งค่าเชื่อมต่อเซิร์ฟเวอร์ (Server Setup)" (Alt shows the menu bar) | manual |
| Start-up screen button "🌐 เลือกเครื่องแม่เอง" (`open-server-config`) | manual |
| Hang dialog button "เลือกเครื่องแม่" | manual |
| Start-up found no server, a server page did not load (`did-fail-load`, 25 s watchdog) | auto |

## The two modes (`desktop/connect-retry.js`)

- **auto**: the screen tests `http://localhost:3000` and the address in the box every 3 s and connects as soon as one
  answers, so a client switched on before the server PC still comes up by itself. The first touch on the address box
  (focus, typing, mouse down) or any button stops this for good; the badge then reads "ไม่เชื่อมต่ออัตโนมัติ…". An
  address the cashier is typing is never overwritten by the main process's `connection-failed` message.
- **manual**: nothing connects by itself. The form shows at once, the old address is selected (typing replaces it),
  and only "🔍 ทดสอบการเชื่อมต่อ", "🚀 บันทึกและเชื่อมต่อ" / Enter, or the LAN scan connect.

The main process passes the mode as `?mode=manual|auto` (`loadFile(..., { query: screenQuery(manual) })`); the page reads it
with `screenMode(location.search)`.

## Root cause of the 2026-12-19 owner bug

"Ctrl+Shift+S แล้วมันเด้งเลือกอัตโนมัติไวมาก": the screen always ran the 3 s retry. The box is filled with the saved
(old) address, and when moving to a new server the old one usually still answers, so within ≤ 3 s the screen saved the
old address again and went back to the POS before the new one could be typed. The menu path also did not stop the
start-up search (`autoConnectCancelled`) nor the 25 s page-load watchdog, which could replace the screen later.

Fix: manual mode for every path the cashier opens (`openServerScreenByUser`, which also sets `autoConnectCancelled`),
`loadConnectScreen` clears the load watchdog, and the auto retry stops on the first touch.

## Tests

`desktop/connect-retry.test.js` (`cd desktop && npm test`): mode parsing / main↔page round trip, auto connect order,
retry keeps going, a touch stops it for good (the old server is never reconnected), a touch during a running test wins,
the box is read at every tick. The page itself was checked in Chromium with a stubbed `electronAPI` (manual: no test
in 7 s, box focused + selected, Enter saves the typed address; auto: connects; auto + click: never connects).

## Not done

- No change to how the start-up search picks a server (saved address → this PC → LAN scan).
- Needs the new client installer on every client PC (desktop change).
