import { describe, expect, it } from 'vitest';
import { posCategoryFit, posCategoryMatches } from './category-bar';

describe('touch POS category row', () => {
  it('all chips fit: no picker button, every chip shown', () => {
    expect(posCategoryFit({ available: 500, gap: 8, fixed: [80, 150], items: [100, 100, 100] })).toBe(3); // 80+3*100+3*8 = 404
  });
  it('not all fit: room is kept for the picker button', () => {
    // 80 + 8 + 150 = 238 used; +8+100 = 346; +8+100 = 454; next would be 562 > 500
    expect(posCategoryFit({ available: 500, gap: 8, fixed: [80, 150], items: [100, 100, 100, 100] })).toBe(2);
  });
  it('a long first name that does not fit stops the row (order kept)', () => {
    expect(posCategoryFit({ available: 400, gap: 8, fixed: [80, 150], items: [300, 50] })).toBe(0);
  });
  it('a narrow row', () => {
    expect(posCategoryFit({ available: 200, gap: 8, fixed: [80, 150], items: [60] })).toBe(1); // 80+8+60 fits without the button
    expect(posCategoryFit({ available: 200, gap: 8, fixed: [80, 150], items: [60, 60] })).toBe(0);
  });
  it('picker search: words, any case, Thai part of a name', () => {
    expect(posCategoryMatches('หลอดไฟ LED', 'led')).toBe(true);
    expect(posCategoryMatches('หลอดไฟ LED', 'ไฟ led')).toBe(true);
    expect(posCategoryMatches('ของเล่นเด็ก', 'เล่น')).toBe(true);
    expect(posCategoryMatches('ของเล่นเด็ก', 'ปูน')).toBe(false);
    expect(posCategoryMatches('ปูน', '')).toBe(true);
  });
});
