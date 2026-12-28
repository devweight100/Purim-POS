const { app, BrowserWindow, ipcMain, globalShortcut, net, Menu, dialog, nativeImage, session, clipboard } = require('electron');
const { copyPngToClipboard } = require('./copy-image');
const path = require('path');
const { startUrl, posUrl, appUrl, backOfficeUrl } = require('./start-url');
const { DESKTOP_SHORTCUTS } = require('./menu-shortcuts');
const { screenQuery } = require('./connect-retry');
const fs = require('fs');
const http = require('http');
const os = require('os');

let mainWindow = null;
// keeps the keyboard on the POS page after print / drawer jobs (focus-keeper.js, docs/pos-scan-window-focus.md)
const { createFocusKeeper } = require('./focus-keeper');
let focusKeeper = null;
let autoConnectCancelled = false;

// Persistent configuration path in userData
const configPath = path.join(app.getPath('userData'), 'purim-pos-config.json');

// Diagnostic log (userData/purim-pos.log, rotated at 1 MB): what the app tried and what failed,
// so a stuck screen at the shop can be explained afterwards.
const logPath = path.join(app.getPath('userData'), 'purim-pos.log');
function log(...parts) {
  const line = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ');
  console.log(line);
  try {
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 1024 * 1024) fs.renameSync(logPath, logPath + '.old');
    fs.appendFileSync(logPath, `${new Date().toISOString()} ${line}${os.EOL}`);
  } catch (e) { /* logging must never break the app */ }
}

log(`[Boot] Purim POS ${app.getVersion()} starting (pid ${process.pid}, ${process.platform} ${os.release()})`);

// Any start-up error must be visible: a message box with the error and the log file, never a
// silently missing window.
function reportFatal(where, err) {
  const msg = (err && (err.stack || err.message)) || String(err);
  log(`[Error] ${where}: ${msg}`);
  try {
    if (app.isReady()) {
      dialog.showErrorBox('ร้านปุริม POS เกิดข้อผิดพลาด', `${where}\n\n${(err && err.message) || err}\n\nบันทึกการทำงาน: ${logPath}`);
    }
  } catch (e) { /* nothing more we can do */ }
}
process.on('uncaughtException', (err) => reportFatal('ข้อผิดพลาดในโปรแกรม', err));
process.on('unhandledRejection', (err) => log(`[Error] unhandled promise: ${(err && err.message) || err}`));

function loadConfig() {
  try {
    if (fs.existsSync(configPath)) {
      const data = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(data);
      // Migrate obsolete hardcoded dev IP (192.168.1.131)
      if (parsed.serverUrl && parsed.serverUrl.includes('192.168.1.131')) {
        parsed.serverUrl = 'http://localhost:3000';
        saveConfig(parsed);
      }
      return parsed;
    }
  } catch (err) {
    console.error('Error loading config:', err);
  }
  return {
    serverUrl: 'http://localhost:3000',
    printerName: '',
    kickMethod: 'auto'
  };
}

function saveConfig(updates) {
  try {
    const current = loadConfig();
    const next = { ...current, ...updates };
    fs.writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf8');
    return next;
  } catch (err) {
    console.error('Error saving config:', err);
    return loadConfig();
  }
}

// Graphics: some shop PCs (mini PCs with old Intel/AMD drivers) show a white, frozen window with
// hardware acceleration.
// Off by default: a POS screen does not need it, and on shop mini PCs it is the usual cause of a
// white/frozen or missing window. `disableGpu: false` in the config (button on the start screen)
// turns it back on; `--disable-gpu` always forces it off.
const gpuDisabled = loadConfig().disableGpu !== false || process.argv.includes('--disable-gpu');
if (gpuDisabled) app.disableHardwareAcceleration();
log(`[Start] app ${app.getVersion()} gpu=${gpuDisabled ? 'off' : 'on'} platform=${process.platform} ${os.release()}`);

/** Next start without hardware acceleration. Never restarts the app on its own: Chromium already
 *  recovers from a GPU crash (falls back to software drawing), and an automatic relaunch that
 *  fails leaves the cashier with no window at all. */
function rememberGpuOff(reason) {
  if (gpuDisabled || loadConfig().disableGpu === true) return;
  log(`[GPU] hardware acceleration will be off from the next start: ${reason}`);
  saveConfig({ disableGpu: true });
}

/** Restart the app, asked by the user (button or dialog). */
function restartApp(disableGpu) {
  log(`[Restart] by user${disableGpu === undefined ? '' : `, gpu ${disableGpu ? 'off' : 'on'}`}`);
  if (disableGpu !== undefined) saveConfig({ disableGpu: Boolean(disableGpu) });
  app.relaunch();
  app.quit();
}

// Is a Purim POS server answering at this URL? Asks /api/version (served by the frontend and
// proxied to the backend), so another program on port 3000 or a server whose backend is down
// is not mistaken for a working shop server.
function checkServerPos(url, timeoutMs = 1200) {
  return new Promise((resolve) => {
    try {
      const clean = (url || '').trim().replace(/\/+$/, '');
      if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
        return resolve({ ok: false, error: 'URL ไม่ถูกต้อง' });
      }
      const parsed = new URL(clean);
      const req = http.request({
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: '/api/version',
        method: 'GET',
        timeout: timeoutMs
      }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { if (body.length < 4096) body += chunk; });
        res.on('end', () => {
          const isPurim = res.statusCode === 200 && /"(source|running)"/.test(body);
          resolve({
            ok: isPurim,
            status: res.statusCode,
            error: isPurim ? undefined : (res.statusCode === 200 ? 'ไม่ใช่เครื่องแม่ Purim POS' : `เครื่องแม่ตอบ ${res.statusCode} (ระบบหลังบ้านอาจยังไม่พร้อม)`),
          });
        });
        res.on('error', (err) => resolve({ ok: false, error: err.message }));
      });
      req.on('error', (err) => resolve({ ok: false, error: err.message }));
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, error: 'หมดเวลาเชื่อมต่อ (Timeout)' });
      });
      req.end();
    } catch (err) {
      resolve({ ok: false, error: err.message });
    }
  });
}

// Get non-internal IPv4 addresses of this machine
function getLocalIps() {
  const ifaces = os.networkInterfaces();
  const list = [];
  for (const name of Object.keys(ifaces)) {
    for (const item of ifaces[name]) {
      if (item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254')) {
        list.push(item.address);
      }
    }
  }
  return list;
}

