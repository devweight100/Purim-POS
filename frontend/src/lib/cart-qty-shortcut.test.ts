import { describe, expect, it } from 'vitest';
import { cartQtyShortcutDelta } from './use-scanner';
import { convertThaiToEnBarcode } from './thai-barcode-converter';

describe('cartQtyShortcutDelta (POS + / - keys)', () => {
  it('numpad + / - change the selected row', () => {
    expect(cartQtyShortcutDelta({ key: '+', code: 'NumpadAdd' })).toBe(1);
    expect(cartQtyShortcutDelta({ key: '-', code: 'NumpadSubtract' })).toBe(-1);
  });

  it('the main-row - key and Shift+= (+) change the selected row', () => {
    expect(cartQtyShortcutDelta({ key: '-', code: 'Minus' })).toBe(-1);
    expect(cartQtyShortcutDelta({ key: '+', code: 'Equal' })).toBe(1);
  });

  it('the digit 3 key on the Thai layout types "-" but is a barcode digit, not a shortcut', () => {
    // a scanner on the Thai layout types "3" as "-": a code starting with 3 used to lose its first digit
    // (the scan was "not found") and every scan took one off the selected cart row
    expect(convertThaiToEnBarcode('-คถจ')).toBe('3850');
    expect(cartQtyShortcutDelta({ key: '-', code: 'Digit3' })).toBe(0);
    // Thai layout Shift+1 types "+"
    expect(cartQtyShortcutDelta({ key: '+', code: 'Digit1' })).toBe(0);
  });

  it('other keys are not shortcuts', () => {
    expect(cartQtyShortcutDelta({ key: 'ข', code: 'Minus' })).toBe(0);
    expect(cartQtyShortcutDelta({ key: '8', code: 'Digit8' })).toBe(0);
  });

  it('an event without a physical key code falls back to the character', () => {
    expect(cartQtyShortcutDelta({ key: '-', code: '' })).toBe(-1);
    expect(cartQtyShortcutDelta({ key: '+', code: '' })).toBe(1);
  });
});
