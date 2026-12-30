import { MAX_PICTURES, renderStaffOrderImages, type StaffImageOrder } from './online-order-image';

const order = (n: number, note: string | null = 'ขอสีเข้ม'): StaffImageOrder => ({
  orderNo: 'WB2612-0001', createdAt: new Date('2026-12-30T03:00:00Z'), contactName: 'ลูกค้า', contactPhone: '0812345678',
  fulfillment: 'DELIVERY', address: '1 ถนนทดสอบ', note: null, subtotal: 100 * n, deliveryFee: null, totalAmount: 100 * n,
  items: Array.from({ length: n }, (_, i) => ({ productName: `สินค้า ${i + 1}`, unitName: 'ชิ้น', quantity: 1, unitPrice: 100, total: 100, variantPicks: null, note })),
});
const jpeg = (b: Buffer) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));

describe('renderStaffOrderImages (docs/online-order-staff-image.md)', () => {
  it('one picture for a short order: a JPEG and a small preview', () => {
    const [p, ...rest] = renderStaffOrderImages(order(3), 'ร้าน');
    expect(rest).toEqual([]);
    expect(jpeg(p.image) && jpeg(p.preview)).toBe(true);
    expect(p.preview.length).toBeLessThan(1024 * 1024);
    expect(p.preview.length).toBeLessThan(p.image.length);
  });

  it('15 lines a picture, never more than MAX_PICTURES pictures', () => {
    expect(renderStaffOrderImages(order(16, null), 'ร้าน')).toHaveLength(2);
    expect(renderStaffOrderImages(order(200, null), 'ร้าน')).toHaveLength(MAX_PICTURES);
  });

  it('a note makes the picture taller (it is drawn)', () => {
    const h = (b: Buffer) => {
      // JPEG SOF0 / SOF2 marker: height at offset +5
      for (let i = 2; i < b.length - 9; i++) if (b[i] === 0xff && (b[i + 1] === 0xc0 || b[i + 1] === 0xc2)) return b.readUInt16BE(i + 5);
      return 0;
    };
    expect(h(renderStaffOrderImages(order(2), 'ร้าน')[0].image)).toBeGreaterThan(h(renderStaffOrderImages(order(2, null), 'ร้าน')[0].image));
  });
});
