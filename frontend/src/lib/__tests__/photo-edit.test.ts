import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { eraseRect } from '@/lib/photo-edit/erase';
import {
  boxFromDrag, commitEdit, copyEdits, dragBox, EMPTY_HISTORY, fitLogo, isEdited, logoBox, logoPlace, MIN_SIDE, NO_EDITS, redoEdit, toPixels, undoEdit,
  withLogosOf, type Mark, type PhotoEdits,
} from '@/lib/photo-edit/ops';
import { makeZip, uniqueNames } from '@/lib/photo-edit/zip';

const mark = (id: string): PhotoEdits => ({ crop: null, marks: [{ id, kind: 'erase', box: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 } }] });

describe('photo editor frames', () => {
  it('a drag in any direction makes a frame inside the picture; a click makes none', () => {
    const b = boxFromDrag(0.8, 0.9, 0.5, 1.4)!;
    expect(b.x).toBeCloseTo(0.5); expect(b.y).toBeCloseTo(0.9); expect(b.w).toBeCloseTo(0.3); expect(b.h).toBeCloseTo(0.1);
    expect(boxFromDrag(0.5, 0.5, 0.505, 0.9)).toBeNull();
  });

  it('moving and resizing stay inside the picture and never flip', () => {
    const b = { x: 0.5, y: 0.5, w: 0.3, h: 0.2 };
    expect(dragBox(b, 'move', 5, -5)).toEqual({ x: 0.7, y: 0, w: 0.3, h: 0.2 });
    const se = dragBox(b, 'se', 5, -5);
    expect(se.x + se.w).toBeCloseTo(1);
    expect(se.h).toBeCloseTo(MIN_SIDE);
    const w = dragBox(b, 'w', -0.1, 0.4);
    expect(w.x).toBeCloseTo(0.4); expect(w.w).toBeCloseTo(0.4); expect(w.h).toBeCloseTo(0.2);
  });

  it('pixels: whole, inside the picture, at least one', () => {
    expect(toPixels({ x: 0, y: 0, w: 1, h: 1 }, 300, 200)).toEqual({ x0: 0, y0: 0, x1: 300, y1: 200 });
    expect(toPixels({ x: 0.98, y: 0.98, w: 0.02, h: 0.02 }, 10, 10)).toEqual({ x0: 9, y0: 9, x1: 10, y1: 10 });
  });

  it('undo / redo; copied frames get their own ids', () => {
    const a = mark('a');
    const b = mark('b');
    const h = commitEdit(commitEdit(EMPTY_HISTORY, a), b);
    expect(undoEdit(h).present).toBe(a);
    expect(redoEdit(undoEdit(h)).present).toBe(b);
    expect(undoEdit(undoEdit(undoEdit(h))).present).toBe(NO_EDITS);
    expect(redoEdit(commitEdit(undoEdit(h), NO_EDITS)).present).toBe(NO_EDITS);
    expect([isEdited(NO_EDITS), isEdited(a), isEdited({ marks: [], crop: { x: 0, y: 0, w: 0.5, h: 1 } })]).toEqual([false, true, true]);
    // typing a label text is one step
    const typed = commitEdit(commitEdit(commitEdit(EMPTY_HISTORY, a), b, 'text:b'), mark('c'), 'text:b');
    expect(undoEdit(typed).present).toBe(a);
    const c = copyEdits(a);
    expect(c.marks[0]).toMatchObject({ kind: 'erase', box: a.marks[0].box });
    expect(c.marks[0].id).not.toBe('a');
  });
});

describe('blend into the background', () => {
  const W = 60, H = 40;
  /** left-to-right shaded background with a black "price" in the middle */
  const picture = () => {
    const d = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const price = x >= 20 && x < 40 && y >= 15 && y < 25;
      d.set(price ? [0, 0, 0, 255] : [100 + x * 2, 150, 200, 255], (y * W + x) * 4);
    }
    return d;
  };
  const at = (d: Uint8ClampedArray, x: number, y: number) => Array.from(d.slice((y * W + x) * 4, (y * W + x) * 4 + 4));

  it('the price is gone, the shading goes on, nothing outside the frame changes', () => {
    const d = picture();
    const before = picture();
    eraseRect(d, W, H, { x0: 18, y0: 13, x1: 42, y1: 27 });
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const [r, g, b, a] = at(d, x, y);
      if (x >= 18 && x < 42 && y >= 13 && y < 27) {
        expect(Math.abs(r - (100 + x * 2))).toBeLessThan(12);
        expect([g, b, a]).toEqual([150, 200, 255]);
      } else expect([r, g, b, a]).toEqual(at(before, x, y));
    }
  });

  it('a frame in the corner uses only the sides inside the picture; the whole picture becomes white', () => {
    const d = picture();
    eraseRect(d, W, H, { x0: 50, y0: 30, x1: W, y1: H });
    expect(at(d, 59, 39)[1]).toBe(150);
    eraseRect(d, W, H, { x0: 0, y0: 0, x1: W, y1: H });
    expect(at(d, 30, 20)).toEqual([255, 255, 255, 255]);
  });
});

