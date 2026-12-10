// node --test desktop/copy-image.test.js
const test = require('node:test');
const assert = require('node:assert');
const { pngFromDataUrl, copyPngToClipboard } = require('./copy-image');

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const url = `data:image/png;base64,${png.toString('base64')}`;

test('only a real PNG data URL is accepted', () => {
  assert.deepStrictEqual(pngFromDataUrl(url), png);
  assert.strictEqual(pngFromDataUrl(`data:image/jpeg;base64,${png.toString('base64')}`), null);
  assert.strictEqual(pngFromDataUrl(`data:image/png;base64,${Buffer.from('<svg/>').toString('base64')}`), null);
  assert.strictEqual(pngFromDataUrl('data:image/png;base64,***'), null);
  assert.strictEqual(pngFromDataUrl(42), null);
  assert.strictEqual(pngFromDataUrl(undefined), null);
});

test('the picture goes to the clipboard; anything else copies nothing', () => {
  const written = [];
  const fakes = (empty = false) => ({
    clipboard: { writeImage: (img) => written.push(img) },
    nativeImage: { createFromBuffer: (buf) => ({ buf, isEmpty: () => empty }) },
  });
  assert.strictEqual(copyPngToClipboard(url, fakes()), true);
  assert.strictEqual(written.length, 1);
  assert.deepStrictEqual(written[0].buf, png);
  assert.strictEqual(copyPngToClipboard('nope', fakes()), false);
  assert.strictEqual(copyPngToClipboard(url, fakes(true)), false); // Electron could not decode it
  assert.strictEqual(written.length, 1);
});
