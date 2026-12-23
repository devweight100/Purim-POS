import {
  isDisplayImageUrl,
  isNewerSnapshot,
  maskMemberName,
  normalizePairingCode,
  parseDisplaySnapshot,
  isLineFriendUrl,
  normalizeLineFriendUrl,
  isLineLinkUrl,
  isLineSignupUrl,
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
  pointsEarned: null as number | null,
  lineFriendUrl: null as string | null,
  featured: null as { name: string; imageUrl: string | null } | null,
  lineQr: null as unknown,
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
    const qr = { method: 'QR', amount: 190, qrPayload: payload, qrImageUrl: null, accountName: 'ร้านภูริม', bankName: null, accountNumber: null };
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: qr })?.payment).toEqual(qr);
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: { ...qr, qrPayload: '<script>alert(1)</script>xxxxxxxx' } })).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: { ...qr, qrPayload: null, qrImageUrl: 'http://x/qr.png' } })).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: { ...qr, qrPayload: null, qrImageUrl: '/api/bank-accounts/1/qr' } })?.payment).toMatchObject({ qrImageUrl: '/api/bank-accounts/1/qr' });
  });

  it('accepts cash and split, rejects negative money', () => {
    const cash = { method: 'CASH', total: 190, received: 200, change: 10 };
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: cash })?.payment).toEqual(cash);
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: { ...cash, change: -1 } })).toBeNull();
    const split = { method: 'SPLIT', total: 190, cash: 90, qrAmount: 100, qrPayload: null, qrImageUrl: null, accountName: '', bankName: null, accountNumber: null };
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: split })?.payment).toEqual(split);
    expect(parseDisplaySnapshot({ ...base(), payment: { method: 'CARD' } })).toBeNull();
  });

  it('account without any QR: bank name and account number as text; dropped when a QR exists or the number is junk', () => {
    const plain = { method: 'QR', amount: 190, qrPayload: null, qrImageUrl: null, accountName: 'บจก. ปุริม', bankName: 'ธนาคารไทยพาณิชย์', accountNumber: '555-2-22222-2' };
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: plain })?.payment).toEqual(plain);
    const split = { method: 'SPLIT', total: 190, cash: 90, qrAmount: 100, qrPayload: null, qrImageUrl: null, accountName: '', bankName: 'กสิกรไทย', accountNumber: '123 4 56789 0' };
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: split })?.payment).toEqual(split);
    // older POS without the fields still parses
    const { bankName: _b, accountNumber: _n, ...old } = plain;
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: old })?.payment).toMatchObject({ bankName: null, accountNumber: null });
    // a QR wins: the text fields are not passed on
    expect(parseDisplaySnapshot({ ...base(), mode: 'payment', payment: { ...plain, qrImageUrl: '/api/bank-accounts/1/qr' } })?.payment).toMatchObject({ bankName: null, accountNumber: null });
    // not a number: dropped (and the bank name with it), the payment still parses
    for (const junk of ['<b>1234</b>', 'abc', '12', 42]) {
      expect([junk, parseDisplaySnapshot({ ...base(), mode: 'payment', payment: { ...plain, accountNumber: junk } })?.payment]).toEqual([junk, expect.objectContaining({ bankName: null, accountNumber: null })]);
    }
  });

  it('LINE QR on the screen: add-friend and "ผูก LINE" links only, junk is just none', () => {
    const tok = 'eyJrIjoibGluayIsImMiOiJjMSJ9.AbCdEfGhIjKlMnOpQrStUv_-12';
    expect(parseDisplaySnapshot(base())?.lineQr).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), lineQr: { kind: 'friend', url: 'https://lin.ee/AbCd123' } })?.lineQr).toEqual({ kind: 'friend', url: 'https://lin.ee/AbCd123' });
    expect(parseDisplaySnapshot({ ...base(), lineQr: { kind: 'friend', url: 'https://evil.example/x' } })?.lineQr).toBeNull();
    const link = { kind: 'link', url: `https://liff.line.me/1234567890-AbCdEf/join?t=${tok}`, maskedName: 'สมชาย ก***', state: 'waiting' };
    expect(parseDisplaySnapshot({ ...base(), lineQr: link })?.lineQr).toEqual(link);
    expect(parseDisplaySnapshot({ ...base(), lineQr: { ...link, state: 'linked' } })?.lineQr).toEqual({ ...link, state: 'linked' });
    expect(parseDisplaySnapshot({ ...base(), lineQr: { ...link, state: 'odd', maskedName: '' } })?.lineQr).toEqual({ ...link, state: 'waiting', maskedName: 'สมาชิก' });
    expect(parseDisplaySnapshot({ ...base(), lineQr: { ...link, url: 'https://evil.example/join?t=' + tok } })?.lineQr).toBeNull();
    for (const junk of [1, 'x', [], { kind: 'other', url: link.url }]) expect(parseDisplaySnapshot({ ...base(), lineQr: junk })?.lineQr).toBeNull();
  });

  it('isLineLinkUrl: LIFF, the public shop link or this server\'s /shop/join path, with a token', () => {
    const tok = 'eyJrIjoibGluayIsImMiOiJjMSJ9.AbCdEfGhIjKlMnOpQrStUv_-12';
    expect(isLineLinkUrl(`https://liff.line.me/1234567890-AbCdEf/join?t=${tok}`)).toBe(true);
    expect(isLineLinkUrl(`https://shop.example.com/shop/join?t=${tok}`)).toBe(true);
    expect(isLineLinkUrl(`/shop/join?t=${tok}`)).toBe(true);
    for (const bad of [
      `http://liff.line.me/1234567890-AbCdEf/join?t=${tok}`,
      `https://liff.line.me/1234567890-AbCdEf/orders?t=${tok}`,
      'https://liff.line.me/1234567890-AbCdEf/join?t=short',
      `https://liff.line.me/1234567890-AbCdEf/join?t=${tok}&x=<script>`,
      `javascript:alert(1)//shop/join?t=${tok}`,
      `//evil.example/shop/join?t=${tok}`,
      `https://a@evil.example/shop/join?t=${tok}`,
      null,
      42,
    ]) expect([bad, isLineLinkUrl(bad)]).toEqual([bad, false]);
  });

  it('"สมัครสมาชิก" QR: /signup links only, states waiting / done / pending', () => {
    const tok = 'eyJrIjoic2lnbnVwIiwibiI6ImFiYyJ9.AbCdEfGhIjKlMnOpQrStUv_-12';
    expect(isLineSignupUrl(`https://liff.line.me/1234567890-AbCdEf/signup?t=${tok}`)).toBe(true);
    expect(isLineSignupUrl(`https://shop.example.com/shop/signup?t=${tok}`)).toBe(true);
    expect(isLineSignupUrl(`/shop/signup?t=${tok}`)).toBe(true);
    for (const bad of [`/shop/join?t=${tok}`, `//evil.example/shop/signup?t=${tok}`, `https://liff.line.me/1234567890-AbCdEf/signup?t=short`, null]) expect([bad, isLineSignupUrl(bad)]).toEqual([bad, false]);
    const q = { kind: 'signup', url: `/shop/signup?t=${tok}`, state: 'waiting' };
    expect(parseDisplaySnapshot({ ...base(), lineQr: q })?.lineQr).toEqual(q);
    for (const st of ['done', 'pending']) expect(parseDisplaySnapshot({ ...base(), lineQr: { ...q, state: st } })?.lineQr).toEqual({ ...q, state: st });
    expect(parseDisplaySnapshot({ ...base(), lineQr: { ...q, state: 'odd' } })?.lineQr).toEqual(q);
    expect(parseDisplaySnapshot({ ...base(), lineQr: { ...q, url: `/shop/join?t=${tok}` } })?.lineQr).toBeNull();
  });

  it('featured product: optional, same-origin photo only, junk is just none', () => {
    expect(parseDisplaySnapshot(base())?.featured).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), featured: { name: 'สว่าน', imageUrl: '/api/product-images/abc' } })?.featured).toEqual({ name: 'สว่าน', imageUrl: '/api/product-images/abc' });
    expect(parseDisplaySnapshot({ ...base(), featured: { name: 'สว่าน', imageUrl: 'https://evil.example/a.png' } })?.featured).toEqual({ name: 'สว่าน', imageUrl: null });
    for (const junk of [{ name: '' }, { imageUrl: '/api/product-images/abc' }, 'x', 5]) {
      expect([junk, parseDisplaySnapshot({ ...base(), featured: junk })?.featured]).toEqual([junk, null]);
    }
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

