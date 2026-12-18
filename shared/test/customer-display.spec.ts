import {
  isDisplayImageUrl,
  isNewerSnapshot,
  maskMemberName,
  normalizePairingCode,
  parseDisplaySnapshot,
  DISPLAY_MAX_LINES,
} from '../src/customer-display';
import { buildPromptPayPayload } from '../src/promptpay';

const base = () => ({
  v: 1,
  session: 'abc123',
  seq: 4,
  mode: 'cart',
  storeName: 'ร้านภูริม',
  lines: [{ key: 'p1:u1:0', name: 'สว่าน', qty: 2, unitName: 'ชิ้น', unitPrice: 100, lineTotal: 190, discountNote: 'ลด ฿5.00/หน่วย', thumbUrl: '/api/product-images/x?size=thumb' }],
  lineCount: 1,
  itemCount: 2,
  discount: 10,
  total: 190,
  member: { maskedName: 'สมชาย ก***', points: 120 },
  payment: null,
});

describe('customer display snapshot validation', () => {
  it('accepts a valid snapshot unchanged', () => {
    const s = parseDisplaySnapshot(base());
    expect(s).toEqual(base());
  });

  it('rejects wrong version, unknown mode, missing session / seq', () => {
    expect(parseDisplaySnapshot({ ...base(), v: 2 })).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), mode: 'hack' })).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), session: '' })).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), seq: 1.5 })).toBeNull();
    expect(parseDisplaySnapshot(null)).toBeNull();
    expect(parseDisplaySnapshot([])).toBeNull();
  });

  it('rejects a bad total and too many lines', () => {
    expect(parseDisplaySnapshot({ ...base(), total: 'x' })).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), total: Infinity })).toBeNull();
    const many = Array.from({ length: DISPLAY_MAX_LINES + 1 }, (_, i) => ({ ...base().lines[0], key: `k${i}` }));
    expect(parseDisplaySnapshot({ ...base(), lines: many })).toBeNull();
  });

  it('drops malformed lines, outside pictures and control characters', () => {
    const s = parseDisplaySnapshot({
      ...base(),
      storeName: 'ร้าน\u0000ภูริม',
      lines: [
        { key: 'a', name: 'x', qty: 'no', unitPrice: 1, lineTotal: 1 },
        { key: 'b', name: 'ปูน', qty: 1, unitName: 'ถุง', unitPrice: 150, lineTotal: 150, thumbUrl: 'https://evil.example/x.png' },
        { key: 'c', name: 'ทราย', qty: 1, unitName: 'ถุง', unitPrice: 50, lineTotal: 50, thumbUrl: '/api/../secret' },
      ],
      lineCount: 3,
    });
    expect(s?.storeName).toBe('ร้าน ภูริม');
    expect(s?.lines.map((l) => l.key)).toEqual(['b', 'c']);
    expect(s?.lines.every((l) => l.thumbUrl === null)).toBe(true);
    expect(s?.lineCount).toBe(3);
  });

  it('accepts PromptPay QR payment with a real payload, rejects a bad payload or outside QR image', () => {
    const payload = buildPromptPayPayload('MOBILE', '0812345678', 190);
    const qr = { method: 'QR', amount: 190, qrPayload: payload, qrImageUrl: null, accountName: 'ร้านภูริม' };
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: qr })?.payment).toEqual(qr);
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: { ...qr, qrPayload: '<script>alert(1)</script>xxxxxxxx' } })).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: { ...qr, qrPayload: null, qrImageUrl: 'http://x/qr.png' } })).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: { ...qr, qrPayload: null, qrImageUrl: '/api/bank-accounts/1/qr' } })?.payment).toMatchObject({ qrImageUrl: '/api/bank-accounts/1/qr' });
  });

  it('accepts cash and split, rejects negative money', () => {
    const cash = { method: 'CASH', total: 190, received: 200, change: 10 };
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: cash })?.payment).toEqual(cash);
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: { ...cash, change: -1 } })).toBeNull();
    const split = { method: 'SPLIT', total: 190, cash: 90, qrAmount: 100, qrPayload: null, qrImageUrl: null, accountName: '' };
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: split })?.payment).toEqual(split);
    expect(parseDisplaySnapshot({ ...base(), payment: { method: 'CARD' } })).toBeNull();
  });

  it('member must have a name; points may be null', () => {
    expect(parseDisplaySnapshot({ ...base(), member: { maskedName: '', points: 1 } })).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), member: { maskedName: 'ก***' } })?.member).toEqual({ maskedName: 'ก***', points: null });
  });
});

describe('isDisplayImageUrl', () => {
  it('only same-origin /api/ paths', () => {
    expect(isDisplayImageUrl('/api/product-images/abc?size=thumb')).toBe(true);
    expect(isDisplayImageUrl('//evil.example/a.png')).toBe(false);
    expect(isDisplayImageUrl('/app-icon/192')).toBe(false);
    expect(isDisplayImageUrl('javascript:alert(1)')).toBe(false);
  });
});

describe('isNewerSnapshot', () => {
  it('orders by seq within a session; another session always wins', () => {
    expect(isNewerSnapshot(null, { session: 'a', seq: 1 })).toBe(true);
    expect(isNewerSnapshot({ session: 'a', seq: 5 }, { session: 'a', seq: 4 })).toBe(false);
    expect(isNewerSnapshot({ session: 'a', seq: 5 }, { session: 'a', seq: 5 })).toBe(false);
    expect(isNewerSnapshot({ session: 'a', seq: 5 }, { session: 'a', seq: 6 })).toBe(true);
    expect(isNewerSnapshot({ session: 'a', seq: 50 }, { session: 'b', seq: 1 })).toBe(true);
  });
});

describe('maskMemberName', () => {
  it('person, company, phone-only, empty', () => {
    expect(maskMemberName('สมชาย  กิตติ', false)).toBe('สมชาย ก***');
    expect(maskMemberName('สมชาย', false)).toBe('สมชาย');
    expect(maskMemberName('บริษัท ภูริม ซัพพลาย จำกัด', true)).toBe('บริษัท***');
    expect(maskMemberName('081-234-5678', false)).toBe('081***');
    expect(maskMemberName('  ', false)).toBe('***');
  });
});

describe('normalizePairingCode', () => {
  it('6 digits, spaces and dashes ignored', () => {
    expect(normalizePairingCode('123456')).toBe('123456');
    expect(normalizePairingCode(' 123-456 ')).toBe('123456');
    expect(normalizePairingCode('12345')).toBeNull();
    expect(normalizePairingCode('12345a')).toBeNull();
    expect(normalizePairingCode(123456)).toBeNull();
  });
});