// Concurrently scan local subnet /24 on port 3000 to find any Purim POS server
async function scanSubnetForServer(port = 3000, onProgress) {
  const ips = getLocalIps();
  const found = [];

  // Check localhost first (50ms)
  const localCheck = await checkServerPos(`http://localhost:${port}`, 600);
  if (localCheck.ok) found.push(`http://localhost:${port}`);

  // Check machine's own IP next (50ms)
  for (const ip of ips) {
    const check = await checkServerPos(`http://${ip}:${port}`, 600);
    if (check.ok && !found.includes(`http://${ip}:${port}`)) {
      found.push(`http://${ip}:${port}`);
    }
  }
  if (found.length > 0) return found;

  // Scan /24 subnets in batches of 30 hosts
  for (const localIp of ips) {
    const parts = localIp.split('.');
    if (parts.length !== 4) continue;
    const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
    const allHosts = Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`);
    const batchSize = 30;

    for (let i = 0; i < allHosts.length; i += batchSize) {
      const batch = allHosts.slice(i, i + batchSize);
      if (onProgress) onProgress(Math.min(i + batchSize, allHosts.length), allHosts.length);
      const results = await Promise.all(
        batch.map(async (host) => {
          const res = await checkServerPos(`http://${host}:${port}`, 400);
          return res.ok ? `http://${host}:${port}` : null;
        })
      );
      for (const hit of results) {
        if (hit && !found.includes(hit)) found.push(hit);
      }
      if (found.length > 0) return found;
    }
  }
  return found;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    title: 'ร้านปุริม POS',
    // the shop's rainbow "P" (also the .exe / shortcut icon via package.json build.win.icon; docs/app-icon.md)
    icon: path.join(__dirname, 'build', 'icon.ico'),
    backgroundColor: '#0f172a',
    // No menu bar on screen; its shortcuts (F11, Ctrl+R, Ctrl+Shift+1/2/H/S ...) still work, Alt shows it
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false // Allow loading LAN resources
    }
  });

  focusKeeper = createFocusKeeper({ BrowserWindow, getMain: () => mainWindow, log: (s) => log(s) });
  focusKeeper.attach(mainWindow);

  mainWindow.maximize();
  mainWindow.show();
  log('[Window] main window shown');

  // Start-up screen (steps, version, log file, buttons); the server-search screen only appears
  // when no server is found
  mainWindow.loadFile(path.join(__dirname, 'splash.html'))
    .then(() => log('[Window] start-up screen loaded'))
    .catch((err) => {
      // ERR_ABORTED: the POS page replaced the start-up screen before it finished (server found fast)
      if (err && (err.code === 'ERR_ABORTED' || err.errno === -3)) return;
      log(`[Window] start-up screen failed: ${err && err.message}`);
    });
  autoConnectOrShowScreen().catch((err) => reportFatal('ค้นหาเครื่องแม่ไม่สำเร็จ', err));

  // once the shop screen is up, offer a newer app version if the server has one
  mainWindow.webContents.on('did-finish-load', () => {
    const url = mainWindow && mainWindow.webContents.getURL();
    if (url && url.startsWith('http')) setTimeout(() => promptAppUpdateIfAny().catch(() => undefined), 5000);
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // Only a failed main page means the server is unreachable. Sub-frames (printing, previews)
    // and aborted navigations (-3) must not throw the cashier back to the search screen.
    if (!isMainFrame || errorCode === -3) return;
    if (String(validatedURL || '').startsWith('file:')) return;
    log(`[Load] failed ${validatedURL} (${errorCode}: ${errorDescription})`);
    showConnectScreen(`เปิดหน้าจากเครื่องแม่ไม่สำเร็จ (${errorDescription || errorCode})`);
  });

  // A crashed page: reload it (and say so in the log) instead of leaving a white window
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    log(`[Crash] page process gone: ${details.reason} (${details.exitCode})`);
    if (details.reason === 'clean-exit') return;
    setTimeout(() => {
      if (!mainWindow) return;
      const url = mainWindow.webContents.getURL();
      if (url && url.startsWith('http')) mainWindow.reload(); else autoConnectOrShowScreen();
    }, 1000);
  });

  // A frozen page (the white-screen case): Electron's own 'unresponsive' event needs keyboard or
  // mouse input, so the page is also pinged every 5 s. Frozen for ~15 s -> the main process (which
  // still works) asks the cashier what to do; nothing restarts silently.
  let hangHandled = false;
  const onHang = async (why) => {
    if (hangHandled || !mainWindow) return;
    hangHandled = true;
    log(`[Hang] ${why}`);
    rememberGpuOff(why);
    const buttons = gpuDisabled
      ? ['โหลดหน้าใหม่', 'เลือกเครื่องแม่', 'รอต่อ']
      : ['เปิดโปรแกรมใหม่แบบไม่ใช้การ์ดจอ', 'เลือกเครื่องแม่', 'รอต่อ'];
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'ร้านปุริม POS ไม่ตอบสนอง',
      message: 'หน้าจอค้าง (ไม่ตอบสนองนานกว่า 15 วินาที)',
      detail: `${gpuDisabled ? 'โหลดหน้าใหม่ หรือเลือกเครื่องแม่ใหม่' : 'มักเกิดจากการ์ดจอของเครื่องนี้ แนะนำให้เปิดโปรแกรมใหม่แบบไม่ใช้การ์ดจอ'}\nบันทึกการทำงาน: ${logPath}`,
      buttons,
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    log(`[Hang] user chose: ${buttons[response]}`);
    if (response === 0) {
      if (!gpuDisabled) return restartApp(true);
      try { mainWindow.webContents.forcefullyCrashRenderer(); } catch (e) { /* ignore */ }
    } else if (response === 1) {
      showConnectScreen('หน้าขายค้าง เลือกเครื่องแม่แล้วกด "เชื่อมต่อ" อีกครั้ง', { manual: true });
    }
    setTimeout(() => { hangHandled = false; }, 30000);
  };
  let unresponsiveTimer = null;
  mainWindow.on('unresponsive', () => {
    log('[Hang] window reported not responding');
    if (!unresponsiveTimer) unresponsiveTimer = setTimeout(() => { unresponsiveTimer = null; onHang('window not responding for 15 s'); }, 15000);
  });
  mainWindow.on('responsive', () => {
    if (unresponsiveTimer) { clearTimeout(unresponsiveTimer); unresponsiveTimer = null; log('[Hang] window responding again'); }
  });
  let missedPings = 0;
  const heartbeat = setInterval(async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return clearInterval(heartbeat);
    const wc = mainWindow.webContents;
    if (wc.isLoading() || !String(wc.getURL()).startsWith('http')) { missedPings = 0; return; }
    const alive = await Promise.race([
      wc.executeJavaScript('1').then(() => true).catch(() => true),
      new Promise((r) => setTimeout(() => r(false), 4000)),
    ]);
    missedPings = alive ? 0 : missedPings + 1;
    if (!alive) log(`[Hang] page did not answer (${missedPings})`);
    if (missedPings >= 3) { missedPings = 0; onHang('page frozen for about 15 s'); }
  }, 5000);

  mainWindow.on('close', flushPageStorage);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/** Text under the spinner on the start-up screen. */
