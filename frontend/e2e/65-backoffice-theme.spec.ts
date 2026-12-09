import { expect, test, type Page } from '@playwright/test';
import { ADMIN } from './env';
import { uiLogin } from './helpers';
import { horizontalOverflow } from './layout';

/**
 * Back-office readability round (owner 2026-12-09, docs/ui-style.md):
 * - back-office routes mark <html data-area="backoffice"> from the first paint; POS / shop / login are not marked;
 * - in the back office: blue brand (#2563eb) and the larger type scale; POS keeps indigo and its sizes.
 */
test.describe.configure({ mode: 'serial' });

async function login(page: Page) {
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await expect(page).toHaveURL(/\/pos/);
}

test('area marker: set before the first paint on a back-office page, removed on the way to POS', async ({ page }) => {
  await login(page);
  // record the marker as soon as the DOM is parsed (before hydration)
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      (window as unknown as { __areaAtDcl?: string }).__areaAtDcl = document.documentElement.dataset.area || 'none';
    });
  });
  await page.goto('/products');
  expect(await page.evaluate(() => (window as unknown as { __areaAtDcl?: string }).__areaAtDcl)).toBe('backoffice');
  await expect(page.locator('main h1').first()).toBeVisible();
  // client-side navigation to POS through the sidebar POS button
  await page.getByRole('link', { name: /หน้าขายหน้าร้าน \(POS\)/ }).first().click();
  await expect(page).toHaveURL(/\/pos/);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.area ?? null)).toBeNull();
});

async function tableStyle(page: Page) {
  await page.locator('main table.tbl > tbody > tr > td:nth-child(3)').first().waitFor();
  return page.evaluate(() => {
    const fs = (sel: string) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).fontSize : null;
    };
    return { td: fs('main table.tbl > tbody > tr > td:nth-child(3)'), th: fs('main table.tbl > thead > tr > th:nth-child(3)'), title: fs('main h1.page-title') };
  });
}

test('back office: larger type scale and blue brand; smaller step below 1280 px', async ({ page }) => {
  await login(page);
  await page.goto('/products');
  expect(await tableStyle(page)).toEqual({ td: '16px', th: '14.5px', title: '25px' });
  const add = page.getByRole('button', { name: /เพิ่มสินค้าใหม่/ }).first();
  await expect(add).toHaveCSS('background-color', 'rgb(37, 99, 235)');
  await page.setViewportSize({ width: 1093, height: 614 });
  await page.waitForTimeout(200);
  expect(await tableStyle(page)).toEqual({ td: '15px', th: '14px', title: '25px' });
});

test('POS keeps indigo and its type scale', async ({ page }) => {
  await login(page);
  await page.goto('/pos');
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.area ?? null)).toBeNull();
  const tokens = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const probe = document.createElement('div');
    probe.className = 'bg-indigo-600 text-body';
    document.body.appendChild(probe);
    const p = getComputedStyle(probe);
    const out = { primary: cs.getPropertyValue('--primary').trim(), indigo: p.backgroundColor, body: p.fontSize };
    probe.remove();
    return out;
  });
  expect(tokens).toEqual({ primary: '#4f46e5', indigo: tokens.indigo, body: '14px' });
  expect(tokens.indigo).not.toBe('rgb(37, 99, 235)');
});

test('sidebar: logo, 256 px wide, blue selected item, no cut-off labels; rail 72 px with the logo', async ({ page }) => {
  await login(page);
  await page.goto('/products');
  const side = page.locator('aside#backoffice-sidebar');
  await expect(side.locator('img[alt="ร้านปุริม"]').first()).toBeVisible();
  expect(Math.round((await side.boundingBox())!.width)).toBe(256);
  const current = side.locator('a[aria-current="page"]').first();
  await expect(current).toHaveCSS('background-color', 'rgb(37, 99, 235)');
  await expect(current).toHaveCSS('font-size', '15px');
  // open every group, then no label may be cut off ("…")
  const closed = side.locator('[data-testid^="sidebar-group-"] > button[aria-expanded="false"]');
  while (await closed.count()) await closed.first().click();
  const cut = await side.evaluate((el) => Array.from(el.querySelectorAll<HTMLElement>('a span.truncate, a [data-nav-label]'))
    .filter((s) => s.offsetParent !== null && s.scrollWidth > s.clientWidth + 1).map((s) => s.textContent));
  expect(cut).toEqual([]);
  // duotone group tiles in the group colour
  await expect(side.locator('[data-group-tile="inventory"]').first()).toHaveCSS('color', 'rgb(217, 119, 6)');
  await side.locator('[data-testid="sidebar-toggle"]:visible').click();
  await expect(side).toHaveAttribute('data-collapsed', 'true');
  expect(Math.round((await side.boundingBox())!.width)).toBe(72);
  await expect(side.locator('img[alt="ร้านปุริม"]').first()).toBeVisible();
  await side.locator('[data-testid="sidebar-toggle"]:visible').click();
});