describe('points earned and LINE link on the snapshot', () => {
  it('a snapshot from a POS page without the new fields still parses (both null)', () => {
    const { pointsEarned: _p, lineFriendUrl: _l, ...old } = base();
    expect(parseDisplaySnapshot(old)).toEqual(base());
  });

  it('keeps positive points of a member; drops them without a member, at 0 or when malformed', () => {
    expect(parseDisplaySnapshot({ ...base(), mode: 'thanks', pointsEarned: 32 })?.pointsEarned).toBe(32);
    expect(parseDisplaySnapshot({ ...base(), mode: 'thanks', pointsEarned: 32, member: null })?.pointsEarned).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), pointsEarned: 0 })?.pointsEarned).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), pointsEarned: -5 })?.pointsEarned).toBeNull();
    expect(parseDisplaySnapshot({ ...base(), pointsEarned: '9' })?.pointsEarned).toBeNull();
  });

  it('keeps only a LINE add-friend link', () => {
    expect(parseDisplaySnapshot({ ...base(), mode: 'idle', lineFriendUrl: 'https://lin.ee/AbCd123' })?.lineFriendUrl).toBe('https://lin.ee/AbCd123');
    expect(parseDisplaySnapshot({ ...base(), lineFriendUrl: 'https://evil.example/lin.ee' })?.lineFriendUrl).toBeNull();
  });
});

