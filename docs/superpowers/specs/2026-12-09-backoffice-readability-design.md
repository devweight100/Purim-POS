# Back-office readability: larger text, duotone icons, blue brand colour

Date: 2026-12-09 · Status: draft for owner approval (small-screen choice ก + logo added)

## Intent

The owner finds the back office hard to read: text in the sidebar and in the main pages is too small, and the
thin grey line icons look plain ("like Windows icons") and do not say what each menu is. The POS screen is fine
and must not change. The owner reviewed a mockup (sidebar current vs ก / ข / ค, product table at 14 px vs 16 px) and
chose:

- **Icons: option ข** — Phosphor **duotone** SVG icons, coloured per menu group, inside a soft tinted tile for the
  group headings.
- **Text: the larger sizes shown in the mockup** (table 16 px, sidebar item 15 px).
- **Colour: replace purple (indigo) with blue across the whole back office** — the selected-menu bar first of all,
  but also primary buttons, page-title icons, focus rings, chips — so the back office has one tone.

## Goals

1. Every back-office text is readable at a glance on the shop PCs (1366×768, 1920×1080, 1093×614).
2. Sidebar icons are duotone, meaningful, and coloured by group; the selected item is a solid **blue** bar.
3. No purple left on back-office screens (except where purple is a data meaning — none known today).
4. One place controls each of these (tokens / one icon map), as `docs/ui-style.md` already requires.

## Non-goals

- POS (`/pos` and its modals), the online shop (`/shop`), receipts / printouts, the Electron shell (`desktop/`).
- Layout redesigns, new pages, new features, behaviour or keyboard changes.
- Replacing every lucide icon inside pages (row actions, search, edit, delete…): they stay lucide, only their colour
  follows the new blue.

## Anti-goals (failure even if it "works")

- POS looks or measures any different.
- Tables at 1366×768 or 1093×614 start to scroll sideways or cut off columns that fit today.
- Sidebar labels get cut off ("…") at 1366×768.
- Meaning colours change: red = out of stock / negative / overdue, amber = low stock, emerald = paid stay as they are.
- Purple and blue mixed on one screen.

## Constraints

- AGENTS.md rules: before/after screenshots of every changed screen at the 3 sizes (deviceScaleFactor 2), Thai UI
  text, English code/docs, no screenshots committed, keyboard flows unchanged.
- `docs/ui-style.md` + `e2e/28-style-pass.spec.ts` define and test the type scale (title 22 px, th 13 px, td 14 px…);
  they must be updated to the new values, not bypassed.
- Next.js 16, React 19, Tailwind v4, Base UI. Dialogs/popovers render in portals under `<body>`, outside any page
  wrapper.
- POS shares components and tokens with the back office (`--primary`, `Table`, `Button`; POS uses `indigo-*` in ~190
  places and `bg-primary` / `text-primary`). Global token changes leak into POS unless scoped.
- About 850 hard-coded `indigo-*` classes in ~80 files.

## Approaches considered (for the colour + size change)

| | How | Trade-off |
|---|---|---|
| **A. Area-scoped tokens (chosen)** | Mark the document root while a back-office route is shown (`<html data-area="backoffice">`, set by the back-office layouts). Under that selector, redefine Tailwind's `--color-indigo-50…950` to the blue scale, plus `--primary`, `--ring`, `--sidebar-*`, and the `--text-*` type tokens. | Tiny diff, covers portals (selector is on `<html>`), POS untouched because it is not marked. Cost: the code still says `indigo-600` while showing blue — must be documented in `ui-style.md` and the CSS. |
| B. Rewrite call-sites | Replace `indigo-*` with `blue-*` / semantic `brand-*` in back-office files only. | Honest class names, but ~650 edits across shared components that POS also uses → high risk of leaking into POS or missing spots. |
| C. Global change + POS override | Change tokens globally, re-scope POS back to purple. | Same as A inverted; riskier because POS is the screen that must not move. |