function splashMessage(text) {
  log(`[Splash] ${text}`);
  if (!mainWindow) return;
  const url = mainWindow.webContents.getURL();
  if (url && !url.startsWith('file:')) return;
  mainWindow.webContents
    .executeJavaScript(`(function(){if(window.addStep){window.addStep(${JSON.stringify(text)});return;}var e=document.getElementById('msg');if(e)e.textContent=${JSON.stringify(text)};})()`)
    .catch(() => undefined);
}

// A page from the server that does not finish loading must not leave a white screen forever
let loadWatchdog = null;
let loadWatchId = 0;
function watchPageLoad(url) {
  if (loadWatchdog) clearTimeout(loadWatchdog);
  const started = Date.now();
  const id = ++loadWatchId;
  loadWatchdog = setTimeout(() => {
    loadWatchdog = null;
    log(`[Load] ${url} did not finish loading in 25 s`);
    showConnectScreen(`เปิดหน้า ${url} ไม่สำเร็จภายใน 25 วินาที เครื่องแม่อาจกำลังเริ่มระบบหรือเครือข่ายช้า กด "เชื่อมต่อ" เพื่อลองใหม่`);
  }, 25000);
  if (mainWindow) {
    mainWindow.webContents.once('did-finish-load', () => {
      if (id !== loadWatchId) return;
      if (loadWatchdog) { clearTimeout(loadWatchdog); loadWatchdog = null; }
      log(`[Load] ${mainWindow ? mainWindow.webContents.getURL() : url} loaded in ${Date.now() - started} ms`);
    });
  }
}

// Startup: last server that worked first (generous timeout + retries: the server may still be
// starting), then this machine, then an automatic LAN scan. Only if all fail: search screen.
async function autoConnectOrShowScreen() {
  if (!mainWindow) return;
  autoConnectCancelled = false;
  const config = loadConfig();
  const tried = new Set();
  let lastError = '';
  const tryUrl = async (url, timeoutMs, label) => {
    if (!url) return false;
    if (autoConnectCancelled) return true; // stop: the user is choosing the server
    const clean = url.replace(/\/+$/, '');
    if (label) splashMessage(label);
    const res = await checkServerPos(clean, timeoutMs);
    tried.add(clean);
    if (!res.ok) { lastError = `${clean}: ${res.error || res.status}`; log(`[AutoConnect] ${lastError}`); }
    if (res.ok && !autoConnectCancelled) {
      log(`[AutoConnect] server found at: ${clean}`);
      splashMessage(`พบเครื่องแม่ ${clean} กำลังเปิดโปรแกรม...`);
      saveConfig({ serverUrl: clean });
      loadStartScreen(clean);
      return true;
    }
    return false;
  };

  if (config.serverUrl) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await tryUrl(config.serverUrl, 4000, `กำลังเชื่อมต่อเครื่องแม่ ${config.serverUrl} (ครั้งที่ ${attempt + 1}/3)`)) return;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (!tried.has('http://localhost:3000') && (await tryUrl('http://localhost:3000', 1500, 'กำลังตรวจหาเครื่องแม่ในเครื่องนี้...'))) return;
  for (const ip of getLocalIps()) {
    const u = `http://${ip}:3000`;
    if (!tried.has(u) && (await tryUrl(u, 1500, `กำลังตรวจหาเครื่องแม่ที่ ${ip}...`))) return;
  }
  try {
    const found = await scanSubnetForServer(3000, (done, total) => splashMessage(`กำลังสแกนหาเครื่องแม่ในวง LAN... ${done}/${total}`));
    if (found && found.length > 0 && (await tryUrl(found[0], 4000))) return;
  } catch (err) {
    log(`[AutoConnect] scan failed: ${err && err.message}`);
  }
  if (!autoConnectCancelled) showConnectScreen(lastError ? `ไม่พบเครื่องแม่ (${lastError})` : 'ไม่พบเครื่องแม่ในวง LAN');
}

/**
 * Server-search screen, with the reason it is shown. Automatic by default (it connects by itself once the server
 * answers); { manual: true } when the cashier chose to pick the server (connect-retry.js).
 */
function showConnectScreen(reason, { manual = false } = {}) {
  if (!mainWindow) return;
  if (loadWatchdog) { clearTimeout(loadWatchdog); loadWatchdog = null; }
  const config = loadConfig();
  if (reason) log(`[Connect] showing server screen: ${reason}`);
  mainWindow.webContents.once('did-finish-load', () => {
    if (mainWindow && mainWindow.webContents) {
      mainWindow.webContents.send('connection-failed', {
        localIps: getLocalIps(),
        lastUrl: config.serverUrl || 'http://localhost:3000',
        reason: reason || '',
        logPath,
      });
    }
  });
  loadConnectScreen({ manual });
}

/** Open a server page (watchdog: a page that does not finish loading shows the server screen). */
function openServerUrl(targetUrl) {
  if (!mainWindow) return;
  log(`[Load] opening ${targetUrl}`);
  watchPageLoad(targetUrl);
  mainWindow.loadURL(targetUrl).catch((err) => {
    // an interrupted navigation (ERR_ABORTED) is not a dead server
    if (err && (err.code === 'ERR_ABORTED' || err.errno === -3)) return;
    showConnectScreen();
  });
}

/**
 * Start screen (/start: หน้าขาย (POS) / หลังบ้าน) of the server: after the automatic connection and after
 * "เชื่อมต่อ" on the server screen. The page sends POS-only users and offline selling devices straight to the POS.
 */
function loadStartScreen(customUrl) {
  if (!mainWindow) return;
  openServerUrl(startUrl(customUrl || loadConfig().serverUrl));
}

/** Ctrl+Shift+1 / menu "หน้าขาย": the POS directly. */
function loadPosScreen(customUrl) {
  if (!mainWindow) return;
  openServerUrl(posUrl(customUrl || loadConfig().serverUrl));
}

function loadRouteScreen(route) {
  if (!mainWindow) return;
  openServerUrl(appUrl(loadConfig().serverUrl, route));
}

/** Ctrl+Shift+2 / menu: the user's first back-office page (dashboard, or the first page they may open). */
function loadDashboardScreen() {
  if (!mainWindow) return;
  openServerUrl(backOfficeUrl(loadConfig().serverUrl));
}

/**
 * Server screen. manual = the cashier opened it to change the server (Ctrl+Shift+S, menu, "เลือกเครื่องแม่เอง"):
 * nothing connects by itself there, otherwise the old server (still in the box and usually still up) was
 * reconnected within 3 s, before the new address could be typed.
 */
function loadConnectScreen({ manual = false } = {}) {
  if (!mainWindow) return;
  if (loadWatchdog) { clearTimeout(loadWatchdog); loadWatchdog = null; }
  mainWindow.loadFile(path.join(__dirname, 'connect-server.html'), { query: screenQuery(manual) });
}

