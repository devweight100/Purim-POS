import { describe, expect, it } from 'vitest';
import { canCommitWhileTyping, clampNumber, commitDraft, parseDraft, sanitizeDraft, stepDraft } from './draft-number';

/** Simulates typing into a DraftNumberInput: every keystroke keeps the raw text, commit happens once. */
function typeInto(start: string, keys: string[], rules = {}) {
  let text = start;
  for (const k of keys) text = k === 'Backspace' ? text.slice(0, -1) : sanitizeDraft(text + k, rules);
  return text;
}

describe('draft number fields (barcode label settings)', () => {
  it('clearing "2" and typing "5" gives 5 — the field is never refilled while typing', () => {
    const rules = { min: 0, max: 10 };
    const text = typeInto('2', ['Backspace'], rules);
    expect(text).toBe(''); // empty stays empty while editing
    expect(canCommitWhileTyping(text, rules)).toBe(false); // a pause does not put a value back
    const typed = typeInto(text, ['5'], rules);
    expect(typed).toBe('5');
    expect(commitDraft(typed, 2, rules)).toBe(5);
  });

  it('width 32 -> 45 with a minimum of 20: "4" on the way is neither clamped nor committed', () => {
    const rules = { min: 20, max: 110 };
    const text = typeInto('32', ['Backspace', 'Backspace', '4'], rules);
    expect(text).toBe('4');
    expect(canCommitWhileTyping(text, rules)).toBe(false);
    const done = typeInto(text, ['5'], rules);
    expect(canCommitWhileTyping(done, rules)).toBe(true);
    expect(commitDraft(done, 32, rules)).toBe(45);
  });

  it('decimals: "1." and "0." are kept while typing, "2." means 2, comma is a decimal point', () => {
    const rules = { min: 0.8, max: 3, decimals: 2 };
    expect(typeInto('', ['1', '.'], rules)).toBe('1.');
    expect(canCommitWhileTyping('1.', rules)).toBe(false);
    expect(typeInto('1.', ['3'], rules)).toBe('1.3');
    expect(commitDraft('1.3', 1.4, rules)).toBe(1.3);
    expect(parseDraft('2.')).toBe(2);
    expect(parseDraft('.5')).toBe(0.5);
    expect(sanitizeDraft('1,25', rules)).toBe('1.25');
    expect(sanitizeDraft('1.2.3', rules)).toBe('1.23');
    expect(sanitizeDraft('12abc', rules)).toBe('12');
    expect(commitDraft('1.234', 1, rules)).toBe(1.23);
  });

  it('clamps only at commit and shows the clamped value then', () => {
    expect(commitDraft('500', 50, { min: 20, max: 110 })).toBe(110);
    expect(commitDraft('4', 50, { min: 20, max: 110 })).toBe(20);
    expect(canCommitWhileTyping('500', { min: 20, max: 110 })).toBe(false);
    expect(clampNumber(-3, { min: 0 })).toBe(0);
  });

  it('empty or unfinished draft keeps the previous value (Esc / blur on an empty field)', () => {
    expect(commitDraft('', 25, { min: 15, max: 150 })).toBe(25);
    expect(commitDraft('.', 25, { min: 15, max: 150 })).toBe(25);
    expect(parseDraft('')).toBeNull();
    expect(parseDraft('-')).toBeNull();
  });

  it('integer fields (copies): no decimal point, whole numbers, 1..500', () => {
    const rules = { min: 1, max: 500, integer: true };
    expect(sanitizeDraft('12.5', rules)).toBe('125');
    expect(typeInto('1', ['Backspace', '1', '2'], rules)).toBe('12');
    expect(commitDraft('12', 1, rules)).toBe(12);
    expect(commitDraft('0', 3, rules)).toBe(1);
    expect(commitDraft('9999', 3, rules)).toBe(500);
    expect(canCommitWhileTyping('0', rules)).toBe(false);
  });

  it('negatives only where the minimum allows them', () => {
    expect(sanitizeDraft('-5', { min: 0 })).toBe('5');
    expect(sanitizeDraft('-5', { min: -10 })).toBe('-5');
  });

  it('arrow keys step from the draft or the value and clamp', () => {
    expect(stepDraft('', 2, 1, 0.5, { min: 0, max: 10 })).toBe(2.5);
    expect(stepDraft('9.8', 2, 1, 0.5, { min: 0, max: 10 })).toBe(10);
    expect(stepDraft('', 1.15, -1, 0.05, { min: 0.8, max: 3 })).toBe(1.1);
    expect(stepDraft('', 1, -1, 1, { min: 1, integer: true })).toBe(1);
  });
});
