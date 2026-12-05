'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createFocusKeeper, decideRepair, AFTER_JOB_MS } = require('./focus-keeper');

const base = { mainFocused: false, contentsFocused: false, focusedIsOther: false, focusedIsOurs: false, minimized: false, jobGrace: false };

test('decideRepair: page without the keyboard inside a focused window -> give it to the page', () => {
  assert.equal(decideRepair({ ...base, mainFocused: true, contentsFocused: false }), 'contents');
  assert.equal(decideRepair({ ...base, mainFocused: true, contentsFocused: true }), 'none');
});

test('decideRepair: our hidden print window took it -> back to the POS window', () => {
  assert.equal(decideRepair({ ...base, focusedIsOurs: true }), 'window');
});

test('decideRepair: another program has it -> never pulled back, except right after a job that took it', () => {
  assert.equal(decideRepair(base), 'none');
  assert.equal(decideRepair({ ...base, jobGrace: true }), 'window');
  assert.equal(decideRepair({ ...base, focusedIsOther: true, jobGrace: true }), 'none');
  assert.equal(decideRepair({ ...base, minimized: true, jobGrace: true, focusedIsOurs: true }), 'none');
});

function fakeWindow() {
  const w = new EventEmitter();
  w.focused = true;
  w.contents = true;
  w.calls = [];
  w.isDestroyed = () => false;
  w.isFocused = () => w.focused;
  w.isMinimized = () => false;
  w.focus = () => {
    w.calls.push('window');
    w.focused = true;
  };
  w.webContents = {
    isFocused: () => w.contents,
    focus: () => {
      w.calls.push('contents');
      w.contents = true;
    },
  };
  return w;
}

test('a print job that leaves nobody with the keyboard gives it back; later, another program keeps it', async () => {
  const main = fakeWindow();
  let focusedWin = main;
  let t = 1000;
  const logs = [];
  const keeper = createFocusKeeper({ BrowserWindow: { getFocusedWindow: () => focusedWin }, getMain: () => main, log: (s) => logs.push(s), now: () => t });
  await keeper.job('print', async () => {
    // the print helper takes the foreground: no window of the app has it
    main.focused = false;
    main.contents = false;
    focusedWin = null;
  });
  assert.deepEqual(main.calls, ['window', 'contents']);
  assert.match(logs.join('\n'), /window keyboard back \(after print, after print\)/);

  // the cashier switches to another program long after the job: left alone
  main.calls = [];
  main.focused = false;
  t += AFTER_JOB_MS + 1;
  assert.equal(keeper.repair('page asks'), 'none');
  assert.deepEqual(main.calls, []);
});

test('a job started while another program had the keyboard never pulls the POS forward', async () => {
  const main = fakeWindow();
  main.focused = false;
  const keeper = createFocusKeeper({ BrowserWindow: { getFocusedWindow: () => null }, getMain: () => main, log: () => {}, now: () => 0 });
  await keeper.job('kick', async () => {});
  assert.deepEqual(main.calls, []);
});

test('a tracked hidden window that took the keyboard is recognised as ours', () => {
  const main = fakeWindow();
  const printWin = new EventEmitter();
  main.focused = false;
  const keeper = createFocusKeeper({ BrowserWindow: { getFocusedWindow: () => printWin }, getMain: () => main, log: () => {} });
  keeper.track(printWin);
  assert.equal(keeper.repair('page asks'), 'window');
  printWin.emit('closed');
  main.focused = false;
  assert.equal(keeper.repair('page asks'), 'none'); // closed: no longer ours -> treated as another window
});

test('every local module main.js / preload.js require()s is packed into the installer (a missing one = app crash)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  const files = new Set(pkg.build.files);
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    for (const m of src.matchAll(/require\('\.\/([^']+)'\)/g)) {
      const dep = m[1].endsWith('.js') ? m[1] : `${m[1]}.js`;
      assert.ok(files.has(dep), `${dep} (required by ${file}) is missing from package.json build.files`);
      visit(dep);
    }
  };
  visit('main.js');
  visit('preload.js');
  assert.ok(seen.has('focus-keeper.js'));
});
