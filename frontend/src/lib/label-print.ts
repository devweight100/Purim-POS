import type { ElectronAPI, ElectronPrintResult } from './electron-api';

/**
 * Barcode sticker printing through the desktop app (docs/barcode-label-printing.md).
 *
 * Desktop apps with `printCapabilities.labelPages >= 1` print each sticker row as one page of
 * exactly (row width x label height). Older desktop apps only know 'a4' / '80mm': silently
 * printing a sticker job as 'a4' made the label driver receive an A4 page and feed blank
 * stickers, so for them the page opens the Windows print dialog instead (and says why).
 */

export type LabelRenderMode = 'image' | 'vector';

export interface LabelRowSize {
  widthMm: number;
  heightMm: number;
}

export interface LabelPrintRequest {
  html: string;
  format: 'label';
  printerName: string;
  showDialog: boolean;
  label: { widthMm: number; heightMm: number; dpi: number; render: LabelRenderMode };
}

export const LABEL_DEFAULT_DPI = 203;
export const LABEL_RENDER_STORAGE_KEY = 'purim_barcode_label_render_v1';

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Width of one printed row (stickers across + the gaps between them) and its height, in mm. */
export function labelRowSizeMm(cfg: { widthMm: number; heightMm: number; columns: number; gapMm: number }): LabelRowSize {
  const cols = Math.max(1, Math.round(Number(cfg.columns) || 1));
  const width = Number(cfg.widthMm) * cols + Number(cfg.gapMm || 0) * Math.max(0, cols - 1);
  return { widthMm: round2(width), heightMm: round2(Number(cfg.heightMm)) };
}

/** Does this desktop app print label pages at their real size? (false in a plain browser) */
export function desktopSupportsLabelPrint(electron: ElectronAPI | undefined): boolean {
  const n = Number(electron?.printCapabilities?.labelPages ?? 0);
  return Boolean(electron?.printSilent) && n >= 1;
}

/** The print job for a desktop app that supports format 'label'. */
export function buildLabelPrintRequest(
  html: string,
  size: LabelRowSize,
  opts: { printerName?: string; showDialog?: boolean; render?: LabelRenderMode; dpi?: number } = {},
): LabelPrintRequest {
  const printerName = String(opts.printerName || '').trim();
  return {
    html,
    format: 'label',
    printerName,
    showDialog: Boolean(opts.showDialog) || !printerName,
    label: {
      widthMm: size.widthMm,
      heightMm: size.heightMm,
      dpi: opts.dpi && opts.dpi >= 100 && opts.dpi <= 600 ? Math.round(opts.dpi) : LABEL_DEFAULT_DPI,
      render: opts.render === 'vector' ? 'vector' : 'image',
    },
  };
}

/**
 * Turn whatever printSilent resolved with into ok / a Thai reason. Old apps resolve with
 * nothing useful, which is treated as sent.
 */
export function interpretPrintResult(res: unknown): { ok: boolean; reason: string } {
  if (!res || typeof res !== 'object') return { ok: true, reason: '' };
  const r = res as ElectronPrintResult;
  if (r.success === false) {
    const reason = String(r.failureReason || r.error || '').trim();
    if (/cancel/i.test(reason)) return { ok: false, reason: 'ยกเลิกการพิมพ์แล้ว' };
    return { ok: false, reason: reason || 'เครื่องพิมพ์แจ้งว่าพิมพ์ไม่สำเร็จ' };
  }
  return { ok: true, reason: '' };
}

/** Hint shown when an old desktop app has to use the Windows print dialog. */
export function oldClientLabelHint(size: LabelRowSize): string {
  return `โปรแกรม POS เครื่องนี้เป็นรุ่นเก่า พิมพ์สติ๊กเกอร์อัตโนมัติไม่ได้ (จะออกเป็นดวงเปล่า) — ในหน้าต่างพิมพ์ให้เลือกเครื่องพิมพ์สติ๊กเกอร์ ขนาดกระดาษ ${size.widthMm} × ${size.heightMm} มม. และขนาด 100% หรืออัปเดตโปรแกรม POS บนเครื่องนี้`;
}

export function loadLabelRenderMode(): LabelRenderMode {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(LABEL_RENDER_STORAGE_KEY) === 'vector' ? 'vector' : 'image';
  } catch {
    return 'image';
  }
}

export function saveLabelRenderMode(mode: LabelRenderMode): void {
  try {
    window.localStorage.setItem(LABEL_RENDER_STORAGE_KEY, mode);
  } catch {
    // UI preference only
  }
}
