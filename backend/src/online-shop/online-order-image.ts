import * as fs from 'fs';
import * as path from 'path';
import { Logger } from '@nestjs/common';
import { storedVariantPicks, variantPicksNote } from '../../../shared/src/variant-picks';

/**
 * Picture of a new online order for the staff LINE group (owner 2026-12-30, docs/online-order-staff-image.md):
 * the bill as the customer sent it, every line with its colour / pattern picks and the customer's line note, drawn on
 * the server (nobody's screen needs to be open). Long orders become up to MAX_PICTURES pictures of LINES_PER_PICTURE
 * lines or more.
 * Drawn with @napi-rs/canvas and the bundled Sarabun font (assets/fonts, SIL OFL). When the canvas module cannot load
 * (a machine without its prebuilt binary) the alert goes as text only.
 */
export type StaffImageOrder = {
  orderNo: string;
  createdAt: Date;
  contactName: string;
  contactPhone: string;
  fulfillment: string;
  address: string | null;
  note: string | null;
  subtotal: number;
  deliveryFee: number | null;
  totalAmount: number;
  items: { productName: string; unitName: string; quantity: number; unitPrice: number; total: number; variantPicks: unknown; note: string | null }[];
};

export const LINES_PER_PICTURE = 15;
export const MAX_PICTURES = 4;
const W = 1040;
const PAD = 40;
const FONT = 'Sarabun';
const log = new Logger('OnlineOrderImage');

type Canvas = typeof import('@napi-rs/canvas');
let canvasMod: Canvas | null | undefined;

/** the canvas module with the Thai font registered, or null when it cannot load here */
function canvas(): Canvas | null {
  if (canvasMod !== undefined) return canvasMod;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@napi-rs/canvas') as Canvas;
    const dir = [
      path.join(__dirname, '..', '..', 'assets', 'fonts'), // src/online-shop (tests)
      path.join(__dirname, '..', '..', '..', '..', 'assets', 'fonts'), // dist/backend/src/online-shop
      path.join(process.cwd(), 'assets', 'fonts'),
    ].find((d) => fs.existsSync(path.join(d, 'Sarabun-Regular.ttf')));
    if (!dir) throw new Error('Sarabun font not found (backend/assets/fonts)');
    mod.GlobalFonts.registerFromPath(path.join(dir, 'Sarabun-Regular.ttf'), FONT);
    mod.GlobalFonts.registerFromPath(path.join(dir, 'Sarabun-Bold.ttf'), FONT);
    canvasMod = mod;
  } catch (e) {
    log.warn(`order pictures off: ${(e as Error)?.message || e}`);
    canvasMod = null;
  }
  return canvasMod;
}

const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = (n: number) => (Number.isInteger(n) ? String(n) : n.toLocaleString('en-US', { maximumFractionDigits: 2 }));
const when = (d: Date) =>
  d.toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) + ' น.';

type Ctx = ReturnType<ReturnType<Canvas['createCanvas']>['getContext']>;

const words = new Intl.Segmenter('th', { granularity: 'word' });
const graphemes = new Intl.Segmenter('th', { granularity: 'grapheme' });

/** `text` in lines no wider than `max`, broken between Thai words (a too-long word between letters, never inside one) */
function wrap(g: Ctx, text: string, max: number): string[] {
  const out: string[] = [];
  const fits = (s: string) => g.measureText(s).width <= max;
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const { segment } of words.segment(para)) {
      if (fits(line + segment)) {
        line += segment;
        continue;
      }
      if (line.trim()) out.push(line.trimEnd());
      line = segment.trimStart();
      // one word wider than the line: by letter (with its vowels / tone marks)
      while (!fits(line)) {
        let part = '';
        for (const { segment: ch } of graphemes.segment(line)) {
          if (!fits(part + ch) && part) break;
          part += ch;
        }
        out.push(part);
        line = line.slice(part.length);
      }
    }
    out.push(line.trimEnd());
  }
  return out.filter((l, i, a) => l || a.length === 1);
}

/** the pictures (JPEG) and their previews; [] when pictures are off on this machine */
export function renderStaffOrderImages(o: StaffImageOrder, storeName: string): { image: Buffer; preview: Buffer }[] {
  const mod = canvas();
  if (!mod) return [];
  const pages: StaffImageOrder['items'][] = [];
  // at most MAX_PICTURES (text + 4 pictures = one LINE push): a long order puts more lines in each picture
  const per = Math.max(LINES_PER_PICTURE, Math.ceil(o.items.length / MAX_PICTURES));
  for (let i = 0; i < o.items.length; i += per) pages.push(o.items.slice(i, i + per));
  if (!pages.length) pages.push([]);
  return pages.map((items, p) => drawPage(mod, o, storeName, items, p, pages.length, p * per));
}