/** The cashier asked for the server screen: stop the start-up search and open it in manual mode. */
function openServerScreenByUser(from) {
  autoConnectCancelled = true;
  log(`[Connect] server screen opened by user (${from})`);
  loadConnectScreen({ manual: true });
}

function setupAppMenu() {
  const template = [
    {
      label: 'ระบบขาย & หลังบ้าน',
      submenu: [
        {
          label: '🏠 หน้าเริ่มต้น (เลือก หน้าขาย / หลังบ้าน)',
          accelerator: DESKTOP_SHORTCUTS.start,
          click: () => loadStartScreen()
        },
        {
          label: '🛒 หน้าขายหน้าร้าน (POS)',
          accelerator: DESKTOP_SHORTCUTS.pos,
          click: () => loadPosScreen()
        },
        {
          label: '📊 หลังบ้าน (แดชบอร์ด หรือหน้าแรกที่มีสิทธิ์)',
          accelerator: DESKTOP_SHORTCUTS.backOffice,
          click: () => loadDashboardScreen()
        },
        { type: 'separator' },
        {
          label: '📦 จัดการสินค้า & ราคา (Products)',
          accelerator: DESKTOP_SHORTCUTS.products,
          click: () => loadRouteScreen('/products')
        },
        {
          label: '🏢 คลังสินค้า & สต็อก (Inventory)',
          accelerator: DESKTOP_SHORTCUTS.inventory,
          click: () => loadRouteScreen('/inventory')
        },
        {
          label: '📋 รายงานยอดขาย & ธุรกิจ (Reports)',
          accelerator: DESKTOP_SHORTCUTS.reports,
          click: () => loadRouteScreen('/reports')
        },
        {
          label: '🚚 จัดซื้อ & ใบสั่งซื้อ PO',
          click: () => loadRouteScreen('/purchase-orders')
        },
        {
          label: '⚙️ ตั้งค่าระบบ (Settings)',
          click: () => loadRouteScreen('/settings')
        },
        { type: 'separator' },
        {
          label: 'ออกจากโปรแกรม',
          role: 'quit'
        }
      ]
    },
    {
      label: 'การแสดงผล & เมนู',
      submenu: [
        {
          label: '🔄 โหลดหน้าจอใหม่ (Reload; F5 ในหน้าขาย = รีเฟรชข้อมูล)',
          accelerator: DESKTOP_SHORTCUTS.reload,
          click: () => { if (mainWindow) mainWindow.reload(); }
        },
        {
          label: '🖥️ สลับเต็มจอ (Toggle Fullscreen)',
          accelerator: DESKTOP_SHORTCUTS.fullscreen,
          click: () => {
            if (mainWindow) mainWindow.setFullScreen(!mainWindow.isFullScreen());
          }
        },
        { type: 'separator' },
        {
          label: '🌐 ตั้งค่าเชื่อมต่อเซิร์ฟเวอร์ (Server Setup)',
          accelerator: DESKTOP_SHORTCUTS.serverSetup,
          click: () => openServerScreenByUser('menu')
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
  if (mainWindow) mainWindow.setMenuBarVisibility(false);
}

// ─────────────────────────────────────────────────────────────
// IPC Handlers
// ─────────────────────────────────────────────────────────────

ipcMain.handle('get-app-version', () => app.getVersion());
// POS "คัดลอกรูปบิล": the bill picture (PNG data URL) onto the system clipboard (copy-image.js)
ipcMain.handle('copy-image', (_e, dataUrl) => copyPngToClipboard(dataUrl, { clipboard, nativeImage }));
ipcMain.handle('get-start-info', () => ({ version: app.getVersion(), logPath, gpu: gpuDisabled ? 'off' : 'on' }));
ipcMain.handle('restart-app', (event, disableGpu) => { restartApp(disableGpu); return true; });
ipcMain.handle('quit-app', () => { log('[Quit] by user'); app.quit(); return true; });

// ---- App update from the server (Installer/Client on the server machine) ----
const { checkForUpdate, downloadAndInstall } = require('./app-updater');
let updatePrompted = false;
let updating = false;

async function runAppUpdate() {
  if (updating) return { started: false, error: 'กำลังอัปเดตอยู่แล้ว' };
  updating = true;
  try {
    const res = await downloadAndInstall(loadConfig().serverUrl, {
      onProgress: (p) => { if (mainWindow) mainWindow.setProgressBar(p); },
    });
    return res;
  } catch (err) {
    updating = false;
    if (mainWindow) mainWindow.setProgressBar(-1);
    if (mainWindow) dialog.showMessageBox(mainWindow, { type: 'error', title: 'อัปเดตแอปไม่สำเร็จ', message: String(err && err.message || err) });
    return { started: false, error: String(err && err.message || err) };
  }
}

async function promptAppUpdateIfAny() {
  if (updatePrompted || !mainWindow) return;
  updatePrompted = true;
  const res = await checkForUpdate(loadConfig().serverUrl);
  if (!res.available || !mainWindow) return;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    buttons: ['อัปเดตเลย', 'ภายหลัง'],
    defaultId: 0,
    cancelId: 1,
    title: 'มีแอปเวอร์ชันใหม่',
    message: `มีแอป ร้านปุริม POS เวอร์ชันใหม่ ${res.latest.version}`,
    detail: `เครื่องนี้ใช้เวอร์ชัน ${res.current}\nใช้เวลาประมาณ 1 นาที แอปจะปิดแล้วเปิดใหม่เอง (Windows อาจถามสิทธิ์ผู้ดูแล)\nอัปเดตภายหลังได้ที่ เมนูเวอร์ชัน (มุมล่างซ้าย) > อัปเดตแอปเครื่องนี้`,
  });
  if (response === 0) runAppUpdate();
}

ipcMain.handle('app-update-check', () => checkForUpdate(loadConfig().serverUrl));
ipcMain.handle('app-update-install', () => runAppUpdate());

ipcMain.handle('get-server-url', () => {
  const config = loadConfig();
  return config.serverUrl || 'http://localhost:3000';
});

ipcMain.handle('save-server-url', (event, url) => {
  return saveConfig({ serverUrl: url.trim().replace(/\/+$/, '') });
});

// This machine's sales-terminal id (the server keys the open shift and the cash drawer on it). Kept in the config
// file, not only in the page's localStorage: storage the page wrote shortly before the app ended without a clean
// shutdown (crash, power off, killed) is lost, and a new id meant "no open shift" -> count the float again (BUG-03).
const TERMINAL_ID_RE = /^[A-Za-z0-9_-]{8,100}$/;
ipcMain.on('terminal-id-get', (event) => {
  const id = loadConfig().terminalId;
  event.returnValue = typeof id === 'string' && TERMINAL_ID_RE.test(id) ? id : null;
});
ipcMain.on('terminal-id-set', (event, id) => {
  const ok = typeof id === 'string' && TERMINAL_ID_RE.test(id);
  if (ok && loadConfig().terminalId !== id) {
    saveConfig({ terminalId: id });
    log(`[Terminal] id saved ${id.slice(0, 6)}...`);
  }
  event.returnValue = ok;
});

/** Write the page's localStorage / IndexedDB to disk now (login, cart, cached shift survive an abrupt end). */
function flushPageStorage() {
  if (!app.isReady()) return;
  try {
    session.defaultSession.flushStorageData();
  } catch (err) {
    log(`[Storage] flush failed: ${err && err.message}`);
  }
}
setInterval(flushPageStorage, 10000).unref();
app.on('before-quit', flushPageStorage);

ipcMain.handle('get-config', () => {
  return loadConfig();
});

ipcMain.handle('save-config', (event, updates) => {
  return saveConfig(updates);
});

ipcMain.handle('get-local-ips', () => {
  return getLocalIps();
});

ipcMain.handle('scan-network', async () => {
  return await scanSubnetForServer(3000);
});

ipcMain.handle('set-gpu-disabled', (event, disabled) => { restartApp(Boolean(disabled)); return true; });

ipcMain.handle('test-server-url', async (event, url) => {
  return await checkServerPos(url, 3000);
});

ipcMain.handle('load-pos-screen', (event, customUrl) => {
  // server screen "เชื่อมต่อ": through the start screen like the automatic connection
  loadStartScreen(customUrl);
  return true;
});

ipcMain.handle('open-server-config', () => {
  openServerScreenByUser('button'); // the cashier chose to pick the server: stop the background search
  return true;
});

ipcMain.handle('toggle-fullscreen', () => {
  if (mainWindow) {
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
  }
});

ipcMain.handle('reload-app', () => {
  if (mainWindow) {
    mainWindow.reload();
  }
});

// Hardware: Get installed printers in Windows
ipcMain.handle('get-printers', async () => {
  if (!mainWindow) return [];
  try {
    return await mainWindow.webContents.getPrintersAsync();
  } catch (err) {
    console.error('Error fetching printers:', err);
    return [];
  }
});

// Helper: Smart printer detection
async function resolvePrinterDevice(requestedName) {
  try {
    let printers = [];
    if (mainWindow && mainWindow.webContents) {
      printers = await mainWindow.webContents.getPrintersAsync();
    }
    if (!printers || printers.length === 0) {
      return requestedName || '';
    }

    // 1. If requestedName is specified, check exact or partial match
    if (requestedName && requestedName.trim()) {
      const clean = requestedName.trim().toLowerCase();
      const exact = printers.find(p => p.name.toLowerCase() === clean);
      if (exact) return exact.name;

      const partial = printers.find(p => p.name.toLowerCase().includes(clean));
      if (partial) return partial.name;
    }

    // 2. Look for EPSON TM-T82 or Thermal Receipt printers
    const epsonT82 = printers.find(p => {
      const n = p.name.toLowerCase();
      return (n.includes('epson') && (n.includes('t82') || n.includes('tm-'))) ||
             (n.includes('t82') && n.includes('receipt'));
    });
    if (epsonT82) return epsonT82.name;

    // 3. Any EPSON printer
    const epson = printers.find(p => p.name.toLowerCase().includes('epson'));
    if (epson) return epson.name;

    // 4. Any Receipt / Thermal / POS printer
    const receipt = printers.find(p => {
      const n = p.name.toLowerCase();
      return n.includes('receipt') || n.includes('thermal') || n.includes('pos') || n.includes('slip');
    });
    if (receipt) return receipt.name;

    // 5. Windows Default printer
    const def = printers.find(p => p.isDefault);
    if (def) return def.name;

    return printers[0]?.name || requestedName || '';
  } catch (e) {
    console.warn('Error resolving printer device:', e);
    return requestedName || '';
  }
}

// Embedded PowerShell script to guarantee execution even outside unpacked directories
const EMBEDDED_KICK_SCRIPT = `[CmdletBinding()]
param (
    [Parameter(Mandatory=$false)]
    [AllowEmptyString()]
    [string]$PrinterName = ""
)

$printers = Get-CimInstance Win32_Printer
$chosenPrinter = $null

if ($PrinterName -and $PrinterName.Trim() -ne "") {
    $cleanName = $PrinterName.Trim()
    $chosenPrinter = $printers | Where-Object { $_.Name -eq $cleanName } | Select-Object -First 1
    if (-not $chosenPrinter) {
        $chosenPrinter = $printers | Where-Object { $_.Name -like "*$cleanName*" } | Select-Object -First 1
    }
}

if (-not $chosenPrinter) {
    $chosenPrinter = $printers | Where-Object { 
        $_.Name -like "*EPSON*" -or 
        $_.Name -like "*TM-*" -or 
        $_.Name -like "*T82*" -or 
        $_.Name -like "*Receipt*" -or 
        $_.Name -like "*POS*" -or 
        $_.Name -like "*Thermal*" -or
        $_.Name -like "*Slip*"
    } | Select-Object -First 1
}

if (-not $chosenPrinter) {
    $chosenPrinter = $printers | Where-Object { $_.Default -eq $true } | Select-Object -First 1
}

if (-not $chosenPrinter -and $printers.Count -gt 0) {
    $chosenPrinter = $printers[0]
}

if (-not $chosenPrinter) {
    Write-Error "No printer found on Windows."
    exit 1
}

$targetDevice = $chosenPrinter.Name

Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public class RawPrinterHelper {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
    }
    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);
    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

    public static bool SendBytes(string szPrinterName, byte[] bytes) {
        IntPtr hPrinter = IntPtr.Zero;
        DOCINFOA di = new DOCINFOA();
        di.pDocName = "PurimPOS Cash Drawer Kick";
        di.pDataType = "RAW";
        if (OpenPrinter(szPrinterName, out hPrinter, IntPtr.Zero)) {
            bool success = false;
            if (StartDocPrinter(hPrinter, 1, di)) {
                if (StartPagePrinter(hPrinter)) {
                    IntPtr pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
                    Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);
                    int dwWritten = 0;
                    success = WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out dwWritten);
                    Marshal.FreeCoTaskMem(pUnmanagedBytes);
                    EndPagePrinter(hPrinter);
                }
                EndDocPrinter(hPrinter);
            }
            ClosePrinter(hPrinter);
            return success;
        }
        return false;
    }
}
"@

# Standard pure ESC/POS kick pulses with 100ms ON duration for Pin 2 and Pin 5 (NO Line Feed 0x0A to eliminate paper feed)
[byte[]]$kickCodes = @(
    0x1B, 0x70, 0x00, 0x32, 0x78,
    0x1B, 0x70, 0x01, 0x32, 0x78
)

try {
    $res = [RawPrinterHelper]::SendBytes($targetDevice, $kickCodes)
    if ($res) {
        Write-Output "SUCCESS: Drawer kick pulse sent to [$targetDevice]"
        exit 0
    } else {
        Write-Error "FAILED: Winspool SendBytes returned false for [$targetDevice]"
        exit 1
    }
} catch {
    Write-Error "ERROR: $_"
    exit 1
}
`;

function getKickExePath() {
  const directPath = path.join(__dirname, 'kick-drawer.exe');
  if (fs.existsSync(directPath) && !directPath.includes('app.asar')) {
    return directPath;
  }
  const unpackedPath = path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), 'kick-drawer.exe');
  if (fs.existsSync(unpackedPath)) {
    return unpackedPath;
  }
  return null;
}

