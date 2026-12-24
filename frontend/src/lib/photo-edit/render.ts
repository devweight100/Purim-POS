import { eraseRect } from './erase';
import { fitLogo, toPixels, type Box, type Mark, type PhotoEdits } from './ops';

/** Same limits as a normal photo upload (components/products/product-helpers.ts compressImage). */
const PHOTO_PX = 900;
const THUMB_PX = 240;
/** A photo is saved a second time here, so a little better than the first time (0.82). */
const QUALITY = 0.9;
/** Pictures from the computer (phone cameras: 4000 px and more) are worked on at this size. */
const WORK_PX = 2000;

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('เปิดรูปไม่ได้'));
    img.src = src;
  });
}

export function workSize(img: HTMLImageElement): { w: number; h: number } {
  const k = Math.min(1, WORK_PX / Math.max(img.naturalWidth, img.naturalHeight, 1));
  return { w: Math.max(1, Math.round(img.naturalWidth * k)), h: Math.max(1, Math.round(img.naturalHeight * k)) };
}

const context = (canvas: HTMLCanvasElement) => {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('เบราว์เซอร์นี้แต่งรูปไม่ได้');
  return ctx;
};

/** Draw the picture with its frames (not the crop) on `canvas`. Blends first, labels over them, logos on top. */
export function drawEdits(canvas: HTMLCanvasElement, img: HTMLImageElement, marks: Mark[]): void {
  const { w, h } = workSize(img);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = context(canvas);
  // JPEG has no transparency: see-through PNGs get a white background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const erases = marks.filter((m) => m.kind === 'erase');
  if (erases.length) {
    const pixels = ctx.getImageData(0, 0, w, h);
    for (const m of erases) eraseRect(pixels.data, w, h, toPixels(m.box, w, h));
    ctx.putImageData(pixels, 0, 0);
  }
  for (const m of marks) if (m.kind === 'cover') drawCover(ctx, m, w, h);
  for (const m of marks) {
    if (m.kind !== 'logo') continue;
    const r = fitLogo(m.box, { w: m.image.naturalWidth, h: m.image.naturalHeight }, { w, h });
    ctx.save();
    ctx.globalAlpha = m.opacity;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(m.image, r.x, r.y, r.w, r.h);
    ctx.restore();
  }
}

function drawCover(ctx: CanvasRenderingContext2D, m: Extract<Mark, { kind: 'cover' }>, w: number, h: number) {
  const r = toPixels(m.box, w, h);
  const [bw, bh] = [r.x1 - r.x0, r.y1 - r.y0];
  ctx.fillStyle = m.color;
  ctx.beginPath();
  if (m.shape === 'ellipse') ctx.ellipse(r.x0 + bw / 2, r.y0 + bh / 2, bw / 2, bh / 2, 0, 0, Math.PI * 2);
  else ctx.roundRect(r.x0, r.y0, bw, bh, m.shape === 'round' ? Math.min(bw, bh) * 0.2 : 0);
  ctx.fill();
  const text = m.text.trim();
  if (!text) return;
  const font = (px: number) => `600 ${px}px ${getComputedStyle(document.body).fontFamily || 'sans-serif'}`;
  const room = m.shape === 'ellipse' ? 0.75 : 0.88;
  let size = bh * 0.6;
  ctx.font = font(size);
  size = Math.max(1, size * Math.min(1, (bw * room) / Math.max(1, ctx.measureText(text).width)));
  ctx.font = font(size);
  ctx.fillStyle = m.textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, r.x0 + bw / 2, r.y0 + bh / 2);
}

/** The finished picture (frames and crop), no side longer than `maxPx`. */
export function renderEdited(img: HTMLImageElement, edits: PhotoEdits, maxPx: number): HTMLCanvasElement {
  const full = document.createElement('canvas');
  drawEdits(full, img, edits.marks);
  const r = toPixels(edits.crop ?? { x: 0, y: 0, w: 1, h: 1 }, full.width, full.height);
  const [w, h] = [r.x1 - r.x0, r.y1 - r.y0];
  const k = Math.min(1, maxPx / Math.max(w, h));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(w * k));
  out.height = Math.max(1, Math.round(h * k));
  const ctx = context(out);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(full, r.x0, r.y0, w, h, 0, 0, out.width, out.height);
  return out;
}

/** What is saved for a product photo: the picture and its small copy for lists. */
export function exportPhoto(img: HTMLImageElement, edits: PhotoEdits): { dataUrl: string; thumbDataUrl: string } {
  return {
    dataUrl: renderEdited(img, edits, PHOTO_PX).toDataURL('image/jpeg', QUALITY),
    thumbDataUrl: renderEdited(img, edits, THUMB_PX).toDataURL('image/jpeg', 0.82),
  };
}

/** The finished picture as a JPEG file (downloads: full working size). */
export async function exportJpeg(img: HTMLImageElement, edits: PhotoEdits): Promise<Uint8Array> {
  const canvas = renderEdited(img, edits, WORK_PX);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', QUALITY));
  if (!blob) throw new Error('สร้างไฟล์รูปไม่สำเร็จ');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Colour of the picture at a point (mean of 5 x 5 pixels), as #rrggbb. */
export function colorAt(img: HTMLImageElement, p: Pick<Box, 'x' | 'y'>): string {
  const canvas = document.createElement('canvas');
  drawEdits(canvas, img, []);
  const x = Math.min(canvas.width - 1, Math.max(0, Math.round(p.x * canvas.width) - 2));
  const y = Math.min(canvas.height - 1, Math.max(0, Math.round(p.y * canvas.height) - 2));
  const { data } = context(canvas).getImageData(x, y, Math.min(5, canvas.width - x), Math.min(5, canvas.height - y));
  const mean = [0, 1, 2].map((c) => {
    let sum = 0;
    for (let i = c; i < data.length; i += 4) sum += data[i];
    return Math.round(sum / (data.length / 4));
  });
  return `#${mean.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
