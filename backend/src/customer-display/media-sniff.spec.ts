import { sniffMedia } from './media-sniff';

const pad = (b: number[], n = 32) => Buffer.concat([Buffer.from(b), Buffer.alloc(Math.max(0, n - b.length))]);

describe('sniffMedia', () => {
  it('JPEG by FF D8 FF', () => {
    expect(sniffMedia(pad([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ kind: 'IMAGE', mime: 'image/jpeg', ext: 'jpg' });
  });
  it('PNG by 89 50 4E 47 0D 0A 1A 0A', () => {
    expect(sniffMedia(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toEqual({ kind: 'IMAGE', mime: 'image/png', ext: 'png' });
  });
  it('WebP by RIFF....WEBP', () => {
    const b = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 '), Buffer.alloc(16)]);
    expect(sniffMedia(b)).toEqual({ kind: 'IMAGE', mime: 'image/webp', ext: 'webp' });
  });
  it('RIFF that is not WebP (e.g. WAV/AVI) is rejected', () => {
    const b = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WAVEfmt '), Buffer.alloc(16)]);
    expect(sniffMedia(b)).toBeNull();
  });
  it('MP4 by ....ftyp', () => {
    const b = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(16)]);
    expect(sniffMedia(b)).toEqual({ kind: 'VIDEO', mime: 'video/mp4', ext: 'mp4' });
  });
  it('content decides, not the file name: PNG bytes are PNG whatever the caller calls them', () => {
    expect(sniffMedia(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.ext).toBe('png');
  });
  it('MP4 brands: isom / mp42 are video; HEIC, AVIF and QuickTime headers are rejected', () => {
    const ftyp = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp' + brand), Buffer.alloc(16)]);
    for (const b of ['isom', 'mp42', 'mp41', 'M4V ', 'dash']) expect(sniffMedia(ftyp(b))?.kind).toBe('VIDEO');
    for (const b of ['heic', 'mif1', 'avif', 'qt  ', '3gp5']) expect(sniffMedia(ftyp(b))).toBeNull();
  });
  it('random / text / short bytes are null', () => {
    expect(sniffMedia(Buffer.from('hello world, this is not media at all'))).toBeNull();
    expect(sniffMedia(Buffer.from([1, 2, 3]))).toBeNull();
    expect(sniffMedia(Buffer.alloc(0))).toBeNull();
  });
});
