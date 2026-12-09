# Back-office Readability (larger text, duotone icons, blue brand, logo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every back-office screen easier to read (bigger type), give the sidebar meaningful duotone icons and the owner's logo, and turn the back office from purple to blue — without changing the POS by a pixel.

**Architecture:** A pure rule (`isBackOfficeArea(pathname)`) decides whether a route is back office; a client marker plus a pre-hydration inline script set `<html data-area="backoffice">`. All colour/type changes are CSS custom-property overrides under `html[data-area='backoffice']` (so portals/dialogs are covered and POS is untouched). Icons come from `@phosphor-icons/react` through one map module shared by sidebar, rail and page titles.

**Tech Stack:** Next.js 16.3 (App Router), React 19, Tailwind CSS v4, Base UI, `@phosphor-icons/react` (new), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-09-backoffice-readability-design.md` (read it first; this plan argues from it).

## Global Constraints

- POS route (`/pos*`), online shop (`/shop*`), receipts/printing, `desktop/`: **no visual or behavioural change**.
- Unmarked routes: `/pos*`, `/shop*`, `/login`, `/start`, `/change-password`. Everything else under `(backoffice)` (incl. `/m`, `/monitor`, `/`) is marked.
- Type tokens in the back office: title 25 px, section 18 px, body 16 px, th 14.5 px, sub 13.5 px; at viewport < 1280 px: body 15 px, th 14 px, sub 13 px (title/section unchanged). Nothing on a back-office screen below 12.5 px (counters/badges may be 12 px).
- Brand blue: primary / ring / sidebar-primary = `#2563eb`; sidebar-accent `#eff6ff`, sidebar-accent-foreground `#1e3a8a`.
- Meaning colours unchanged: red danger, amber warn, emerald ok, sky info.
- Sidebar: width 272 px (was 240), rail 72 px (was 64); item 15 px, group 15.5 px semibold, sub-item 14 px, captions 12.5 px, brand 17 px; selected item = solid `#2563eb`, white text + icon.
- Group colours (icon / tile bg): overview `#2563eb`/`#eff6ff`, inventory `#d97706`/`#fffbeb`, sales `#059669`/`#ecfdf5`, purchasing `#0891b2`/`#ecfeff`, finance `#e11d48`/`#fff1f2`, system `#475569`/`#f1f5f9`.
- Logo: `frontend/public/brand/purim-logo.png` (already committed), 40 px in sidebar header, 36 px in rail; favicon / PWA icons / login / POS unchanged.
- UI text Thai; code, comments, commits, docs English. No screenshots or build output committed.
- AGENTS.md verification: `npx tsc --noEmit`, `npm run lint` (0 errors), `npx vitest run`, `npx next build`, Playwright e2e on a fresh `*_test` DB. BEFORE screenshots are taken on the old code first (Task 0).
- Commit to the session branch `ccr-2678220f-ekmdij` (session rule overrides AGENTS.md "work on main"); push after each task.

## Review Focus

1. **POS dialogs opened while on `/pos` after visiting a back-office page** (client-side navigation): the marker must be removed on route change, otherwise POS turns blue/large. → e2e in Task 1/2: navigate `/products` → `/pos` via the sidebar POS button, assert POS primary button is still indigo `rgb(79, 70, 229)` and `<html>` has no `data-area`.
2. **First paint flash**: a hard reload of `/products` must render blue on first paint (no purple frame). → e2e Task 1: `page.goto('/products', { waitUntil: 'commit' })` then read `document.documentElement.dataset.area` from an init script/`DOMContentLoaded` handler = `'backoffice'`.
3. **Wide tables at 1093×614** scrolling sideways after the size bump. → Task 5 runs the existing `horizontalOverflow` helper (`e2e/layout.ts`) on `/products`, `/purchase-orders`, `/payables`, `/orders` at 1093×614; failures are reported to the owner, not hidden by shrinking below 15 px.
4. **Long Thai sidebar labels** ("การอนุมัติ (ส่วนลด / ต่ำกว่าทุน)") truncated at 1366×768. → e2e Task 3: every `nav a` label has `scrollWidth <= clientWidth`.
5. **Rail flyouts / badges** (online-order count on the sales group icon in the collapsed rail) still visible and positioned after the icon swap. → e2e Task 3: with the rail collapsed and an online order present, the badge is visible on the sales icon; existing flyout tests in spec 28 stay green.

