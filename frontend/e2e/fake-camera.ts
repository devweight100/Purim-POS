import fs from 'node:fs';

/**
 * A fake phone camera for Chromium (docs/camera-barcode-scan.md): a .y4m video of an EAN-13 barcode, passed with
 * --use-file-for-fake-video-capture. The barcode shows for `showFrames`, then a blank picture for `blankFrames`
 * (the video loops: like picking up the next piece of the same product).
 */

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/** the 13th digit of an EAN-13 code */
export function ean13CheckDigit(twelve: string): string {
  const sum = [...twelve].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return String((10 - (sum % 10)) % 10);
}

/** the 95 modules (1 = bar) of an EAN-13 code */
export function ean13Modules(code: string): string {
  if (!/^\d{13}$/.test(code)) throw new Error(`not an EAN-13 code: ${code}`);
  const d = [...code].map(Number);
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (PARITY[d[0]][i - 1] === 'L' ? L : G)[d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[d[i]];
  return bits + '101';
}

export function writeBarcodeY4m(file: string, code: string, opts: { width?: number; height?: number; fps?: number; showFrames?: number; blankFrames?: number } = {}) {
  const { width = 640, height = 480, fps = 10, showFrames = 15, blankFrames = 20 } = opts;
  const modules = ean13Modules(code);
  const unit = 4; // px per module
  const barW = modules.length * unit;
  const left = Math.floor((width - barW) / 2);
  const top = Math.floor(height * 0.25);
  const bottom = Math.floor(height * 0.75);

  const lumaBarcode = Buffer.alloc(width * height, 235);
  for (let y = top; y < bottom; y++) {
    for (let m = 0; m < modules.length; m++) {
      if (modules[m] !== '1') continue;
      lumaBarcode.fill(16, y * width + left + m * unit, y * width + left + (m + 1) * unit);
    }
  }
  const lumaBlank = Buffer.alloc(width * height, 120);
  const chroma = Buffer.alloc((width / 2) * (height / 2) * 2, 128);

  const parts: Buffer[] = [Buffer.from(`YUV4MPEG2 W${width} H${height} F${fps}:1 Ip A1:1 C420jpeg\n`)];
  const frame = (luma: Buffer) => parts.push(Buffer.from('FRAME\n'), luma, chroma);
  for (let i = 0; i < showFrames; i++) frame(lumaBarcode);
  for (let i = 0; i < blankFrames; i++) frame(lumaBlank);
  fs.writeFileSync(file, Buffer.concat(parts));
}
