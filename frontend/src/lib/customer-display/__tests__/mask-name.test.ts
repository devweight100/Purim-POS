import { describe, expect, it } from 'vitest';
import { maskMemberName } from '../mask-name';

describe('maskMemberName', () => {
  it('keeps first name and first letter of surname', () => {
    expect(maskMemberName('สมชาย ใจดี', false)).toBe('สมชาย ใ***');
    expect(maskMemberName('  สมชาย   ใจดี มาก ', false)).toBe('สมชาย ใ***');
  });
  it('keeps a single-word name', () => {
    expect(maskMemberName('สมชาย', false)).toBe('สมชาย');
  });
  it('masks companies to the first 6 characters', () => {
    expect(maskMemberName('บริษัท ปุริมการค้า จำกัด', true)).toBe('บริษัท***');
  });
  it('never shows a full phone number', () => {
    const m = maskMemberName('0812345678', false);
    expect(m).not.toContain('0812345678');
    expect(m).toBe('081***');
    expect(maskMemberName('081-234-5678', false)).toBe('081***');
  });
});
