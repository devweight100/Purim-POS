import { describe, expect, it } from 'vitest';
import { GROUP_STYLE, NAV_GROUPS, ROUTE_ICON, routeGroup } from './nav-icons';

describe('back-office navigation icons', () => {
  it('every menu route (and report page) has an icon', () => {
    const hrefs = NAV_GROUPS.flatMap((g) => g.items.flatMap((i) => [i.href, ...(i.children ?? []).map((c) => c.href)]));
    expect(hrefs.length).toBeGreaterThan(25);
    for (const h of hrefs) expect({ h, has: Boolean(ROUTE_ICON[h]) }).toEqual({ h, has: true });
    expect(ROUTE_ICON['/pos']).toBeTruthy();
  });

  it('routeGroup finds the group of a page, a report and a sub page', () => {
    expect(routeGroup('/payables')).toBe('purchasing');
    expect(routeGroup('/reports/sales')).toBe('overview');
    expect(routeGroup('/products/123')).toBe('inventory');
    expect(routeGroup('/pos')).toBeNull();
  });

  it('group colours follow the owner-approved palette', () => {
    expect(GROUP_STYLE.overview.color).toBe('#2563eb');
    expect(GROUP_STYLE.purchasing).toMatchObject({ color: '#0891b2', tint: '#ecfeff' });
    expect(GROUP_STYLE.inventory.color).toBe('#d97706');
  });
});