test('page titles: duotone icon in the menu group colour inside a tinted tile', async ({ page }) => {
  await login(page);
  for (const [path, color] of [['/products', 'rgb(217, 119, 6)'], ['/orders', 'rgb(5, 150, 105)'], ['/payables', 'rgb(8, 145, 178)'], ['/settings', 'rgb(71, 85, 105)']] as const) {
    await page.goto(path);
    const svg = page.locator('main h1.page-title .title-tile svg').first();
    await expect(svg, path).toBeVisible();
    await expect(svg, path).toHaveCSS('color', color);
  }
});

test('back office: no text below 12 px, and wide tables still fit at 1093 and 1366', async ({ page }) => {
  await login(page);
  for (const size of [{ width: 1366, height: 768 }, { width: 1093, height: 614 }]) {
    await page.setViewportSize(size);
    for (const path of ['/products', '/dashboard', '/settings', '/orders', '/inventory', '/purchase-orders', '/payables']) {
      await page.goto(path);
      await page.locator('main h1').first().waitFor();
      await page.waitForTimeout(400);
      const small = await page.evaluate(() => {
        const out: string[] = [];
        const walk = document.createTreeWalker(document.querySelector('#backoffice-sidebar')?.parentElement ?? document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const el = n.parentElement;
          if (!el || !n.textContent?.trim() || el.offsetParent === null) continue;
          const px = parseFloat(getComputedStyle(el).fontSize);
          if (px < 12) out.push(`${px}px "${n.textContent.trim().slice(0, 24)}"`);
        }
        return out.slice(0, 10);
      });
      expect({ path, size: size.width, small }).toEqual({ path, size: size.width, small: [] });
      expect({ path, size: size.width, overflow: await horizontalOverflow(page) }).toEqual({ path, size: size.width, overflow: [] });
    }
  }
});

// Final review fixes (2026-12-09)
test('A4 documents keep the print sizes and colours inside the back office (preview = paper = PDF)', async ({ page }) => {
  await login(page);
  await page.goto('/products');
  await page.locator('main h1').first().waitFor();
  const got = await page.evaluate(() => {
    const host = document.createElement('div');
    host.innerHTML = '<div class="a4-page"><span class="text-xs">a</span><span class="text-[10px]">b</span><span class="text-body">c</span><span class="bg-indigo-600">d</span></div>';
    document.body.appendChild(host);
    const [a, b, c, d] = Array.from(host.querySelectorAll('span')).map((e) => getComputedStyle(e));
    const out = { xs: a.fontSize, px10: b.fontSize, body: c.fontSize, indigo: d.backgroundColor };
    host.remove();
    return out;
  });
  expect(got).toEqual({ xs: '12px', px10: '10px', body: '14px', indigo: got.indigo });
  expect(got.indigo).not.toBe('rgb(37, 99, 235)');
});

test('no lavender / indigo left in the back office: accent, selected row, dashboard chart', async ({ page }) => {
  await login(page);
  await page.goto('/dashboard');
  await page.locator('main h1').first().waitFor();
  await page.waitForTimeout(800);
  const got = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const probe = document.createElement('div');
    probe.className = 'bg-accent';
    document.body.appendChild(probe);
    const accent = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      accent,
      rowSelected: cs.getPropertyValue('--tbl-row-selected').trim(),
      indigoInCharts: document.querySelectorAll('main [fill="#4f46e5"], main [stroke="#4f46e5"], main [fill="#6366f1"], main [stroke="#6366f1"]').length,
    };
  });
  expect(got).toEqual({ accent: 'rgb(239, 246, 255)', rowSelected: '#eff6ff', indigoInCharts: 0 });
});

test('/reports/inventory keeps the unit-cost column at 1366x768 without sideways scroll', async ({ page }) => {
  await login(page);
  await page.goto('/reports/inventory');
  await expect(page.locator('main th', { hasText: /^ราคาทุน$/ }).first()).toBeVisible();
  expect(await horizontalOverflow(page)).toEqual([]);
});

test('client navigation to POS: no frame painted with the back-office look', async ({ page }) => {
  await login(page);
  await page.goto('/products');
  await page.locator('main h1').first().waitFor();
  await page.evaluate(() => {
    const w = window as unknown as { __bad?: string[] };
    w.__bad = [];
    const tick = () => {
      if (location.pathname.startsWith('/pos') && document.documentElement.dataset.area) w.__bad!.push(location.pathname);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.getByRole('link', { name: /หน้าขายหน้าร้าน \(POS\)/ }).first().click();
  await expect(page).toHaveURL(/\/pos/);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { __bad?: string[] }).__bad)).toEqual([]);
});