function drawPage(mod: Canvas, o: StaffImageOrder, storeName: string, items: StaffImageOrder['items'], page: number, pages: number, first: number) {
  const last = page === pages - 1;
  // measure on a scratch canvas, then draw at the real height
  const draw = (g: Ctx | null, measure: Ctx) => {
    let y = PAD;
    const text = (s: string, x: number, size: number, opts: { bold?: boolean; color?: string; align?: 'left' | 'right'; max?: number } = {}) => {
      const c = g ?? measure;
      c.font = `${opts.bold ? 'bold ' : ''}${size}px ${FONT}`;
      c.textAlign = opts.align ?? 'left';
      c.fillStyle = opts.color ?? '#111827';
      if (g) g.fillText(s, x, y + size);
    };
    const lines = (s: string, x: number, size: number, max: number, color = '#111827', bold = false) => {
      measure.font = `${bold ? 'bold ' : ''}${size}px ${FONT}`;
      for (const l of wrap(measure, s, max)) {
        text(l, x, size, { color, bold });
        y += size * 1.45;
      }
    };
    const rule = (color = '#d1d5db', width = 2) => {
      if (g) {
        g.strokeStyle = color;
        g.lineWidth = width;
        g.beginPath();
        g.moveTo(PAD, y);
        g.lineTo(W - PAD, y);
        g.stroke();
      }
    };

    // header
    if (g) {
      g.fillStyle = '#16a34a';
      g.fillRect(0, 0, W, 8);
    }
    text(`ออเดอร์ออนไลน์ใหม่ ${o.orderNo}`, PAD, 40, { bold: true });
    if (pages > 1) text(`รูป ${page + 1}/${pages}`, W - PAD, 28, { align: 'right', color: '#6b7280' });
    y += 58;
    text(`${storeName} · ${when(o.createdAt)}`, PAD, 26, { color: '#4b5563' });
    y += 42;
    lines(`ลูกค้า: ${o.contactName}  โทร ${o.contactPhone}`, PAD, 28, W - PAD * 2, '#111827', true);
    lines(o.fulfillment === 'PICKUP' ? 'รับเองที่ร้าน' : `ร้านไปส่ง: ${o.address || '-'}`, PAD, 26, W - PAD * 2, '#374151');
    if (o.note) lines(`หมายเหตุลูกค้า: ${o.note}`, PAD, 26, W - PAD * 2, '#b45309', true);
    y += 10;
    rule('#111827', 3);
    y += 14;

    // lines
    for (const [i, it] of items.entries()) {
      const picks = storedVariantPicks(it.variantPicks);
      const nameMax = W - PAD * 2 - 260;
      // the number on its own, the name wrapped beside it (a long Thai name has no space to break at)
      measure.font = `bold 28px ${FONT}`;
      const num = `${first + i + 1}. `;
      const numW = measure.measureText(num).width;
      const nameLines = wrap(measure, it.productName, nameMax - numW);
      const top = y;
      text(num, PAD, 28, { bold: true });
      for (const l of nameLines) {
        text(l, PAD + numW, 28, { bold: true });
        y += 40;
      }
      const end = y;
      y = top;
      text(`฿${money(it.total)}`, W - PAD, 28, { bold: true, align: 'right' });
      y = end;
      text(`${qty(it.quantity)} ${it.unitName} × ฿${money(it.unitPrice)}`, PAD + 36, 24, { color: '#4b5563' });
      y += 36;
      if (picks.length) lines(`สี/ลาย: ${variantPicksNote(picks, it.quantity)}`, PAD + 36, 24, W - PAD * 2 - 36, '#1d4ed8');
      if (it.note) {
        // the customer's note on the line: highlighted so the picker sees it
        measure.font = `bold 26px ${FONT}`;
        const nl = wrap(measure, `โน้ต: ${it.note}`, W - PAD * 2 - 60);
        const h = nl.length * 26 * 1.45 + 14;
        if (g) {
          g.fillStyle = '#fef3c7';
          g.fillRect(PAD + 28, y - 2, W - PAD * 2 - 28, h);
        }
        y += 6;
        for (const l of nl) {
          text(l, PAD + 40, 26, { bold: true, color: '#92400e' });
          y += 26 * 1.45;
        }
        y += 10;
      }
      y += 10;
      rule();
      y += 14;
    }

    // totals (last picture)
    if (last) {
      const row = (label: string, value: string, bold = false, size = 28) => {
        text(label, W - PAD - 260, size, { bold, align: 'right', color: bold ? '#111827' : '#4b5563' });
        text(value, W - PAD, size, { bold, align: 'right' });
        y += size * 1.5;
      };
      row(`${o.items.length} รายการ รวม`, `฿${money(o.subtotal)}`);
      if (o.fulfillment !== 'PICKUP') row('ค่าส่ง', o.deliveryFee === null ? 'รอร้านคิด' : `฿${money(o.deliveryFee)}`);
      row('ยอดสุทธิ', `฿${money(o.totalAmount)}`, true, 36);
    } else {
      text(`ต่อรูปถัดไป (${first + items.length}/${o.items.length} รายการ)`, PAD, 24, { color: '#6b7280' });
      y += 36;
    }
    return y + PAD - 10;
  };

  const scratch = mod.createCanvas(W, 10).getContext('2d');
  const h = Math.ceil(draw(null, scratch));
  const c = mod.createCanvas(W, h);
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, h);
  draw(g, scratch);
  const image = c.toBuffer('image/jpeg', 90);
  // preview for the chat list: 240 px wide (LINE: at most 1 MB)
  const pw = 240;
  const ph = Math.max(1, Math.round((h * pw) / W));
  const pc = mod.createCanvas(pw, ph);
  pc.getContext('2d').drawImage(c, 0, 0, pw, ph);
  return { image, preview: pc.toBuffer('image/jpeg', 80) };
}