---

### Task 0: BEFORE screenshots and test environment

**Files:** none committed (screenshots go to the scratchpad).

- [ ] **Step 1:** Start Postgres, create a fresh DB `pos_e2e_test`, build backend (`cd backend && npm ci && npm run build`) and frontend per `frontend/e2e/env.ts`.
- [ ] **Step 2:** With Playwright (deviceScaleFactor 2) capture BEFORE shots at 1366×768, 1920×1080, 1093×614 of: sidebar expanded + rail collapsed + mobile drawer (390×844), `/dashboard`, `/products`, `/inventory`, `/orders`, `/purchase-orders`, `/payables`, `/finance`, `/settings`, `/reports/sales`, `/m`, `/monitor`, and `/pos` (with the bill discount popup open). Save under `$SCRATCHPAD/shots/before/<size>/<route>.png`.
- [ ] **Step 3:** Run spec 28 once (`npx playwright test e2e/28-style-pass.spec.ts --trace off`) and note it passes on old code.

### Task 1: Back-office area marker

**Files:**
- Create: `frontend/src/lib/ui-area.ts`
- Create: `frontend/src/lib/ui-area.test.ts`
- Create: `frontend/src/components/layout/UiAreaMarker.tsx`
- Modify: `frontend/src/app/(backoffice)/layout.tsx` (render `<UiAreaMarker />` inside `Providers`)
- Modify: `frontend/src/app/layout.tsx` (inline `<script>` in `<head>`; `suppressHydrationWarning` on `<html>`)
- Test: `frontend/e2e/62-backoffice-theme.spec.ts` (new; use the next free spec number if 62 is taken)

**Interfaces:**
- Produces: `export const NON_BACKOFFICE_PREFIXES: readonly string[]` = `['/pos', '/shop', '/login', '/start', '/change-password']`; `export function isBackOfficeArea(pathname: string): boolean` (prefix match on whole segments: `/pos` and `/pos/x` false, `/possible` true); `export const UI_AREA_ATTR = 'area'`; `export function uiAreaBootScript(): string` (returns the self-contained JS used in the root layout, built from `NON_BACKOFFICE_PREFIXES` so the rule lives once).
- `UiAreaMarker`: `'use client'`, uses `usePathname()`; effect sets `document.documentElement.dataset.area = 'backoffice'` when `isBackOfficeArea`, otherwise `delete …dataset.area`; cleanup deletes it.

