import { describe, expect, it } from 'vitest';
import { cleanLabel, isIndexLabel, headerSlots, rowLabels, shouldUseCards, titleIndex, type BodyCell } from './phone-table-cards';

const cell = (over: Partial<BodyCell> = {}): BodyCell => ({ colSpan: 1, tight: false, hidden: false, ...over });

describe('phone table cards', () => {
  it('joins a split header into one line', () => {
    expect(cleanLabel('  ราคา 1 \n ปลีก ')).toBe('ราคา 1 ปลีก');
  });

  it('expands spanning headers to every column slot', () => {
    expect(headerSlots([{ text: '', colSpan: 1 }, { text: 'ชื่อสินค้า', colSpan: 1 }, { text: 'ยอด', colSpan: 2 }]))
      .toEqual(['', 'ชื่อสินค้า', 'ยอด', 'ยอด']);
  });

  it('uses cards from 4 columns unless the table chooses', () => {
    expect(shouldUseCards(3, undefined)).toBe(false);
    expect(shouldUseCards(4, undefined)).toBe(true);
    expect(shouldUseCards(9, 'table')).toBe(false);
    expect(shouldUseCards(2, 'card')).toBe(true);
    // a 3-column table wider than the phone becomes cards too
    expect(shouldUseCards(3, undefined, true)).toBe(true);
    expect(shouldUseCards(3, 'table', true)).toBe(false);
  });

  it('labels body cells by column and leaves spanning cells unlabelled', () => {
    const slots = ['', 'ชื่อ', 'จำนวน', 'ราคา', ''];
    expect(rowLabels(slots, [cell(), cell(), cell(), cell(), cell()])).toEqual([null, 'ชื่อ', 'จำนวน', 'ราคา', null]);
    // "รวม" spanning the first three columns, then the total under ราคา
    expect(rowLabels(slots, [cell({ colSpan: 3 }), cell(), cell()])).toEqual([null, 'ราคา', null]);
    // empty-state row
    expect(rowLabels(slots, [cell({ colSpan: 5 })])).toEqual([null]);
  });

  it('takes the first labelled, visible, non-tight cell as the title', () => {
    const cells = [cell({ tight: true }), cell({ tight: true }), cell(), cell()];
    const labels = rowLabels(['', '', 'ชื่อสินค้า', 'จำนวน'], cells);
    expect(titleIndex(labels, cells)).toBe(2);
    const hiddenFirst = [cell({ hidden: true }), cell(), cell()];
    expect(titleIndex(rowLabels(['#', 'ลูกค้า', 'ยอด'], hiddenFirst), hiddenFirst)).toBe(1);
    expect(titleIndex([null], [cell({ colSpan: 4 })])).toBe(-1);
  });

  it('never takes a running-number column as the title', () => {
    expect(isIndexLabel('#')).toBe(true);
    expect(isIndexLabel('ลำดับ')).toBe(true);
    expect(isIndexLabel('ชื่อสินค้า')).toBe(false);
    const cells = [cell(), cell(), cell()];
    expect(titleIndex(rowLabels(['ลำดับ', 'ชื่อสินค้า', 'คงคลัง'], cells), cells)).toBe(1);
  });
});