Owner handed the "how" to Claude; A was chosen for least risk to POS and smallest diff.

## Design

### 1. Area marker
- `(backoffice)/(main)/layout.tsx`, `(backoffice)/m/layout.tsx` and `/monitor` set `document.documentElement.dataset.area =
  'backoffice'` on mount and remove it on unmount (so navigating to `/pos` clears it). Pages outside these layouts
  (login, start, change-password, pos, shop) are unmarked — they keep today's look. *(Claude's call:
  login/start stay as they are because cashiers pass through them on the way to POS.)*
- First paint: set the attribute before hydration to avoid a purple flash — e.g. a tiny inline script in the root
  layout that marks the root when the path is not `/pos*`, `/shop*`, `/login`, `/start`, `/change-password`.
  *(Claude's call: `/monitor` and `/m` are sidebar items, so they follow the back office.)*
- POS components that also open on back-office pages (e.g. `ProductClaimModal` from `/claims`) take the back-office
  look there. "POS unchanged" means the `/pos` route. *(Claude's call.)* Builder may choose the mechanism; requirement is no visible purple→blue flash on load.

### 2. Colour
- Under `html[data-area='backoffice']`: `--color-indigo-{50…950}` := a blue scale matched step by step for
  lightness/contrast to the indigo it replaces (start from Tailwind `blue-*`, adjust by hand where white-on-colour
  or coloured text drops below WCAG AA 4.5:1); *(Claude's call)* `--primary`,
  `--ring`, `--sidebar-primary`, `--sidebar-ring` := blue-600 `#2563eb`; `--sidebar-accent` := blue-50,
  `--sidebar-accent-foreground` := blue-900.
- `StatusChip` tone `primary` (indigo) marks stock movement types (return, void-return, claim-reversal) next to
  `info` (sky). Blue would be indistinguishable from sky, so `primary` chips move to **teal**. *(Claude's call.)*
- Violet/purple classes other than indigo (`violet-*`, `purple-*`) used as brand accents in back-office files are
  switched to blue by hand; ones that carry a meaning are listed in the PR and left.
- Comment in `globals.css` + a line in `docs/ui-style.md`: "in the back office, `indigo-*` renders blue".

### 3. Type scale (back office only, under the same selector)

| Token | Now | New |
|---|---|---|
| `--text-title` (page h1) | 22 px | 25 px |
| `--text-section` | 16 px | 18 px |
| `--text-body` (table cells, body) | 14 px | 16 px |
| `--text-th` (table header) | 13 px | 14.5 px |
| `--text-sub` (secondary lines) | 12.5 px | 13.5 px |

- The type tokens are declared in `@theme inline`, so `text-title` / `text-body` utilities bake fixed values;
  move them to non-inline `@theme` (or `var()`-based utilities) so the area override reaches them.
- **Small screens (owner's choice ก):** at viewport widths below 1280 px (the 1093×614 shop PCs) the table body
  token is 15 px instead of 16 px (th 14 px, sub 13 px); the sidebar stays open as usual. If a wide table still
  scrolls sideways at 1093 px after that, report it rather than shrinking further.
- Hard-coded tiny sizes in back-office chrome (`text-[10px]`, `text-[11px]`, `text-xs` = 12 px) are raised so
  nothing on a back-office screen is below **12.5 px** (badges/counters may stay 12 px). Inside pages, `text-xs` /
  `text-sm` used for content (not chips) move up one step. Builder decides per spot; rule is "min 12.5 px, body 16".
- The phone (< 640 px) media override is re-based so phones are at least as large as desktop.
- Base UI dialogs opened from back-office pages get the same scale automatically (selector on `<html>`).

### 4. Sidebar (`components/layout/Sidebar.tsx`, `SidebarRail.tsx`)
- Sizes as in the mockup: brand 17 px, group title 15.5 px semibold, item 15 px, sub-item 14 px, captions 12.5 px.
- Width 240 px → about **272 px** so labels fit without "…" at 1366×768; collapsed rail 64 px → 72 px if the
  22 px icons need it. Builder confirms by screenshot; the mobile drawer (w-72) stays.
- Icons: `@phosphor-icons/react`, `weight="duotone"`. Group heading icon 20 px in a 30 px tile, tile background =
  group tint, icon = group colour. Item icon 21 px in the group colour; selected item = solid blue-600 bar, white
  text and icon. Group colours: overview blue (#2563eb / #eff6ff), inventory amber (#d97706 / #fffbeb), sales
  emerald (#059669 / #ecfdf5), purchasing **cyan** (#0891b2 / #ecfeff) so it is not confused with
  blue *(Claude's call)*, finance rose (#e11d48 / #fff1f2), system slate
  (#475569 / #f1f5f9). *(Overview was indigo in the mockup; now blue.)* POS button keeps its sky style with a
  duotone cash-register icon.
- Icon map (lucide → Phosphor), from the approved mockup: dashboard `SquaresFour`, reports `ChartBar`, mobile
  `DeviceMobile`, products `Tag`, barcode `Barcode`, inventory `Warehouse`, categories `TreeStructure`, claim stock
  `SealWarning`, online orders `ShoppingBag`, shop cards `Storefront`, sales history `Receipt`, members
  `UsersThree`, debts `Money`, customer claims `ShieldWarning`, shifts `ClockCounterClockwise`, PO
  `ClipboardText`, payables `HandCoins`, supplier returns `ArrowsLeftRight`, suppliers `Buildings`, finance
  `Wallet`, bank accounts `Bank`, approvals `SealCheck`, settings `GearSix`, users `UserGear`, monitor `Monitor`;
  group icons: overview `ChartPieSlice`, inventory `Package`, sales `ShoppingCart`, purchasing `Truck`, finance
  `Wallet`, system `GearSix`. Report sub-items: builder picks matching Phosphor icons (TrendUp, Sparkle, Stack,
  Coins, Users, Truck).
- The map lives in one module (e.g. `components/layout/nav-icons.ts`) so the sidebar, rail, page titles and the POS
  "เมนูหลัก" list (`BACK_OFFICE_HOMES`) can share it. *(POS "เมนูหลัก" icons are left as they are — POS unchanged.)*

### 4b. Shop logo (owner, 2026-12-09)
- The owner supplied a logo: a glossy rainbow "P" (yellow / blue / red / green) with sparkles. Claude removed its
  grey background and saved a transparent 256×256 PNG at `frontend/public/brand/purim-logo.png` (original 2000×2000
  is in the owner's hands; re-export from it if a sharper size is needed).
- It replaces the purple "P" tile in the sidebar brand header (expanded sidebar, collapsed rail, mobile top bar),
  shown at about 40 px (rail 36 px), no tile or background behind it. *(Claude's call: favicon / PWA icons /
  login / POS are not changed in this round unless the owner asks.)*

### 5. Page titles
- The 24 `h1.page-title` icons switch to the same duotone icon as their menu item, in the group colour, inside the
  42 px tinted tile from the mockup. Other in-page icons stay lucide.

### 6. Tests & docs
- Update `e2e/28-style-pass.spec.ts` expectations to the new sizes; add an assertion that a POS table/modal keeps
  14 px and indigo (guards the "POS unchanged" anti-goal), and that a back-office primary button computes blue.
- Update `docs/ui-style.md` (type + colour tables, the indigo→blue note), `docs/architecture-map.md` recent round,
  `PROJECT_STATUS.md` dated entry.
- Before/after screenshots of every back-office route + sidebar (open, collapsed, mobile drawer) + POS (to prove
  no change) at the 3 sizes.

## Left to the builder
- Exact mechanism for the pre-hydration marker.
- Per-spot choices when raising hard-coded small sizes, within the rules above.
- Final sidebar width / rail width, confirmed by screenshots.
- Phosphor picks for report sub-items.