- [ ] **Step 1: Write failing vitest** `ui-area.test.ts`:
```ts
it.each([['/products', true], ['/', true], ['/m', true], ['/monitor', true], ['/reports/sales', true],
  ['/pos', false], ['/pos/anything', false], ['/shop', false], ['/shop/cart', false], ['/login', false],
  ['/start', false], ['/change-password', false], ['/possible', true]])('%s -> %s', (p, want) => {
  expect(isBackOfficeArea(p)).toBe(want);
});
it('boot script marks the root for a back-office path only', () => {
  for (const [p, want] of [['/products', 'backoffice'], ['/pos', undefined]] as const) {
    const doc = { documentElement: { dataset: {} as Record<string, string> } };
    new Function('document', 'location', uiAreaBootScript())(doc, { pathname: p });
    expect(doc.documentElement.dataset.area).toBe(want);
  }
});
```
- [ ] **Step 2:** `npx vitest run src/lib/ui-area.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement `ui-area.ts`, `UiAreaMarker.tsx`, wire both layouts (`<script dangerouslySetInnerHTML={{ __html: uiAreaBootScript() }} />` in a `<head>` in root layout).
- [ ] **Step 4:** vitest PASS; `npx tsc --noEmit` clean.
- [ ] **Step 5: e2e** in the new spec: (a) `/products` → `document.documentElement.dataset.area === 'backoffice'`, read inside a `DOMContentLoaded` listener added by `addInitScript` (proves first paint); (b) click sidebar POS button → on `/pos`, `dataset.area` is undefined. Run → PASS.
- [ ] **Step 6:** Commit `feat(ui): mark back-office routes on <html> for area-scoped theming`.

### Task 2: Blue brand + type scale tokens (CSS only)

**Files:**
- Modify: `frontend/src/app/globals.css`
- Modify: `frontend/src/components/ui/status-chip.tsx` (`primary` tone → `bg-teal-50 text-teal-700 ring-teal-600/20`)
- Modify: `frontend/e2e/28-style-pass.spec.ts` (expected sizes)
- Modify: `frontend/e2e/62-backoffice-theme.spec.ts`

**Interfaces:**
- Consumes: `data-area="backoffice"` on `<html>` (Task 1).
- Produces: selector `html[data-area='backoffice']` overriding `--color-indigo-50…950`, `--primary`, `--ring`, `--sidebar-primary`, `--sidebar-ring`, `--sidebar-accent`, `--sidebar-accent-foreground`, `--text-title|section|body|th|sub`. Later tasks style via these; they add no new tokens except `--bo-group-*` in Task 3.

- [ ] **Step 1: Write failing e2e** (spec 62), at 1366×768 on `/products`: `getComputedStyle(main table.tbl td).fontSize === '16px'`, `th === '14.5px'`, `main h1.page-title === '25px'`; a back-office primary button (`+ เพิ่มสินค้า`) `backgroundColor === 'rgb(37, 99, 235)'`; at 1093×614 td `=== '15px'`; then on `/pos` the primary pay button background `=== 'rgb(79, 70, 229)'` and a POS `.tbl td` (order history modal) `=== '14px'`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** In `globals.css`: move the five `--text-*` tokens (and their `--line-height`s) from `@theme inline` to a plain `@theme` block so `text-body` etc. compile to `var(--text-body)`; add the override block. Indigo remap uses these hex values (Tailwind blue, with 500 darkened for white-text contrast ≥ 4.5:1):
  `50 #eff6ff, 100 #dbeafe, 200 #bfdbfe, 300 #93c5fd, 400 #60a5fa, 500 #2f6fe4, 600 #2563eb, 700 #1d4ed8, 800 #1e40af, 900 #1e3a8a, 950 #172554`.
  Add `@media (max-width: 1279.98px) { html[data-area='backoffice'] { --text-body: 0.9375rem; --text-th: 0.875rem; --text-sub: 0.8125rem; } }` and re-base the existing `< 640px` block so phones get ≥ desktop sizes (body 1rem). Update the comment block to say "in the back office, `indigo-*` renders blue (see docs/ui-style.md)".
- [ ] **Step 4:** Update spec 28 expectations: th `14.5px` (fontWeight 500, colour unchanged), title `25px`, td `16px`. The `.tbl th .text-sub` 11 px rule → 12.5 px.
- [ ] **Step 5:** Run spec 28 + 62 → PASS. `npx vitest run`, `npx tsc --noEmit` clean.
- [ ] **Step 6:** Commit `feat(ui): blue brand and larger type scale for the back office only`.

### Task 3: Sidebar, rail and logo with Phosphor duotone icons

**Files:**
- Modify: `frontend/package.json` (add `@phosphor-icons/react`, latest 2.x)
- Create: `frontend/src/components/layout/nav-icons.ts`
- Create: `frontend/src/components/layout/nav-icons.test.ts`
- Create: `frontend/src/components/layout/NavIcon.tsx`
- Modify: `frontend/src/components/layout/Sidebar.tsx` (navGroups icons, sizes, width, brand header, mobile bar)
- Modify: `frontend/src/components/layout/SidebarRail.tsx` (icons, 72 px, logo)
- Modify: `frontend/src/app/(backoffice)/(main)/layout.tsx` comment (272 / 72 px)
- Test: `frontend/e2e/62-backoffice-theme.spec.ts`