function getKickScriptPath() {
  const tempPath = path.join(app.getPath('temp'), 'purim-pos-kick-drawer.ps1');
  try {
    const directPath = path.join(__dirname, 'kick-drawer.ps1');
    if (fs.existsSync(directPath) && !directPath.includes('app.asar')) {
      return directPath;
    }
    const unpackedPath = path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), 'kick-drawer.ps1');
    if (fs.existsSync(unpackedPath)) {
      return unpackedPath;
    }
    fs.writeFileSync(tempPath, EMBEDDED_KICK_SCRIPT, 'utf8');
    return tempPath;
  } catch (err) {
    console.error('Error finding unpacked script, falling back to temp file:', err);
    try {
      fs.writeFileSync(tempPath, EMBEDDED_KICK_SCRIPT, 'utf8');
      return tempPath;
    } catch {
      return null;
    }
  }
}

// ─────────────────────────────────────────────────────────────
// Kick Methods: Raw Spooler (ESC/POS) & Epson APD Control Font
// ─────────────────────────────────────────────────────────────

function kickViaRawSpooler(targetPrinter) {
  return new Promise((resolve) => {
    try {
      const { execFile } = require('child_process');

      // 1. FAST PATH: Use compiled C# native utility (Takes <100ms, ZERO lag!)
      const kickExe = getKickExePath();
      if (kickExe) {
        console.log(`[RawSpoolerKick] Using ultra-fast native exe: ${kickExe}`);
        return execFile(kickExe, [targetPrinter], { windowsHide: true }, (err, stdout, stderr) => {
          const outText = (stdout || '').trim();
          const errText = (stderr || '').trim();
          console.log(`[NativeExeKick] output: ${outText} ${errText}`);
          const isSuccess = !err && outText.includes('SUCCESS');
          resolve({
            success: isSuccess,
            output: outText,
            error: isSuccess ? undefined : (errText || err?.message || 'Native kick failed')
          });
        });
      }

      // 2. FALLBACK PATH: PowerShell script
      const psScript = getKickScriptPath();
      if (!psScript) {
        return resolve({ success: false, error: 'ไม่พบสคริปต์คำสั่งเปิดลิ้นชัก (kick script)' });
      }

      const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript];
      if (targetPrinter) {
        args.push('-PrinterName', targetPrinter);
      }

      execFile('powershell.exe', args, { windowsHide: true }, (err, stdout, stderr) => {
        const outText = (stdout || '').trim();
        const errText = (stderr || '').trim();
        console.log(`[RawSpoolerKick] output: ${outText} ${errText}`);
        const isSuccess = !err && (outText.includes('SUCCESS') || outText.includes('True'));
        resolve({
          success: isSuccess,
          output: outText,
          error: isSuccess ? undefined : (errText || err?.message || 'Winspool failed')
        });
      });
    } catch (e) {
      resolve({ success: false, error: e.message });
    }
  });
}

