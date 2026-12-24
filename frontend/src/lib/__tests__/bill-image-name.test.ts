import { describe, expect, it } from 'vitest';
import { billImageFileName } from '../pos/bill-image-name';

describe('billImageFileName (POS รูปบิล saved as a file)', () => {
  it('uses Bangkok time and ASCII only', () => {
    // 2026-12-10 17:05 UTC = 2026-12-11 00:05 in Bangkok
    expect(billImageFileName(1, new Date('2026-12-10T17:05:00Z'))).toBe('bill-20261211-0005-1.png');
    expect(billImageFileName(3, new Date('2026-01-02T03:04:00Z'))).toBe('bill-20260102-1004-3.png');
  });
});
