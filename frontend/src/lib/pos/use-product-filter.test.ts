import { describe, expect, it } from 'vitest';
import type { Product } from '@/lib/types';
import { filterPosProducts, posProductMatches } from './use-product-filter';

const names = (list: Product[]) => list.map((p) => p.name);

/** POS product search (owner 2026-12-05: "ค้นหาสินค้าในช่องค้นหาในหน้าขายแล้ว สินค้าแสดงขึ้นมาไม่หมด"). */
const mk = (id: string, name: string, sku: string, extra: Partial<Product> = {}): Product =>
  ({ id, name, sku, categoryId: 'c1', stock: 5, hasVat: false, image: null, units: [{ id: null, unitName: 'ถุง', factor: 1, price: 10, barcode: `885${id}` }], ...extra }) as unknown as Product;

const P = [
  mk('1', 'ปูนซีเมนต์ ตราช้าง 50 กก.', 'CEM-50'),
  mk('2', 'ปูนกาว จระเข้ 20 กก.', 'GLUE-20', { categoryId: 'c2' }),
  mk('3', 'ท่อ PVC 1/2 นิ้ว', 'PVC-12', { manufacturerName: 'SCG Pipe' }),
  ...Array.from({ length: 40 }, (_, i) => mk(`x${i}`, `ปูนทดสอบ ${i}`, `T-${i}`)),
];

describe('POS product search', () => {
  it('every word must match, in any order and any field (name / SKU / barcode / unit / other names)', () => {
    expect(filterPosProducts(P, 'ปูน 50', null).map((p) => p.id)).toEqual(['1']);
    expect(filterPosProducts(P, '50 ช้าง', null).map((p) => p.id)).toEqual(['1']);
    expect(filterPosProducts(P, 'ปูน glue', null).map((p) => p.id)).toEqual(['2']);
    expect(filterPosProducts(P, 'scg 1/2', null).map((p) => p.id)).toEqual(['3']);
    expect(filterPosProducts(P, '8853', null).map((p) => p.id)).toEqual(['3']);
    // the old whole-text match still works (a phrase with its space)
    expect(posProductMatches(P[0], 'ตราช้าง 50')).toBe(true);
    // surrounding spaces do not hide results
    expect(filterPosProducts(P, '  ท่อ  ', null).map((p) => p.id)).toEqual(['3']);
    expect(filterPosProducts(P, 'ปูน ไม่มีคำนี้', null)).toEqual([]);
  });

  it('a part of ANY barcode of the product finds it, not only the first one (owner 2026-12-07)', () => {
    // the units carry only the first barcode; the others are in `barcodes` (product_barcodes rows), and the
    // offline cache keeps them as plain strings. Scanning / typing the whole code always found them.
    const multi = mk('m', 'สีน้ำ ทาภายนอก', 'PAINT-1', {
      barcodes: [{ barcode: '8850000000011' }, { barcode: '8851234567890' }, { barcode: 'PK-77421' }],
    });
    const cached = mk('c', 'แปรงทาสี 2 นิ้ว', 'BR-2', { barcodes: ['8850000000028', '8859999012345'] as unknown as Product['barcodes'] });
    const list = [...P, multi, cached];
    expect(filterPosProducts(list, '1234567', null).map((p) => p.id)).toEqual(['m']);
    expect(filterPosProducts(list, 'pk-774', null).map((p) => p.id)).toEqual(['m']);
    expect(filterPosProducts(list, '99901', null).map((p) => p.id)).toEqual(['c']);
    expect(filterPosProducts(list, 'สี 885123', null).map((p) => p.id)).toEqual(['m']);
  });

  it('returns EVERY match (no cap) and keeps the category filter', () => {
    expect(filterPosProducts(P, 'ปูน', null)).toHaveLength(42);
    expect(filterPosProducts(P, 'ปูน', 'c2').map((p) => p.id)).toEqual(['2']);
    expect(filterPosProducts(P, '', null)).toHaveLength(P.length);
  });

  describe('order: the name closest to the typed text first (owner 2026-12-08)', () => {
    // "ว่าวนก 35 ซม." first for " 35 ": the typed spaces before and after 35 count; the name comes first, then
    // left to right (an earlier match first)
    const list = [
      mk('a', 'ท่อ PVC 350 มม.', 'PVC-350'),
      mk('b', 'สายยาง 1235 เมตร', 'HOSE-1'),
      mk('c', 'ว่าวนก 35 ซม.', 'KITE-35'),
      mk('d', 'ตะปู 2 นิ้ว', 'NAIL-35'),
      mk('e', '35 ซม. ไม้บรรทัด', 'RULER'),
      mk('f', 'ว่าวจุฬา 135 ซม.', 'KITE-135'),
    ];

    it('" 35 " (spaces typed): names with 35 as a word first, left to right; other fields last', () => {
      expect(names(filterPosProducts(list, ' 35 ', null))).toEqual([
        '35 ซม. ไม้บรรทัด',
        'ว่าวนก 35 ซม.',
        // 35 inside a longer number: by where it is in the name (left first)
        'ท่อ PVC 350 มม.',
        'สายยาง 1235 เมตร',
        'ว่าวจุฬา 135 ซม.',
        // only the SKU has 35
        'ตะปู 2 นิ้ว',
      ]);
    });

    it('"35" without spaces: left to right in the name, then other fields', () => {
      expect(names(filterPosProducts(list, '35', null))).toEqual([
        '35 ซม. ไม้บรรทัด',
        'ว่าวนก 35 ซม.',
        'ท่อ PVC 350 มม.',
        'สายยาง 1235 เมตร',
        'ว่าวจุฬา 135 ซม.',
        'ตะปู 2 นิ้ว',
      ]);
    });

    it('the whole text in the name; every word in the name next (earliest word, then shorter name); other fields last', () => {
      const l = [mk('1', 'นก ว่าว 35', 'X1'), mk('2', 'ว่าวนก 35 ซม.', 'X2'), mk('3', 'ว่าว ใหญ่', 'X3', { units: [{ id: 'u3', unitName: 'นก', factor: 1, price: 1, barcode: '1' }] })];
      expect(names(filterPosProducts(l, 'ว่าวนก', null))).toEqual(['ว่าวนก 35 ซม.']);
      expect(names(filterPosProducts(l, 'ว่าว นก', null))).toEqual(['นก ว่าว 35', 'ว่าวนก 35 ซม.', 'ว่าว ใหญ่']);
    });

    it('same place in the name: the shorter name first; empty text keeps the catalogue order', () => {
      const l = [mk('1', 'ว่าว 35 ซม. ลายมังกร', 'X1'), mk('2', 'ว่าว 35 ซม.', 'X2')];
      expect(names(filterPosProducts(l, ' 35 ', null))).toEqual(['ว่าว 35 ซม.', 'ว่าว 35 ซม. ลายมังกร']);
      expect(names(filterPosProducts(l, '', null))).toEqual(['ว่าว 35 ซม. ลายมังกร', 'ว่าว 35 ซม.']);
    });
  });
});