function kickViaEpsonFont(targetPrinter) {
  return new Promise((resolve) => {
    let printWin = null;
    try {
      printWin = new BrowserWindow({
        show: false,
        width: 100,
        height: 100,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          webSecurity: false
        }
      });

      // Epson APD built-in device font "Control" (or "FontControl")
      // Character 'A' = Kick Drawer 1 (pin 2 pulse)
      // Character 'a' = Kick Drawer 2 (pin 5 pulse)
      // Character 'B' = Drawer 1 without feed
      const kickHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
@page { size: 80mm 50mm; margin: 0; }
body { margin: 0; padding: 0; font-family: 'Control', 'FontControl', sans-serif; font-size: 10pt; line-height: 1; }
</style>
</head>
<body>A</body>
</html>`;

      const timer = setTimeout(() => {
        if (printWin && !printWin.isDestroyed()) {
          printWin.close();
        }
        resolve({ success: false, failureReason: 'Timeout waiting for printer driver (5s)' });
      }, 5000);

      printWin.webContents.on('did-finish-load', () => {
        printWin.webContents.print({
          silent: true,
          deviceName: targetPrinter,
          margins: { marginType: 'none' }
        }, (success, failureReason) => {
          clearTimeout(timer);
          if (printWin && !printWin.isDestroyed()) {
            printWin.close();
          }
          console.log(`[EpsonFontKick] Print to [${targetPrinter}]: success=${success}, reason=${failureReason}`);
          resolve({ success, failureReason });
        });
      });

      printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(kickHtml)}`);
    } catch (err) {
      if (printWin && !printWin.isDestroyed()) {
        printWin.close();
      }
      console.error('[EpsonFontKick] Error:', err);
      resolve({ success: false, failureReason: err.message });
    }
  });
}

