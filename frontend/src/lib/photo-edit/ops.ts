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
  | ({ id: string; kind: 'cover'; box: Box } & CoverStyle);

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
