/** Member map link rule. Runs under backend jest and frontend vitest (globals, no vitest import). */
import { cleanMapUrl, MAP_URL_MAX } from '../src/map-url';

describe('member map link (docs/member-address-map-link.md)', () => {
  it('keeps a Google Maps share link as it is', () => {
    expect(cleanMapUrl('https://maps.app.goo.gl/AbC123xyz')).toEqual({ ok: true, value: 'https://maps.app.goo.gl/AbC123xyz' });
    expect(cleanMapUrl(' https://www.google.com/maps/place/13.75,100.5 ')).toEqual({ ok: true, value: 'https://www.google.com/maps/place/13.75,100.5' });
    expect(cleanMapUrl('https://www.google.com:443/maps?q=13.75,100.5#x')).toEqual({ ok: true, value: 'https://www.google.com:443/maps?q=13.75,100.5#x' });
    expect(cleanMapUrl('http://goo.gl/maps/abc')).toEqual({ ok: true, value: 'http://goo.gl/maps/abc' });
  });
  it('takes the link out of pasted text', () => {
    expect(cleanMapUrl('บ้านลูกค้า (ดูแผนที่ https://maps.app.goo.gl/Q1w2e3).')).toEqual({ ok: true, value: 'https://maps.app.goo.gl/Q1w2e3' });
  });
  it('empty = no link', () => {
    for (const v of ['', '   ', null, undefined]) expect(cleanMapUrl(v)).toEqual({ ok: true, value: null });
  });
  it('refuses text without a web link, other schemes and overlong links', () => {
    expect(cleanMapUrl('ซอย 5 ข้างวัด').ok).toBe(false);
    expect(cleanMapUrl('javascript:alert(1)').ok).toBe(false);
    expect(cleanMapUrl('https://localhost').ok).toBe(false);
    expect(cleanMapUrl('https://.example.com/x').ok).toBe(false);
    expect(cleanMapUrl('https://maps..google.com').ok).toBe(false);
    expect(cleanMapUrl('ftp://maps.google.com').ok).toBe(false);
    expect(cleanMapUrl(123).ok).toBe(false);
    expect(cleanMapUrl(`https://maps.app.goo.gl/${'a'.repeat(MAP_URL_MAX)}`).ok).toBe(false);
  });
});