describe('logo watermark', () => {
  const photo = { w: 800, h: 400 };
  const logo = { w: 200, h: 100 };
  const image = {} as HTMLImageElement;

  it('placed in a corner: keeps the logo shape, a margin, and stays inside the part that is kept', () => {
    const b = logoBox({ ax: 1, ay: 1, size: 0.5 }, logo, photo, null);
    expect(b.w * 800).toBeCloseTo(200); expect(b.h * 400).toBeCloseTo(100);
    expect((b.x + b.w) * 800).toBeCloseTo(788); expect((b.y + b.h) * 400).toBeCloseTo(388);
    const crop = { x: 0, y: 0, w: 0.5, h: 0.5 };
    const c = logoBox({ ax: 1, ay: 1, size: 0.5 }, logo, photo, crop);
    expect(c.x + c.w).toBeLessThan(0.5); expect(c.y + c.h).toBeLessThan(0.5);
  });

  it('place <-> frame, so a new size keeps the place', () => {
    for (const p of [{ ax: 0, ay: 1, size: 0.3 }, { ax: 0.5, ay: 0.5, size: 0.9 }, { ax: 1, ay: 0.2, size: 0.1 }]) {
      for (const crop of [null, { x: 0.2, y: 0.1, w: 0.6, h: 0.7 }]) {
        const back = logoPlace(logoBox(p, logo, photo, crop), photo, crop);
        expect(back.ax).toBeCloseTo(p.ax); expect(back.ay).toBeCloseTo(p.ay); expect(back.size).toBeCloseTo(p.size);
      }
    }
  });

  it('drawn without stretching, at the side where the frame is', () => {
    expect(fitLogo({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, { w: 100, h: 100 }, photo)).toEqual({ x: 600, y: 200, w: 200, h: 200 });
    expect(fitLogo({ x: 0, y: 0, w: 1, h: 1 }, { w: 100, h: 100 }, photo)).toEqual({ x: 200, y: 0, w: 400, h: 400 });
  });

  it('on all pictures: replaces only the logos; hidden prices and the crop of each picture stay', () => {
    const box = { x: 0.5, y: 0.5, w: 0.2, h: 0.2 };
    const mine: Mark = { id: 'e', kind: 'erase', box };
    const from: PhotoEdits = { marks: [mine, { id: 'l', kind: 'logo', box, image, opacity: 0.4 }], crop: null };
    const other: Mark = { id: 'x', kind: 'erase', box: { x: 0, y: 0, w: 0.1, h: 0.1 } };
    const crop = { x: 0.5, y: 0, w: 0.5, h: 1 };
    const to = withLogosOf(from, { marks: [other, { id: 'old', kind: 'logo', box, image, opacity: 1 }], crop });
    expect(to.crop).toEqual(crop);
    expect(to.marks).toHaveLength(2);
    expect(to.marks[0]).toEqual(other);
    expect(to.marks[1]).toMatchObject({ kind: 'logo', opacity: 0.4, box: { x: 0.75, y: 0.5, w: 0.1, h: 0.2 } });
    expect(to.marks[1].id).not.toBe('l');
  });
});

describe('zip of edited photos', () => {
  it('names: Windows-safe and used once', () => {
    expect(uniqueNames(['a/b.jpg', 'a:b.jpg', 'A-b.jpg', '', 'ไม่มีนามสกุล', 'ไม่มีนามสกุล'])).toEqual(['a-b.jpg', 'a-b (2).jpg', 'A-b (3).jpg', 'photo.jpg', 'ไม่มีนามสกุล', 'ไม่มีนามสกุล (2)']);
  });

  it('another ZIP reader gets every file back', () => {
    const files = [{ name: 'red.jpg', data: Uint8Array.of(1, 2, 3, 250) }, { name: 'blue.jpg', data: new Uint8Array(5000).fill(7) }];
    const cfb = XLSX.CFB.read(makeZip(files), { type: 'array' });
    for (const f of files) expect(Array.from(XLSX.CFB.find(cfb, f.name)!.content as Uint8Array)).toEqual(Array.from(f.data));
  });
});
