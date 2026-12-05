/**
 * Order of the choices in a picker (owner 2026-12-05, docs/searchable-pickers.md): "เรียงจากน้อยไปมาก ก-ฮ A-Z แต่ถ้า
 * ข้อมูลมีวันที่ เลขที่เอกสารกำกับก็ให้ยึดตาม วันที่ เลขที่เอกสาร ตัวอักษร".
 *
 *  1. a date, oldest first (choices without a date after the dated ones);
 *  2. a document number, in number order (SH2611-0002 before SH2611-0010);
 *  3. the name: numbers first (small to large), then Thai ก-ฮ (dictionary order: เ/แ/โ/ใ/ไ sort by their consonant),
 *     then English A-Z (any case), then anything else; numbers inside a name compare as numbers ("ท่อ 2" < "ท่อ 10").
 */
export interface SortableOption {
  label: string;
  /** ISO date / Date / epoch ms */
  date?: string | number | Date | null;
  docNo?: string | null;
}

const collator = new Intl.Collator('th', { numeric: true, sensitivity: 'base' });

/** 0 digit, 1 Thai, 2 Latin, 3 other (by the first letter / digit, leading spaces and marks skipped) */
function scriptRank(text: string): number {
  const m = /[0-9A-Za-z฀-๿]/.exec(text);
  if (!m) return 3;
  const c = m[0];
  if (c >= '0' && c <= '9') return 0;
  if (/[฀-๿]/.test(c)) return 1;
  return 2;
}

/** Names: numbers, then ก-ฮ, then A-Z, then others; natural number order inside. */
export function compareOptionText(a: string, b: string): number {
  const x = (a ?? '').trim();
  const y = (b ?? '').trim();
  const r = scriptRank(x) - scriptRank(y);
  return r !== 0 ? r : collator.compare(x, y);
}

function time(d: SortableOption['date']): number | null {
  if (d === null || d === undefined || d === '') return null;
  const t = d instanceof Date ? d.getTime() : typeof d === 'number' ? d : Date.parse(d);
  return Number.isFinite(t) ? t : null;
}

export function compareOptions(a: SortableOption, b: SortableOption): number {
  const ta = time(a.date);
  const tb = time(b.date);
  if (ta !== null || tb !== null) {
    if (ta === null) return 1;
    if (tb === null) return -1;
    if (ta !== tb) return ta - tb;
  }
  const da = (a.docNo ?? '').trim();
  const db = (b.docNo ?? '').trim();
  if (da || db) {
    if (!da) return 1;
    if (!db) return -1;
    const c = collator.compare(da, db);
    if (c !== 0) return c;
  }
  return compareOptionText(a.label, b.label);
}

/** A sorted copy (stable). */
export function sortOptions<T extends SortableOption>(items: readonly T[]): T[] {
  return items.map((it, i) => ({ it, i })).sort((p, q) => compareOptions(p.it, q.it) || p.i - q.i).map((r) => r.it);
}

/** A sorted copy of records by their name (and optional date / document number). */
export function sortByName<T>(items: readonly T[], key: (item: T) => SortableOption): T[] {
  return items.map((it, i) => ({ it, k: key(it), i })).sort((p, q) => compareOptions(p.k, q.k) || p.i - q.i).map((r) => r.it);
}
