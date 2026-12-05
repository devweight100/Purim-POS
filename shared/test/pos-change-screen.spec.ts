import { changeScreenLabel, normalizeChangeScreenSeconds, POS_CHANGE_SCREEN_CHOICES } from '../src/pos-change-screen';

describe('POS change screen time (shop setting)', () => {
  it('keeps whole seconds 0..120, anything else is the old 5 s', () => {
    expect(normalizeChangeScreenSeconds(30)).toBe(30);
    expect(normalizeChangeScreenSeconds('15')).toBe(15);
    expect(normalizeChangeScreenSeconds(0)).toBe(0);
    for (const bad of [undefined, null, -1, 121, 2.5, 'x', '']) expect(normalizeChangeScreenSeconds(bad)).toBe(5);
  });
  it('offers "never closes by itself" last, every other choice in seconds', () => {
    expect(POS_CHANGE_SCREEN_CHOICES[POS_CHANGE_SCREEN_CHOICES.length - 1]).toBe(0);
    expect(changeScreenLabel(0)).toContain('ไม่ปิดเอง');
    expect(changeScreenLabel(10)).toBe('10 วินาที');
  });
});
