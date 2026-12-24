/**
 * Photo editor rules (docs/product-photo-edit.md): frames drawn on a product photo to hide a price (blend into the
 * background or cover with a label) and the crop. Every position is a fraction (0..1) of the ORIGINAL picture, so the
 * same frames can be used on pictures of other sizes and the small list copy shows the same result.
 */
export interface Box { x: number; y: number; w: number; h: number }

export type CoverShape = 'rect' | 'round' | 'ellipse';
export interface CoverStyle { shape: CoverShape; color: string; text: string; textColor: string }

export type Mark =
  | { id: string; kind: 'erase'; box: Box }
  | ({ id: string; kind: 'cover'; box: Box } & CoverStyle)
  | LogoMark;
/** Logo watermark: the whole logo inside the frame, never stretched. `opacity` 0..1. */
export interface LogoMark { id: string; kind: 'logo'; box: Box; image: HTMLImageElement; opacity: number }

export interface PhotoEdits { marks: Mark[]; crop: Box | null }
export type PhotoTool = Mark['kind'] | 'crop';
/** compass side(s) a resize handle moves, or 'move' */
export type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const NO_EDITS: PhotoEdits = { marks: [], crop: null };
export const DEFAULT_COVER: CoverStyle = { shape: 'round', color: '#ffffff', text: '', textColor: '#111827' };
/** smallest frame side, as a fraction of the picture */
export const MIN_SIDE = 0.02;

export const isEdited = (e: PhotoEdits | undefined): boolean => !!e && (e.marks.length > 0 || e.crop !== null);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Frame between two points of a drag, cut at the picture's edges; null when it is only a click. */
export function boxFromDrag(x0: number, y0: number, x1: number, y1: number): Box | null {
  const [ax, bx] = [clamp(Math.min(x0, x1), 0, 1), clamp(Math.max(x0, x1), 0, 1)];
  const [ay, by] = [clamp(Math.min(y0, y1), 0, 1), clamp(Math.max(y0, y1), 0, 1)];
  if (bx - ax < MIN_SIDE || by - ay < MIN_SIDE) return null;
  return { x: ax, y: ay, w: bx - ax, h: by - ay };
}

/** Move a frame, or drag one of its sides / corners; it stays inside the picture and never flips over. */
export function dragBox(b: Box, handle: Handle, dx: number, dy: number): Box {
  if (handle === 'move') return { ...b, x: clamp(b.x + dx, 0, 1 - b.w), y: clamp(b.y + dy, 0, 1 - b.h) };
  let [l, t, r, d] = [b.x, b.y, b.x + b.w, b.y + b.h];
  if (handle.includes('w')) l = clamp(l + dx, 0, r - MIN_SIDE);
  if (handle.includes('e')) r = clamp(r + dx, l + MIN_SIDE, 1);
  if (handle.includes('n')) t = clamp(t + dy, 0, d - MIN_SIDE);
  if (handle.includes('s')) d = clamp(d + dy, t + MIN_SIDE, 1);
  return { x: l, y: t, w: r - l, h: d - t };
}

export interface PixelRect { x0: number; y0: number; x1: number; y1: number }

/** Whole pixels of a frame on a picture of w x h (x1 / y1 are exclusive; at least 1 px each way). */
export function toPixels(b: Box, w: number, h: number): PixelRect {
  const x0 = clamp(Math.floor(b.x * w), 0, w - 1);
  const y0 = clamp(Math.floor(b.y * h), 0, h - 1);
  return { x0, y0, x1: clamp(Math.ceil((b.x + b.w) * w), x0 + 1, w), y1: clamp(Math.ceil((b.y + b.h) * h), y0 + 1, h) };
}

let seq = 0;
export const newMarkId = () => `m${++seq}`;

/** The same frames for another picture (own ids). */
export const copyEdits = (e: PhotoEdits): PhotoEdits => ({ crop: e.crop, marks: e.marks.map((m) => ({ ...m, id: newMarkId() })) });

// ─── logo watermark ───
/** free space between a placed logo and the picture's edge, and its size: fractions of the picture's short side */
const LOGO_MARGIN = 0.03;
export const LOGO_SIZE = { min: 0.1, max: 0.9, start: 0.3 };
const WHOLE: Box = { x: 0, y: 0, w: 1, h: 1 };
interface Size { w: number; h: number }
/** Where a logo sits (0 = left / top, 0.5 = middle, 1 = right / bottom) and its longest side. */
export interface LogoPlace { ax: number; ay: number; size: number }

