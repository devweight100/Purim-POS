'use strict';
/**
 * POS "คัดลอกรูปบิล" (docs/pos-bill-image.md): the page sends the bill picture as a PNG data URL and the app puts it
 * on the system clipboard. Client PCs open the server over plain http://<LAN IP>, where the browser itself may not
 * write images to the clipboard. Only a real PNG of a sensible size is accepted.
 */
const MAX_BYTES = 20 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** data:image/png;base64,... -> PNG bytes, or null */
function pngFromDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil((MAX_BYTES * 4) / 3) + 64) return null;
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!m) return null;
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < PNG_MAGIC.length || buf.length > MAX_BYTES || !buf.subarray(0, 8).equals(PNG_MAGIC)) return null;
  return buf;
}

/** Copy the picture; returns false when it is not a PNG (nothing is copied). */
function copyPngToClipboard(dataUrl, { clipboard, nativeImage }) {
  const buf = pngFromDataUrl(dataUrl);
  if (!buf) return false;
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return false;
  clipboard.writeImage(img);
  return true;
}

module.exports = { pngFromDataUrl, copyPngToClipboard };
