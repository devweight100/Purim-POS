/**
 * Server screen (connect-server.html): when it may connect by itself (docs/desktop-server-setup.md).
 *
 * The screen has two modes, chosen by the main process in the page's query string:
 * - "auto"   the app could not reach the server (start-up, page did not load). The screen keeps testing
 *            this machine and the address in the box every 3 s and connects as soon as one answers,
 *            so a client opened before the server PC still comes up by itself.
 * - "manual" the cashier opened the screen (Ctrl+Shift+S, menu, "เลือกเครื่องแม่เอง", hang dialog) to
 *            change the server. Nothing connects by itself: the box holds the old address, and the old
 *            server usually still answers, so an automatic retry sent the cashier straight back to it
 *            before they could type the new one. Only "ทดสอบ" / "บันทึกและเชื่อมต่อ" / the LAN scan connect.
 * In auto mode the retry also stops for good as soon as the cashier touches the address box or a button.
 *
 * Loaded by connect-server.html as a plain script (window.ConnectRetry) and by node --test (module.exports).
 */

(function connectRetryModule() {
'use strict';

const MANUAL = 'manual';
const AUTO = 'auto';
const LOCALHOST = 'http://localhost:3000';

/** Mode from the page's query string ("?mode=manual"); anything else is the automatic screen. */
function screenMode(search) {
  const m = /(?:^|[?&])mode=([^&]*)/.exec(String(search || ''));
  return m && decodeURIComponent(m[1]) === MANUAL ? MANUAL : AUTO;
}

/** Query object for BrowserWindow.loadFile(file, { query }) of the server screen. */
function screenQuery(manual) {
  return { mode: manual ? MANUAL : AUTO };
}

/**
 * Automatic retry of the auto screen.
 * opts: test(url) -> Promise<{ ok }>, onFound(url), getUrl() -> address in the box,
 *       intervalMs (3000), setTimer / clearTimer (setInterval / clearInterval by default).
 */
function createAutoRetry(opts) {
  const test = opts.test;
  const onFound = opts.onFound;
  const getUrl = opts.getUrl || (() => '');
  const intervalMs = opts.intervalMs || 3000;
  const setTimer = opts.setTimer || ((fn, ms) => setInterval(fn, ms));
  const clearTimer = opts.clearTimer || ((t) => clearInterval(t));
  let timer = null;
  let stopped = false; // stop() is final: a later start() does nothing
  let stopReason = '';
  let busy = false;

  async function tick() {
    if (stopped || busy) return false;
    busy = true;
    try {
      const typed = String(getUrl() || '').trim();
      const targets = [LOCALHOST];
      if (typed && typed !== LOCALHOST) targets.push(typed);
      for (const url of targets) {
        if (stopped) return false;
        let res = null;
        try { res = await test(url); } catch (e) { res = null; }
        // the cashier may have touched the screen while the test ran: their choice wins
        if (stopped) return false;
        if (res && res.ok) {
          stop('found');
          onFound(url);
          return true;
        }
      }
      return false;
    } finally {
      busy = false;
    }
  }

  function start() {
    if (stopped || timer) return false;
    timer = setTimer(tick, intervalMs);
    return true;
  }

  function stop(reason) {
    if (!stopped) stopReason = reason || 'stopped';
    stopped = true;
    if (timer) { clearTimer(timer); timer = null; }
  }

  return {
    start,
    stop,
    tick,
    isRunning: () => Boolean(timer) && !stopped,
    stopReason: () => stopReason,
  };
}

const ConnectRetry = { MANUAL, AUTO, LOCALHOST, screenMode, screenQuery, createAutoRetry };
if (typeof module !== 'undefined' && module.exports) module.exports = ConnectRetry;
if (typeof window !== 'undefined') window.ConnectRetry = ConnectRetry;
})();