/** Frame of a logo in the part of the picture that is kept (`crop`), as wide and high as the logo itself. */
export function logoBox({ ax, ay, size }: LogoPlace, logo: Size, photo: Size, crop: Box | null): Box {
  const area = crop ?? WHOLE;
  const [aw, ah] = [area.w * photo.w, area.h * photo.h];
  const short = Math.min(aw, ah);
  const k = (size * short) / Math.max(logo.w, logo.h);
  const [w, h, m] = [logo.w * k, logo.h * k, LOGO_MARGIN * short];
  return {
    x: area.x + (m + ax * (aw - w - 2 * m)) / photo.w,
    y: area.y + (m + ay * (ah - h - 2 * m)) / photo.h,
    w: w / photo.w,
    h: h / photo.h,
  };
}

/** The other way round, for a frame that was drawn or dragged by hand. */
export function logoPlace(box: Box, photo: Size, crop: Box | null): LogoPlace {
  const area = crop ?? WHOLE;
  const [aw, ah] = [area.w * photo.w, area.h * photo.h];
  const short = Math.min(aw, ah);
  const [w, h, m] = [box.w * photo.w, box.h * photo.h, LOGO_MARGIN * short];
  const along = (start: number, room: number) => (room > 0 ? clamp((start - m) / room, 0, 1) : 0.5);
  return {
    ax: along((box.x - area.x) * photo.w, aw - w - 2 * m),
    ay: along((box.y - area.y) * photo.h, ah - h - 2 * m),
    size: clamp(Math.max(w, h) / short, LOGO_SIZE.min, LOGO_SIZE.max),
  };
}

/** Pixels of the logo inside its frame: whole logo, kept at the side of the picture where the frame is. */
export function fitLogo(box: Box, logo: Size, photo: Size): { x: number; y: number; w: number; h: number } {
  const [bw, bh] = [box.w * photo.w, box.h * photo.h];
  const k = Math.min(bw / logo.w, bh / logo.h);
  const [w, h] = [logo.w * k, logo.h * k];
  const side = (start: number, length: number) => (length < 1 ? start / (1 - length) : 0.5);
  return { x: box.x * photo.w + (bw - w) * side(box.x, box.w), y: box.y * photo.h + (bh - h) * side(box.y, box.h), w, h };
}

/**
 * The logos of picture `from` on another picture: same place in the part that is kept. They replace the logos there;
 * its other frames (hidden prices) and its crop stay.
 */
export function withLogosOf(from: PhotoEdits, to: PhotoEdits): PhotoEdits {
  const [a, b] = [from.crop ?? WHOLE, to.crop ?? WHOLE];
  const logos = from.marks.flatMap((m) => (m.kind !== 'logo' ? [] : [{
    ...m,
    id: newMarkId(),
    box: { x: b.x + ((m.box.x - a.x) / a.w) * b.w, y: b.y + ((m.box.y - a.y) / a.h) * b.h, w: (m.box.w / a.w) * b.w, h: (m.box.h / a.h) * b.h },
  }]));
  return { ...to, marks: [...to.marks.filter((m) => m.kind !== 'logo'), ...logos] };
}

// ─── undo / redo, per picture ───
export interface EditHistory {
  past: PhotoEdits[];
  present: PhotoEdits;
  future: PhotoEdits[];
  /** what the last change was about, e.g. the text of one label */
  group?: string;
}
export const EMPTY_HISTORY: EditHistory = { past: [], present: NO_EDITS, future: [] };
const KEEP = 100;

/** One more undo step; changes of the same `group` in a row (typing a text, holding an arrow key) are one step. */
export const commitEdit = (h: EditHistory, next: PhotoEdits, group?: string): EditHistory =>
  ({ past: group && group === h.group ? h.past : [...h.past, h.present].slice(-KEEP), present: next, future: [], group });
export const undoEdit = (h: EditHistory): EditHistory =>
  h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h;
export const redoEdit = (h: EditHistory): EditHistory =>
  h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h;
