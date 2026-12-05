'use strict';

/**
 * Keeps the keyboard on the POS page (docs/pos-scan-window-focus.md).
 *
 * Owner (2026-12-05): "สแกนบาร์โค้ดแล้วไม่ขึ้นอะไรเลย ... ต้องคลิกที่พื้นที่ว่างทีนึงแล้วก็สแกนได้ปกติ" - a scanner is a
 * keyboard: when the POS window (or the page inside it) does not have the keyboard, the scan goes nowhere and the
 * page cannot even notice it. The page already catches scans anywhere inside itself; this file covers the window:
 *
 *  - the window has the keyboard but the page inside it does not (Windows, after a hidden print window closed, a
 *    native dialog, Alt / the menu bar): give the page the keyboard (webContents.focus()) - always safe;
 *  - one of OUR hidden windows (print / slip render / drawer kick) took the keyboard: give it back to the POS window;
 *  - nothing has it right after a print / drawer job that started while the POS window had it (the PowerShell print
 *    helper or the driver took the foreground): give it back, but only for a short time after the job, so a cashier
 *    who switched to another program on purpose is never pulled back.
 */

/** how long after a print / drawer job the POS may take the keyboard back from "nobody" */
const AFTER_JOB_MS = 3000;

/**
 * What to do (pure, tested): 'none' | 'contents' (focus the page inside the window) | 'window' (focus the window
 * and the page).
 */
function decideRepair({ mainFocused, contentsFocused, focusedIsOther, focusedIsOurs, minimized, jobGrace }) {
  if (minimized) return 'none';
  if (mainFocused) return contentsFocused ? 'none' : 'contents';
  if (focusedIsOurs) return 'window'; // a hidden print / render window of this app has it
  if (focusedIsOther) return 'none'; // another window of this app the user opened (none today) - leave it
  // nobody in this app has it: another program, or a helper process of a job that just ran
  return jobGrace ? 'window' : 'none';
}

/**
 * @param {{ BrowserWindow: any, getMain: () => any, log: (s: string) => void, now?: () => number }} deps
 */
function createFocusKeeper({ BrowserWindow, getMain, log, now = () => Date.now() }) {
  const hidden = new Set(); // our hidden windows (print / render / kick)
  let lastJob = { name: '', endedAt: 0, mainWasFocused: false };
  let lastLog = '';

  const main = () => {
    const w = getMain();
    return w && !w.isDestroyed() ? w : null;
  };
  const note = (s) => {
    if (s === lastLog) return;
    lastLog = s;
    log(`[Focus] ${s}`);
  };

  function state() {
    const w = main();
    if (!w) return null;
    const focused = BrowserWindow.getFocusedWindow();
    return {
      mainFocused: w.isFocused(),
      contentsFocused: w.webContents.isFocused(),
      focusedIsOurs: !!focused && focused !== w && hidden.has(focused),
      focusedIsOther: !!focused && focused !== w && !hidden.has(focused),
      minimized: w.isMinimized(),
      jobGrace: lastJob.mainWasFocused && now() - lastJob.endedAt <= AFTER_JOB_MS,
    };
  }

  /** Repair the keyboard focus if it is ours to repair; returns what was done. */
  function repair(reason) {
    const w = main();
    const s = state();
    if (!w || !s) return 'none';
    const action = decideRepair(s);
    if (action === 'contents') {
      w.webContents.focus();
      note(`page keyboard back (${reason})`);
    } else if (action === 'window') {
      w.focus();
      w.webContents.focus();
      note(`window keyboard back (${reason}${lastJob.name ? `, after ${lastJob.name}` : ''})`);
    }
    return action;
  }

  /** Every hidden helper window of this app: it may never take the keyboard (focusable: false where it can). */
  function track(win) {
    if (!win) return win;
    hidden.add(win);
    win.once('closed', () => hidden.delete(win));
    return win;
  }

  /** Wrap a print / drawer job: afterwards the keyboard goes back to the POS if the job took it. */
  async function job(name, fn) {
    const w = main();
    const mainWasFocused = !!w && w.isFocused();
    try {
      return await fn();
    } finally {
      lastJob = { name, endedAt: now(), mainWasFocused };
      repair(`after ${name}`);
      // a helper process can take the foreground a little after the job reports back
      setTimeout(() => repair(`after ${name} +400ms`), 400);
    }
  }

  /** Main window events: the page gets the keyboard whenever the window does; blurs are logged for diagnosis. */
  function attach(win) {
    win.on('focus', () => setTimeout(() => repair('window focus'), 0));
    win.on('blur', () => {
      setTimeout(() => {
        const f = BrowserWindow.getFocusedWindow();
        const recent = now() - lastJob.endedAt <= AFTER_JOB_MS ? ` (${now() - lastJob.endedAt}ms after ${lastJob.name})` : '';
        note(`window lost the keyboard to ${f ? (hidden.has(f) ? 'a hidden print window' : 'another window of the app') : 'another program / nobody'}${recent}`);
        repair('window blur');
      }, 50);
    });
  }

  return { repair, track, job, attach, decideRepair, _state: state };
}

module.exports = { createFocusKeeper, decideRepair, AFTER_JOB_MS };
