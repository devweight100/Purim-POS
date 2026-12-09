import { describe, expect, it } from 'vitest';
import { isBackOfficeArea, uiAreaBootScript } from './ui-area';

describe('isBackOfficeArea', () => {
  it.each([
    ['/products', true], ['/', true], ['/m', true], ['/monitor', true], ['/reports/sales', true],
    ['/pos', false], ['/pos/anything', false], ['/shop', false], ['/shop/cart', false], ['/login', false],
    ['/start', false], ['/change-password', false], ['/possible', true],
  ] as const)('%s -> %s', (p, want) => {
    expect(isBackOfficeArea(p)).toBe(want);
  });
});

describe('uiAreaBootScript', () => {
  it('marks the root for a back-office path only', () => {
    for (const [p, want] of [['/products', 'backoffice'], ['/pos', undefined], ['/shop/x', undefined]] as const) {
      const doc = { documentElement: { dataset: {} as Record<string, string> } };
      new Function('document', 'location', uiAreaBootScript())(doc, { pathname: p });
      expect(doc.documentElement.dataset.area).toBe(want);
    }
  });
});