// Print through the Windows driver (A4 documents; receipts only as a picture, see print-silent).
// PURIM_DRIVER_OUT=<file.pdf> saves the job as a PDF instead of printing (tests).
function printViaDriver(html, printerName, isA4, showDialog = false, slipHeightMm = 300) {
  return new Promise(async (resolve) => {
    let printWin = null;
    let tmpDir = null;
    const finish = (result) => {
      if (printWin && !printWin.isDestroyed()) printWin.close();
      if (tmpDir) setTimeout(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} }, 5000);
      resolve(result);
    };
    try {
      // 302px exactly equals 80mm at 96 DPI, preventing thermal roll shrinkage
      const winWidth = isA4 ? 794 : 302;

      printWin = new BrowserWindow({
        show: false,
        width: winWidth,
        height: 900,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          webSecurity: false
        }
      });

      const config = loadConfig();
      const serverBase = config.serverUrl ? config.serverUrl.replace(/\/+$/, '') : 'http://localhost:3000';
      // A4 with no A4 printer configured -> let the user pick in the system print dialog
      const targetPrinter = showDialog ? '' : await resolvePrinterDevice(printerName || config.printerName);

      // Large documents (a slip picture) load from a temp file: data: URLs have a size limit
      const doc = String(html);
      if (doc.length > 1024 * 1024) {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'purim-driver-'));
        const file = path.join(tmpDir, 'print.html');
        fs.writeFileSync(file, doc, 'utf8');
        await printWin.loadFile(file);
      } else {
        // baseURLForDataURL so styles, fonts, and assets resolve properly
        await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(doc)}`, {
          baseURLForDataURL: `${serverBase}/`
        });
      }
      // web fonts and images before printing
      await printWin.webContents.executeJavaScript(
        `Promise.race([Promise.all([document.fonts ? document.fonts.ready : 0, ...Array.from(document.images).map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))]), new Promise(r => setTimeout(r, 2500))]).then(() => true)`,
        true,
      ).catch(() => undefined);

      const pageSize = isA4 ? 'A4' : { width: 80000, height: Math.round(slipHeightMm * 1000) }; // microns; one page as long as the slip
      if (process.env.PURIM_DRIVER_OUT) {
        // printToPDF takes inches, print() microns
        const pdfSize = isA4 ? 'A4' : { width: 80 / 25.4, height: slipHeightMm / 25.4 };
        const pdf = await printWin.webContents.printToPDF({ printBackground: true, pageSize: pdfSize, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
        fs.writeFileSync(process.env.PURIM_DRIVER_OUT, pdf);
        log(`[DriverPrint] saved to ${process.env.PURIM_DRIVER_OUT} (${isA4 ? 'A4' : '80mm'})`);
        return finish({ success: true, printer: targetPrinter, mode: 'driver-file' });
      }

      const printOptions = {
        silent: !showDialog,
        printBackground: true,
        margins: { marginType: 'none' }
      };
      if (targetPrinter) printOptions.deviceName = targetPrinter;
      // Explicit 80mm thermal roll sizing for receipt printers
      if (!isA4) printOptions.pageSize = pageSize;

      printWin.webContents.print(printOptions, (success, failureReason) => {
        console.log(`Print job to [${targetPrinter}]: success=${success}, reason=${failureReason}`);
        finish({ success, printer: targetPrinter, failureReason });
      });
    } catch (err) {
      console.error('Silent print failed:', err);
      finish({ success: false, failureReason: err.message });
    }
  });
}

const { printHtmlAsRaster, renderSlipPng, slipImageHtml, warmUp: warmUpPrinting, shutdown: shutdownPrinting } = require('./escpos-raster');
const { decidePrintRoute } = require('./print-route');
const { htmlToA4Pdf } = require('./a4-pdf');
const { printLabelJob } = require('./label-printer');

function guessPaperDots(printerName) {
  const n = String(printerName || '').toLowerCase();
  return /58\s*mm|\b58\b|-58|58-|pt-?210|xp-?58/.test(n) ? 384 : 576;
}

// Print a document without any dialog.
// Receipts (80mm/58mm) are printed as an ESC/POS raster image + paper cut, so Thai prints
// correctly on thermal printers whose drivers substitute device fonts (-> "????").
// Set receiptPrintMode = "driver" in the app config to use the Windows driver instead.
// every print goes through the focus keeper: a job that took the keyboard gives it back to the POS page
// A4 PDF with real text for "ดาวน์โหลด PDF" / "เปิดแท็บใหม่" (a4-pdf.js; docs/a4-pdf-sharp-text.md)
ipcMain.handle('a4-pdf', async (event, opts) => {
  const config = loadConfig();
  const serverBase = config.serverUrl ? config.serverUrl.replace(/\/+$/, '') : 'http://localhost:3000';
  const started = Date.now();
  try {
    const pdf = await htmlToA4Pdf(BrowserWindow, opts && opts.html, serverBase);
    log(`[A4Pdf] ${pdf.length} bytes ${Date.now() - started}ms`);
    return { success: true, pdf };
  } catch (err) {
    log(`[A4Pdf] FAIL ${err && err.message}`);
    return { success: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle('print-silent', (event, opts) => (focusKeeper ? focusKeeper.job('print', () => printSilent(opts || {})) : printSilent(opts || {})));

async function printSilent({ html, printerName, format, mode, cut, showDialog, label }) {
  // Never let the document call window.print() itself (that opens Chromium's print preview)
  const cleanHtml = String(html || '').replace(/<script[\s\S]*?<\/script>/gi, '');
  const config = loadConfig();
  const { paper, route } = decidePrintRoute({ format, html: cleanHtml, mode, config });
  const title = (/<title>([^<]*)<\/title>/i.exec(cleanHtml) || [])[1] || '';
  const started = Date.now();
  const done = (res, path) => {
    log(`[Print] "${title.trim()}" format=${format || '-'} paper=${paper} path=${path} printer="${(res && res.printer) || ''}" ${res && res.success ? 'OK' : `FAIL ${(res && (res.failureReason || res.error)) || ''}`} ${Date.now() - started}ms`);
    return res;
  };

  // Barcode stickers: one page per row, exactly the row size (see label-print.js)
  if (route === 'label') {
    const name = String(printerName || '').trim();
    const dialog = Boolean(showDialog) || !name;
    const target = dialog ? '' : name;
    const serverBase = (config.serverUrl || 'http://localhost:3000').replace(/\/+$/, '');
    const res = await printLabelJob(cleanHtml, label, { printerName: target, showDialog: dialog, baseURL: `${serverBase}/` });
    log(`[Label] ${JSON.stringify({ ...label, printer: target, dialog, mode: res.mode, pages: res.pages, size: res.size, dpi: res.dpi })}`);
    return done(res, dialog ? 'label-dialog' : res.mode || 'label');
  }

  // A4 documents never go to the receipt (thermal) printer: they use the A4 printer chosen in
  // settings (printerName) or, when none is set, the Windows print dialog.
  if (route === 'a4') {
    const a4Name = String(printerName || '').trim();
    if (!a4Name || showDialog) return done(await printViaDriver(cleanHtml, '', true, true), 'a4-dialog');
    let printers = [];
    try { printers = mainWindow ? await mainWindow.webContents.getPrintersAsync() : []; } catch (e) { printers = []; }
    const found = printers.find(p => p.name.toLowerCase() === a4Name.toLowerCase());
    if (printers.length > 0 && !found) return done(await printViaDriver(cleanHtml, '', true, true), 'a4-dialog');
    return done(await printViaDriver(cleanHtml, found ? found.name : a4Name, true, false), 'a4-driver');
  }
  const targetPrinter = await resolvePrinterDevice(printerName || config.printerName);
  const serverBase = (config.serverUrl || 'http://localhost:3000').replace(/\/+$/, '');
  const dots = Number(config.paperDots) || guessPaperDots(targetPrinter);

  // Receipts never reach the driver as text: thermal drivers replace TrueType text with their
  // built-in fonts, which have no Thai glyphs, so Thai came out as "?????". RAW raster first;
  // if that fails (or receiptPrintMode = "driver") the driver gets the same slip as a picture.
  let png = null;
  if (route === 'raster') {
    try {
      const res = await printHtmlAsRaster(cleanHtml, {
        printerName: targetPrinter,
        dots,
        baseURL: `${serverBase}/`,
        cut: cut !== false && config.autoCut !== false,
      });
      console.log(`[RasterPrint] ${targetPrinter}: ${JSON.stringify({ ...res, png: undefined, output: undefined })}`);
      if (res.success) return done({ success: true, printer: targetPrinter, mode: 'raster' }, 'raster');
      png = res.png || null;
      log(`[Print] raster failed (${res.error}), printing the slip as a picture through the driver`);
    } catch (err) {
      log(`[Print] raster error (${(err && err.message) || err}), printing the slip as a picture through the driver`);
    }
  }
  if (!png) {
    try {
      png = await renderSlipPng(cleanHtml, { dots, baseURL: `${serverBase}/` });
    } catch (err) {
      // never fall back to text (prints "?????" on thermal printers): report the failure instead
      return done({ success: false, printer: targetPrinter, failureReason: `วาดใบเสร็จเพื่อพิมพ์ไม่สำเร็จ: ${(err && err.message) || err}` }, 'none');
    }
  }
  // one page exactly as long as the picture (80 mm wide), so the roll is not cut into 300 mm pages
  let heightMm = 300;
  try {
    const size = nativeImage.createFromBuffer(png).getSize();
    if (size.width > 0) heightMm = Math.max(40, Math.ceil((size.height / size.width) * 80) + 2);
  } catch {}
  const res = await printViaDriver(slipImageHtml(png), targetPrinter, false, false, heightMm);
  return done({ ...res, mode: 'driver-image' }, 'driver-image');
}

// the page asks when it does not have the keyboard (POS focus guard, about once a second while that lasts):
// repaired only when it is ours to repair (focus-keeper.js), never taken from another program
ipcMain.handle('ensure-page-focus', () => (focusKeeper ? focusKeeper.repair('page asks') : 'none'));

// Hardware: Cash Drawer Kick pulse supporting Auto (Dual ESC/POS + Epson APD Font), ESC/POS only, or APD Font only
ipcMain.handle('kick-drawer', (event, options) => (focusKeeper ? focusKeeper.job('drawer', () => kickDrawer(options)) : kickDrawer(options)));

async function kickDrawer(options) {
  try {
    let reqPrinter = null;
    let method = 'auto'; // 'auto' | 'escpos' | 'epson_font'

    if (typeof options === 'string') {
      reqPrinter = options;
    } else if (options && typeof options === 'object') {
      reqPrinter = options.printerName;
      method = options.method || 'auto';
    }

    const config = loadConfig();
    const targetPrinter = await resolvePrinterDevice(reqPrinter || config.printerName);
    const chosenMethod = method || config.kickMethod || 'auto';
    console.log(`[KickDrawer] Target printer: "${targetPrinter}", method: "${chosenMethod}"`);

    if (!targetPrinter) {
      return { 
        success: false, 
        error: 'ไม่พบเครื่องพิมพ์ที่เชื่อมต่อในระบบ Windows (กรุณาเปิดเครื่องพิมพ์หรือตรวจสอบสาย USB)' 
      };
    }

    let results = {
      printer: targetPrinter,
      method: chosenMethod,
      escposSuccess: false,
      epsonFontSuccess: false,
      output: '',
      error: ''
    };

    // 1. Raw ESC/POS pulse via Windows Spooler (<100ms instant kick)
    if (chosenMethod === 'escpos' || chosenMethod === 'auto') {
      const rawRes = await kickViaRawSpooler(targetPrinter);
      results.escposSuccess = rawRes.success;
      results.output += `[Raw ESC/POS: ${rawRes.success ? 'สำเร็จ' : 'ไม่สำเร็จ'}] `;
      if (rawRes.error) results.error = rawRes.error;

      // If raw ESC/POS succeeded, return immediately for zero delay and no unnecessary font print!
      if (rawRes.success) {
        return {
          success: true,
          printer: targetPrinter,
          method: chosenMethod,
          output: results.output.trim()
        };
      }
    }

    // 2. Epson APD Control Font 'A' silent pulse (Official Epson driver fallback method)
    if (chosenMethod === 'epson_font' || (chosenMethod === 'auto' && !results.escposSuccess)) {
      const fontRes = await kickViaEpsonFont(targetPrinter);
      results.epsonFontSuccess = fontRes.success;
      results.output += `[Epson Driver Font: ${fontRes.success ? 'สำเร็จ' : 'ไม่สำเร็จ'}] `;
      if (!results.error && fontRes.failureReason) results.error = fontRes.failureReason;
    }

    const overallSuccess = (chosenMethod === 'auto')
      ? (results.escposSuccess || results.epsonFontSuccess)
      : (chosenMethod === 'escpos' ? results.escposSuccess : results.epsonFontSuccess);

    return {
      success: overallSuccess,
      printer: targetPrinter,
      method: chosenMethod,
      output: results.output.trim(),
      error: overallSuccess ? undefined : results.error
    };
  } catch (err) {
    console.error('[KickDrawer] Unexpected error:', err);
    return { success: false, error: err.message };
  }
}

// ─────────────────────────────────────────────────────────────
// App Lifecycle
// ─────────────────────────────────────────────────────────────

// every hidden helper window (print, slip render, label render, drawer kick) is known to the focus keeper: if one
// of them takes the keyboard, the POS window gets it back
app.on('browser-window-created', (event, win) => {
  if (focusKeeper && win !== mainWindow) focusKeeper.track(win);
});

app.whenReady().then(() => {
  log('[Boot] Electron ready');
  try {
    createWindow();
  } catch (err) {
    reportFatal('เปิดหน้าต่างโปรแกรมไม่สำเร็จ', err);
  }
  try {
    setupAppMenu();
  } catch (err) {
    log(`[Error] menu: ${err && err.message}`);
  }

  // The receipt render window is hidden and must not keep the app alive
  if (mainWindow) mainWindow.on('closed', () => app.quit());

  // Prepare the receipt printer path in the background so the first receipt prints instantly
  setTimeout(() => {
    resolvePrinterDevice(loadConfig().printerName)
      .then((printer) => warmUpPrinting({ dots: Number(loadConfig().paperDots) || guessPaperDots(printer) }))
      .catch(() => warmUpPrinting({}));
  }, 3000);

  // No globalShortcut: a global F1 / F2 took the key from the POS page (F2 = quantity) and from every other
  // program on the computer. The menu accelerators (desktop/menu-shortcuts.js, Ctrl+Shift+... and F11) work
  // while the app has focus; F1-F10 and F12 belong to the page, F5 included (docs/pos-keys-refresh.md).

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('child-process-gone', (event, details) => {
  log(`[Crash] ${details.type} process gone: ${details.reason} (${details.exitCode})`);
  if (details.type === 'GPU' && details.reason !== 'clean-exit') {
    rememberGpuOff(`GPU process ${details.reason}`);
    splashMessage('การ์ดจอมีปัญหา กำลังใช้การวาดหน้าจอแบบสำรอง...');
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  shutdownPrinting();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
