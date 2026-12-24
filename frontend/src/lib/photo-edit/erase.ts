import type { PixelRect } from './ops';

/**
 * "เกลี่ยสีพื้นหลัง": fill a rectangle with the colours around it, so a price on a plain or softly shaded background
 * disappears. Each pixel is a mix of the picture just outside the 4 sides, the nearer side counting more; a side on
 * the picture's edge has nothing outside and is left out. `data` is RGBA, changed in place.
 */
export function eraseRect(data: Uint8ClampedArray, width: number, height: number, r: PixelRect): void {
  const { x0, y0, x1, y1 } = r;
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return;

  // the pixels outside one side: mean of a few pixels outwards, then smoothed along the side (JPEG noise, stray dots)
  const side = (len: number, at: (i: number, depth: number) => number | null): Float32Array | null => {
    if (at(0, 0) === null) return null;
    const raw = new Float32Array(len * 3);
    for (let i = 0; i < len; i++) {
      let n = 0;
      for (let d = 0; d < DEPTH; d++) {
        const p = at(i, d);
        if (p === null) break;
        for (let c = 0; c < 3; c++) raw[i * 3 + c] += data[p + c];
        n++;
      }
      for (let c = 0; c < 3; c++) raw[i * 3 + c] /= n;
    }
    return smooth(raw, len, Math.max(2, Math.round(len * 0.04)));
  };
  const px = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? null : (y * width + x) * 4);
  const top = side(w, (i, d) => px(x0 + i, y0 - 1 - d));
  const bottom = side(w, (i, d) => px(x0 + i, y1 + d));
  const left = side(h, (i, d) => px(x0 - 1 - d, y0 + i));
  const right = side(h, (i, d) => px(x1 + d, y0 + i));

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = ((y0 + y) * width + x0 + x) * 4;
      const wt = top ? 1 / (y + 1) : 0;
      const wb = bottom ? 1 / (h - y) : 0;
      const wl = left ? 1 / (x + 1) : 0;
      const wr = right ? 1 / (w - x) : 0;
      const sum = wt + wb + wl + wr;
      for (let c = 0; c < 3; c++) {
        // the frame covers the whole picture: nothing to take a colour from
        data[p + c] = sum === 0 ? 255
          : ((top ? top[x * 3 + c] * wt : 0) + (bottom ? bottom[x * 3 + c] * wb : 0)
            + (left ? left[y * 3 + c] * wl : 0) + (right ? right[y * 3 + c] * wr : 0)) / sum;
      }
      data[p + 3] = 255;
    }
  }
}

const DEPTH = 3;

/** Moving average of RGB triples (window 2 * radius + 1, shorter at the ends). */
function smooth(v: Float32Array, len: number, radius: number): Float32Array {
  const out = new Float32Array(v.length);
  for (let c = 0; c < 3; c++) {
    let sum = 0;
    let n = 0;
    for (let i = 0; i < Math.min(radius, len); i++) { sum += v[i * 3 + c]; n++; }
    for (let i = 0; i < len; i++) {
      if (i + radius < len) { sum += v[(i + radius) * 3 + c]; n++; }
      if (i - radius - 1 >= 0) { sum -= v[(i - radius - 1) * 3 + c]; n--; }
      out[i * 3 + c] = sum / n;
    }
  }
  return out;
}
