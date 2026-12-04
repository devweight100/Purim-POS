#!/usr/bin/env node
/**
 * Generates raster-golden.bin: the bytes desktop/escpos-raster.js `bitmapToEscPos` (default options: threshold 160,
 * feed 4, cut) produces for a deterministic synthetic bitmap. RasterTest.kt builds the same bitmap and must get
 * identical bytes from the Kotlin port. Run once (and again only if the desktop algorithm or the pattern changes):
 *
 *   node make-raster-golden.js            (writes raster-golden.bin next to this script)
 *
 * desktop/escpos-raster.js requires 'electron', so it cannot be required from plain node. The two functions
 * (contentHeight, bitmapToEscPos) are cut out of the file's own source text and evaluated, so the golden always
 * comes from the desktop code itself, not from a copy.
 *
 * Pattern (must match RasterTest.pattern): 70 x 300, BGRA. Rows 0..199 are noisy opaque/translucent colour,
 * rows 200..299 are fully transparent (blank -> trimmed to 216 rows, which also crosses the 128-row band).
 */
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '../../../../../../desktop/escpos-raster.js'), 'utf8');
const start = src.indexOf('/** Trim blank rows at the bottom of a BGRA bitmap');
const end = src.indexOf('// ---------------------------------------------------------------- RAW spooler');
if (start < 0 || end < 0) throw new Error('desktop/escpos-raster.js layout changed');
const { bitmapToEscPos } = new Function('Buffer', `${src.slice(start, end)}; return { bitmapToEscPos };`)(Buffer);

const W = 70;
const H = 300;
const bgra = Buffer.alloc(W * H * 4);
for (let y = 0; y < 200; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    bgra[i] = (x * 13 + y * 2) & 255; // B
    bgra[i + 1] = (x * 5 + y * 11) & 255; // G
    bgra[i + 2] = (x * 7 + y * 3) & 255; // R
    bgra[i + 3] = (x + y) % 5 === 0 ? 128 : 255; // A
  }
}
const out = bitmapToEscPos(bgra, W, H);
fs.writeFileSync(path.join(__dirname, 'raster-golden.bin'), out);
console.log(`wrote raster-golden.bin (${out.length} bytes)`);
