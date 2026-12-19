'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { screenMode, screenQuery, createAutoRetry, MANUAL, AUTO, LOCALHOST } = require('./connect-retry');

/** Manual timer: the test decides when the 3 s tick happens. */
function fakeTimer() {
  const t = { fn: null, cleared: false };
  t.set = (fn) => { t.fn = fn; return 1; };
  t.clear = () => { t.cleared = true; t.fn = null; };
  return t;
}

function setup({ up = [], url = 'http://192.168.1.20:3000' } = {}) {
  const timer = fakeTimer();
  const tested = [];
  const found = [];
  const box = { value: url };
  const retry = createAutoRetry({
    test: async (u) => { tested.push(u); return { ok: up.includes(u) }; },
    onFound: (u) => found.push(u),
    getUrl: () => box.value,
    setTimer: timer.set,
    clearTimer: timer.clear,
  });
  return { retry, timer, tested, found, box };
}

test('the screen opened from Ctrl+Shift+S / menu / button is manual; failure screens are automatic', () => {
  assert.strictEqual(screenMode('?mode=manual'), MANUAL);
  assert.strictEqual(screenMode('?x=1&mode=manual'), MANUAL);
  assert.strictEqual(screenMode('?mode=auto'), AUTO);
  assert.strictEqual(screenMode(''), AUTO);
  assert.strictEqual(screenMode(undefined), AUTO);
  assert.strictEqual(screenMode('?mode=manualx'), AUTO);
  assert.deepStrictEqual(screenQuery(true), { mode: 'manual' });
  assert.deepStrictEqual(screenQuery(false), { mode: 'auto' });
  // what main.js sends must be what the page reads
  assert.strictEqual(screenMode('?' + new URLSearchParams(screenQuery(true))), MANUAL);
  assert.strictEqual(screenMode('?' + new URLSearchParams(screenQuery(false))), AUTO);
});

test('auto screen: connects by itself to this machine first, then to the address in the box', async () => {
  const s = setup({ up: ['http://192.168.1.20:3000'] });
  assert.strictEqual(s.retry.start(), true);
  assert.strictEqual(s.retry.isRunning(), true);
  assert.strictEqual(await s.timer.fn(), true);
  assert.deepStrictEqual(s.tested, [LOCALHOST, 'http://192.168.1.20:3000']);
  assert.deepStrictEqual(s.found, ['http://192.168.1.20:3000']);
  assert.strictEqual(s.retry.isRunning(), false);
  assert.strictEqual(s.timer.cleared, true);
});

test('auto screen: keeps trying while no server answers', async () => {
  const s = setup();
  s.retry.start();
  assert.strictEqual(await s.timer.fn(), false);
  assert.strictEqual(await s.timer.fn(), false);
  assert.deepStrictEqual(s.found, []);
  assert.strictEqual(s.retry.isRunning(), true);
});

test('the bug: once the cashier touches the screen, the old server that still answers is never reconnected', async () => {
  const old = 'http://192.168.1.20:3000';
  const s = setup({ up: [old], url: old });
  s.retry.start();
  s.retry.stop('user'); // focus / typing / click in the box, or any button
  assert.strictEqual(s.retry.isRunning(), false);
  assert.strictEqual(s.retry.stopReason(), 'user');
  assert.strictEqual(await s.retry.tick(), false);
  assert.deepStrictEqual(s.tested, []);
  assert.deepStrictEqual(s.found, []);
  // stopping is final
  assert.strictEqual(s.retry.start(), false);
  assert.strictEqual(s.retry.isRunning(), false);
});

test('a touch while a test is running wins over its answer', async () => {
  const old = 'http://192.168.1.20:3000';
  let release;
  const found = [];
  const retry = createAutoRetry({
    test: (u) => new Promise((r) => { release = () => r({ ok: u === old }); }),
    onFound: (u) => found.push(u),
    getUrl: () => old,
    setTimer: () => 1,
    clearTimer: () => {},
  });
  retry.start();
  const p = retry.tick();
  release(); // localhost: not up
  await new Promise((r) => setImmediate(r));
  retry.stop('user'); // cashier clicks the box while the old server is being tested
  release(); // the old server answers
  assert.strictEqual(await p, false);
  assert.deepStrictEqual(found, []);
});

test('the box is read at every tick (the address the cashier typed, not the old one)', async () => {
  const s = setup({ up: ['http://192.168.1.50:3000'] });
  s.retry.start();
  await s.timer.fn();
  s.box.value = ' http://192.168.1.50:3000 ';
  await s.timer.fn();
  assert.deepStrictEqual(s.found, ['http://192.168.1.50:3000']);
});

test('localhost in the box is tested once per tick; a failing test does not stop the retry', async () => {
  const timer = fakeTimer();
  const tested = [];
  const retry = createAutoRetry({
    test: async (u) => { tested.push(u); throw new Error('net'); },
    onFound: () => assert.fail('nothing answers'),
    getUrl: () => LOCALHOST,
    setTimer: timer.set,
    clearTimer: timer.clear,
  });
  retry.start();
  assert.strictEqual(await timer.fn(), false);
  assert.deepStrictEqual(tested, [LOCALHOST]);
  assert.strictEqual(retry.isRunning(), true);
});

test('a second start does not create a second timer', () => {
  let timers = 0;
  const retry = createAutoRetry({ test: async () => ({ ok: false }), onFound: () => {}, setTimer: () => ++timers, clearTimer: () => {} });
  assert.strictEqual(retry.start(), true);
  assert.strictEqual(retry.start(), false);
  assert.strictEqual(timers, 1);
});