**Interfaces:**
- Produces in `nav-icons.ts`:
  - `export type NavGroupId = 'overview' | 'inventory' | 'sales' | 'purchasing' | 'finance' | 'system'`
  - `export const GROUP_STYLE: Record<NavGroupId, { color: string; tint: string; icon: PhosphorIcon }>` (values from Global Constraints; icons ChartPieSlice, Package, ShoppingCart, Truck, Wallet, GearSix)
  - `export const ROUTE_ICON: Record<string, PhosphorIcon>` keyed by href — the spec §4 map, plus reports: `/reports/sales` TrendUp, `/reports/bestsellers` Sparkle, `/reports/inventory` Stack, `/reports/payments` Coins, `/reports/customers` Users, `/reports/purchases` Truck; `/pos` CashRegister.
  - `export function routeGroup(href: string): NavGroupId | null` (which group a route belongs to; Sidebar's `navGroups` must import it, not duplicate it — move `navGroups` data into `nav-icons.ts` as `NAV_GROUPS` with `{ id, title, items: { href, label, children? }[] , separatorBefore? }` and icons resolved from `ROUTE_ICON`).
- `NavIcon({ href, size, active, className })`: renders `ROUTE_ICON[href]` with `weight="duotone"`, colour = active ? `#fff` : group colour.
- `GroupTile({ id, size = 30 })`: tinted tile with the group icon (duotone, 20 px).
- `BrandLogo({ size })`: `<img src="/brand/purim-logo.png" alt="ร้านปุริม" width height>` (plain `img`, no `next/image` optimisation needed; eslint rule allowed with a disable comment if the project forbids `<img>`).

- [ ] **Step 1: Failing vitest** `nav-icons.test.ts`: every `href` in `NAV_GROUPS` (incl. children) has a `ROUTE_ICON` entry; `routeGroup('/payables') === 'purchasing'`; `routeGroup('/reports/sales') === 'overview'`; `GROUP_STYLE.purchasing.color === '#0891b2'`.
- [ ] **Step 2:** Run → FAIL. `npm i @phosphor-icons/react` (in `frontend/`).
- [ ] **Step 3:** Implement module + components; rewrite Sidebar/Rail rendering to use them with the Global Constraints sizes; replace the purple "P" tile (`Sidebar.tsx:256-258`, rail logo, mobile top bar `:563`) with `BrandLogo`. Keep every existing `data-testid`, `aria-*`, keyboard handler, and Ctrl+B behaviour unchanged; lucide stays for Menu/X/LogOut/PanelLeftClose controls.
- [ ] **Step 4:** vitest PASS; tsc + lint clean.
- [ ] **Step 5: e2e** (spec 62) at 1366×768: active item background `rgb(37, 99, 235)`; every `aside nav a` has `scrollWidth <= clientWidth` (no truncation); sidebar box width 272; collapsed rail width 72 and the online-orders badge visible on the sales icon (create one online order via API as spec 31 does, or skip that assertion with a `test.skip` reason if no API helper exists — say so in the report); header `img[alt="ร้านปุริม"]` visible. Existing spec 28 flyout tests PASS.
- [ ] **Step 6:** Commit `feat(ui): duotone sidebar icons, group colours and shop logo`.

### Task 4: Page-title icons

**Files:**
- Create: `frontend/src/components/layout/PageTitleIcon.tsx`
- Modify: the 24 files containing `className="page-title"` (list: `grep -rl 'page-title' src --include=*.tsx`)
- Modify: `frontend/src/app/globals.css` (`.page-title > svg` rule → `.page-title > .title-tile`)

**Interfaces:**
- Consumes: `ROUTE_ICON`, `routeGroup`, `GROUP_STYLE` (Task 3).
- Produces: `PageTitleIcon({ href }: { href: string })` → 42 px tile (radius 12 px, group tint) with a 24 px duotone icon in the group colour; class `title-tile`.

- [ ] **Step 1:** Add to spec 62: on `/products`, `/orders`, `/payables`, `main h1.page-title .title-tile svg` exists and its computed `color` equals the group colour (`rgb(217, 119, 6)`, `rgb(5, 150, 105)`, `rgb(8, 145, 178)`). Run → FAIL.
- [ ] **Step 2:** Implement; in each of the 24 files replace the lucide child of `<h1 className="page-title">` with `<PageTitleIcon href="<that page's route>" />` (sub-pages like PO supplier step use the parent route). Remove now-unused lucide imports.
- [ ] **Step 3:** spec 62 + 28 PASS; tsc + lint clean.
- [ ] **Step 4:** Commit `feat(ui): duotone page-title icons in group colours`.

### Task 5: Raise small text and remove purple accents in back-office files

**Files:** back-office components/pages only — everything under `src/app/(backoffice)/(main)`, `src/app/(backoffice)/m`, `src/app/(backoffice)/monitor`, `src/components/**` **except** `src/components/pos/**` and `src/components/shop/**` (shared `src/components/ui/**`: do not change sizes there; they follow tokens).

- [ ] **Step 1:** List candidates: `grep -rnE "text-\[(9|10|11|12)(\.5)?px\]|text-xs\b" <scope>` and `grep -rnE "(violet|purple)-[0-9]" <scope>`. Save the lists in the commit message body summary (counts per file).
- [ ] **Step 2:** Content text: `text-[10px]`/`text-[11px]`/`text-xs` → `text-sub` (13.5 px); `text-sm` used for content → `text-body`. Counters/badges/kbd hints may use `text-xs` (12 px). Brand-accent `violet-*`/`purple-*` → the same step of `indigo-*` (which renders blue in the area); anything that encodes meaning is left and listed in the report.
- [ ] **Step 3: e2e overflow check** (spec 62): at 1093×614 and 1366×768 run `horizontalOverflow(page)` (existing helper in `e2e/layout.ts`) on `/products`, `/purchase-orders`, `/payables`, `/orders`, `/inventory`; expect no page-level horizontal overflow. If a table itself scrolls, record the route in the report for the owner (do not reduce below the token sizes).
- [ ] **Step 4:** Add a check: computed font size of every visible text node's parent in `main` and `aside` on `/products`, `/dashboard`, `/settings` is ≥ 12 px (sample via `TreeWalker`). PASS.
- [ ] **Step 5:** Commit `style(ui): no back-office text below 12.5 px; purple accents to brand blue`.

### Task 6: Docs, full verification, AFTER screenshots

**Files:**
- Modify: `docs/ui-style.md` (type table new values + < 1280 px row; colour: "brand blue `#2563eb`; in the back office `indigo-*` renders blue via `html[data-area='backoffice']`"; icons: Phosphor duotone for navigation/page titles, lucide for in-page controls; logo path)
- Modify: `docs/architecture-map.md` (recent round entry; `ui-area.ts`, `nav-icons.ts`)
- Modify: `PROJECT_STATUS.md` (dated 2026-12-09 entry above "## Production Readiness Work In Progress")

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2:** Full verification in `frontend/`: `npx tsc --noEmit`, `npm run lint` (0 errors), `npx vitest run`, `npx next build`, `npm run test:e2e` on a fresh `pos_e2e_test` DB. All must pass; record counts.
- [ ] **Step 3:** AFTER screenshots, same list and sizes as Task 0, into `$SCRATCHPAD/shots/after/...`; build a side-by-side before/after HTML for the owner; confirm `/pos` shots are pixel-identical (`pixelmatch` or Playwright `toHaveScreenshot` diff = 0) except dynamic clock text.
- [ ] **Step 4:** Commit `docs: back-office readability round (ui-style, architecture map, status)`; push. Drop test DBs, stop servers.
- [ ] **Step 5:** Report in Thai: what changed, screenshots, any table that still scrolls at 1093 px, the purple-with-meaning list, and that this needs a **server update only** (no desktop client reinstall).
