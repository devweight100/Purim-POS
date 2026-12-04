/**
 * Draft number fields (DraftNumberInput): the text the user types is kept as typed while the
 * field is being edited (empty, "2.", "0.") and is only turned into a number, validated and
 * clamped when it is committed (blur, Enter, or a typing pause when the text is already a valid
 * value). A controlled number input that clamps on every keystroke fights the user: clearing
 * "2" put the minimum or the default straight back, so "2" could not be replaced by "5".
 */

export interface DraftNumberRules {
  min?: number;
  max?: number;
  /** whole numbers only (copies, columns, lines) */
  integer?: boolean;
  /** decimals kept at commit (default 2) */
  decimals?: number;
}

/** Keep only what can be part of a number: digits, one decimal point (',' counts as '.'), a leading '-' when negatives are allowed. */
export function sanitizeDraft(raw: string, rules: DraftNumberRules = {}): string {
  const allowNegative = rules.min !== undefined && rules.min < 0;
  let text = String(raw ?? '').replace(/,/g, '.').replace(/\s+/g, '');
  const negative = allowNegative && text.startsWith('-');
  text = text.replace(/[^0-9.]/g, '');
  if (rules.integer) text = text.replace(/\./g, '');
  const dot = text.indexOf('.');
  if (dot >= 0) text = text.slice(0, dot + 1) + text.slice(dot + 1).replace(/\./g, '');
  return (negative ? '-' : '') + text;
}

/** The number a draft stands for, or null when there is none yet ('', '.', '-'). "2." is 2. */
export function parseDraft(raw: string): number | null {
  const text = String(raw ?? '').trim().replace(/,/g, '.');
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function roundTo(n: number, rules: DraftNumberRules): number {
  if (rules.integer) return Math.round(n);
  const d = Math.max(0, Math.min(6, rules.decimals ?? 2));
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

/** Clamp + round a number to the field's rules. */
export function clampNumber(n: number, rules: DraftNumberRules = {}): number {
  let v = roundTo(n, rules);
  if (rules.min !== undefined) v = Math.max(rules.min, v);
  if (rules.max !== undefined) v = Math.min(rules.max, v);
  return v;
}

/**
 * The value a draft commits to: parsed, rounded and clamped; an empty / unfinished draft keeps
 * the previous value (`fallback`).
 */
export function commitDraft(raw: string, fallback: number, rules: DraftNumberRules = {}): number {
  const n = parseDraft(raw);
  if (n === null) return clampNumber(fallback, rules);
  return clampNumber(n, rules);
}

/**
 * May a typing pause commit this draft? Only when it already is a finished, valid value (no
 * trailing '.', inside min..max, whole when integer): a pause never clamps or rewrites what the
 * user is still typing ("4" on the way to "45" in a field whose minimum is 20).
 */
export function canCommitWhileTyping(raw: string, rules: DraftNumberRules = {}): boolean {
  const text = String(raw ?? '').trim();
  if (!text || text.endsWith('.') || text === '-') return false;
  const n = parseDraft(text);
  if (n === null) return false;
  if (rules.integer && !Number.isInteger(n)) return false;
  if (rules.min !== undefined && n < rules.min) return false;
  if (rules.max !== undefined && n > rules.max) return false;
  return roundTo(n, rules) === n;
}

/** ArrowUp / ArrowDown: one step from the current draft (or value), clamped. */
export function stepDraft(raw: string, fallback: number, direction: 1 | -1, step: number, rules: DraftNumberRules = {}): number {
  const base = parseDraft(raw) ?? fallback;
  const s = Number(step) > 0 ? Number(step) : 1;
  return clampNumber(base + direction * s, { ...rules, decimals: Math.max(rules.decimals ?? 2, decimalsOf(s)) });
}

function decimalsOf(n: number): number {
  const t = String(n);
  const i = t.indexOf('.');
  return i < 0 ? 0 : t.length - i - 1;
}

/** How a committed value is shown in the field. */
export function formatDraftValue(n: number): string {
  return Number.isFinite(n) ? String(n) : '';
}
