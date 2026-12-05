/** Picker order (docs/searchable-pickers.md). Runs under backend jest and frontend vitest. */
import { compareOptionText, sortByName, sortOptions } from '../src/option-sort';

const labels = (xs: { label: string }[]) => xs.map((x) => x.label);

describe('picker order: small to large, ก-ฮ, A-Z; dates and document numbers first', () => {
  it('names: numbers, then Thai ก-ฮ (dictionary order), then English A-Z any case', () => {
    const got = sortOptions(['Tools ช่าง', 'ไม้', 'ท่อ 10 นิ้ว', 'advance', 'กาว', 'เหล็ก', 'ท่อ 2 นิ้ว', '3M', 'Bosch', 'ขวาน', '10 บาท'].map((label) => ({ label })));
    expect(labels(got)).toEqual(['3M', '10 บาท', 'กาว', 'ขวาน', 'ท่อ 2 นิ้ว', 'ท่อ 10 นิ้ว', 'ไม้', 'เหล็ก', 'advance', 'Bosch', 'Tools ช่าง']);
  });

  it('leading vowels sort by their consonant (เ-, แ-, โ-, ใ-, ไ-)', () => {
    expect(compareOptionText('ไก่', 'ขา')).toBeLessThan(0);
    expect(compareOptionText('เสือ', 'สม')).toBeGreaterThan(0);
  });

  it('a date decides first (oldest first), then the document number (number order), then the name', () => {
    const got = sortOptions([
      { label: 'ค', date: '2026-12-02T08:00:00Z', docNo: 'SH2612-0003' },
      { label: 'ก', date: '2026-12-01T08:00:00Z', docNo: 'SH2612-0010' },
      { label: 'ข', date: '2026-12-01T08:00:00Z', docNo: 'SH2612-0002' },
      { label: 'ง' },
    ]);
    expect(labels(got)).toEqual(['ข', 'ก', 'ค', 'ง']);
    const docs = sortOptions([{ label: 'b', docNo: 'PO-10' }, { label: 'a', docNo: 'PO-9' }, { label: 'c' }]);
    expect(labels(docs)).toEqual(['a', 'b', 'c']);
  });

  it('sortByName keeps the records and is stable for equal names', () => {
    const rows = [{ id: 2, name: 'ข' }, { id: 1, name: 'ก' }, { id: 3, name: 'ข' }];
    expect(sortByName(rows, (r) => ({ label: r.name })).map((r) => r.id)).toEqual([1, 2, 3]);
  });
});