describe('isLineFriendUrl / normalizeLineFriendUrl', () => {
  it('accepts LINE OA add-friend links on LINE hosts over https', () => {
    for (const ok of [
      'https://lin.ee/AbCd123',
      'https://line.me/R/ti/p/@purimshop',
      'https://line.me/R/ti/p/%40purimshop',
      'https://line.me/ti/p/~purim',
      'https://page.line.me/purimshop',
      'https://line.me/R/ti/p/@purimshop?from=page',
    ]) expect([ok, isLineFriendUrl(ok)]).toEqual([ok, true]);
  });

  it('refuses other hosts, http, credentials, ports, spaces and look-alikes', () => {
    for (const bad of [
      'http://lin.ee/AbCd123',
      'https://lin.ee.evil.com/AbCd123',
      'https://evil.com/https://lin.ee/AbCd',
      'https://user@lin.ee/AbCd123',
      'https://lin.ee:8443/AbCd123',
      'https://lin.ee/ab',
      'https://line.me/en/',
      'https://line.me/R/ti/p/@a b',
      'javascript:alert(1)',
      '@purimshop',
      'https://lin.ee/' + 'a'.repeat(200),
      42,
      null,
    ]) expect([bad, isLineFriendUrl(bad)]).toEqual([bad, false]);
  });

  it('settings input: empty clears, a valid link is trimmed, anything else is an error', () => {
    expect(normalizeLineFriendUrl('')).toEqual({ ok: true, value: null });
    expect(normalizeLineFriendUrl(null)).toEqual({ ok: true, value: null });
    expect(normalizeLineFriendUrl('  https://lin.ee/AbCd123 ')).toEqual({ ok: true, value: 'https://lin.ee/AbCd123' });
    expect(normalizeLineFriendUrl('https://facebook.com/x')).toEqual({ ok: false });
    expect(normalizeLineFriendUrl(5)).toEqual({ ok: false });
  });
});
