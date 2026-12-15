# Mobile View Layout & Readability Overhaul (`/m`, `/login`, and Mobile Back-Office)

Date: 2026-12-01

## Owner Request

> "ช่วยแก้ไขมุมมองบนหน้าจอมือถือให้หน่อย ตอนนี้มันไม่พอดีกับจอ ที่ตั้งเยอะแต่เนื้อหาตัวหนังสือเล็กนิดเดียว ปรับให้เหมาะสมกว่านี้"

Scope confirmed with owner:
- **`/m` (`มุมมองมือถือ`)** — owner's phone/tablet summary view (`ยอดขาย`, `สต็อก/ราคา`, `บิล`, `เพิ่มเติม`).
- **`/login` & back-office pages opened on a mobile browser** (e.g. tapping `"เปิดหน้าจัดการเต็ม"` from `/m`).
- Online customer shop (`/shop`) intentionally left untouched.

## Root Causes

1. **`/m` constrained to `max-w-xl` (`576px`) single-column everywhere (`frontend/src/app/(backoffice)/m/page.tsx`)**:
   - On tablets, foldables, landscape phones, and desktop browsers, 55–70% of the screen sat completely blank while cards stacked in a narrow single column.
   - Inside cards, Thai Sarabun text at `12px–14px` had a noticeably small x-height on high-DPI mobile screens relative to card padding and whitespace.
2. **Root viewport & `/login` input sizing (`frontend/src/app/layout.tsx`, `frontend/src/app/(backoffice)/login/page.tsx`)**:
   - Root `app/layout.tsx` lacked an explicit `export const viewport: Viewport` (`width=device-width, initialScale=1, viewportFit='cover'`), relying on sub-layouts.
   - `/login` inputs used `text-sm` (`14px`), triggering iOS Safari auto-zoom on focus and distorting page framing.
3. **Back-office mobile navigation (`frontend/src/components/layout/Sidebar.tsx`, `frontend/src/app/globals.css`)**:
   - On `< 1024px`, `MainLayout` reserved `pt-14` (`56px`) at the top with only a lone floating hamburger button (`top-3 left-3`), giving no store bar and no quick way back to `/m` after tapping `"เปิดหน้าจัดการเต็ม"`.
   - Mobile drawer items shared the dense desktop `12px–13px` spacing, and phone `< 640px` back-office tables/subtitles used desktop `12.5px–14px` sizes.

## Changes Made

1. **Root Viewport & Login (`layout.tsx`, `login/page.tsx`)**:
   - Exported explicit `viewport: Viewport` (`width: "device-width"`, `initialScale: 1`, `viewportFit: "cover"`, `themeColor: "#4f46e5"`) from `app/layout.tsx`.
   - Upgraded `/login` inputs to `h-12 text-base` (`16px`, preventing mobile browser focus zoom), labels to `text-sm`, and submit button to `h-13`.
2. **Owner Mobile View (`/m` — `m/page.tsx`, `ui.tsx`, `SalesTab.tsx`, `StockTab.tsx`, `BillsTab.tsx`, `MoreTab.tsx`)**:
   - Expanded `<header>` and `<main>` container from `max-w-xl` (`576px`) to `max-w-6xl` (`1152px`) and responsive grids:
     - `SalesTab`: `lg:grid-cols-12` hero + stat tiles (`sm:grid-cols-4 lg:grid-cols-2`), `lg:grid-cols-2` payment breakdown + sales chart, `lg:grid-cols-2` top-10 products.
     - `StockTab`: sticky search + filter row (`md:flex-row`) and `grid-cols-1 md:grid-cols-2 xl:grid-cols-3` product cards.
     - `BillsTab`: sticky search + date row (`md:flex-row`, `min-w-0` safe at `360px`) and `md:grid-cols-2` bill cards.
     - `MoreTab`: `lg:grid-cols-2` pairing `กะการขาย` on the left with `ลูกหนี้ค้างชำระ` + action buttons on the right.
   - Scaled Thai typography across all `/m` tabs: store header `19px–21px`, section titles `17px`, chips `15px–16px` (`min-h-11.5`, `px-2 sm:px-4` so 4-across chips fit `360px` with zero horizontal scroll), net sales hero `38px–42px`, stat values `23px–24px`, product names `18px`, stock quantities `20px`, price rows `16px–17px`, bill numbers `17px`, bill totals `18px`, bottom tab bar `h-17 text-[14px] font-bold`.
3. **Mobile Back-Office Top Bar, Drawer & Phone Typography (`Sidebar.tsx`, `globals.css`)**:
   - Replaced the floating `< 1024px` button with a sticky `h-14` mobile top bar (`[data-testid="mobile-backoffice-bar"]`, `lg:hidden`) containing `Toggle Menu`, `ร้านปุริม POS`, and a 1-tap **`มุมมองมือถือ`** pill link (`href="/m"`, shown whenever `canAccessRoute(user, '/m')`).
   - Enlarged mobile drawer (`isMobile === true`) items to `py-2 / py-2.5` and `14px–15px` with an explicit `ปิดเมนู` button, while keeping desktop (`!isMobile`, `>= 1024px`) sidebar markup and metrics 100% unchanged.
   - Added a strictly scoped `@media (max-width: 639.98px)` variable override in `globals.css` boosting `--text-title`, `--text-section`, `--text-body` (`15px`), `--text-th` (`14px`), and `--text-sub` (`13.5px`) on phones without affecting `1093×614`, `1366×768`, or `1920×1080`.

## What Was Not Done

- No database schema changes or migrations.
- No changes under `desktop/` (no desktop client update required on shop PCs).
- Online shop (`/shop`) untouched per owner's selection.

## 2026-12-15 Every back-office page complete on a phone ("Phone table cards")

Owner: "อยากให้ช่วยแก้ไข ทุกหน้า เวลาเปิดใช้บนมือถือต้องการให้แสดงผลครบถ้วน ตอนนี้บางอย่างมันหายไปเช่นชื่อสินค้าในตารางสินค้าหน้า
รายการสินค้า และอื่นๆอีก" (cutting / shrinking allowed).

### What was wrong (survey of 34 routes at 390x844 and 360x800, plus the main dialogs)

- Wide tables were squeezed into 356 px: `/products` is `table-fixed` with fixed columns adding up to more than the
  phone, so the **name column got 0 px** (gone). Other tables (`/orders`, `/debts`, `/shifts`, `/purchase-orders`,
  `/suppliers`, `/finance`, `/users`, `/inventory`, `/categories`, `/claims`, `/claim-inventory`, every report) scrolled
  sideways inside their card, with dates / amounts squeezed to 40-56 px or off-screen, and columns hidden by the
  narrow-table rules (`data-mid` / `data-narrow`, `hidden xl:table-cell`).
- `/shifts` overflowed the page by 276 px; `/finance` account cards and `/claims` date filter ran off the right edge.
- Entry grids (PO items, quotation / back-office order lines) squeezed 9-10 columns into the phone.
- Dialogs: the status chip under the round X; new member tab 4 cut off; multi-bill payment save button cut off; claim
  dialog badge cut off; PO editor header buttons and supplier name off-screen.

### What changed (desktop 1093x614 / 1366x768 / 1920x1080 unchanged: before/after screenshots pixel-identical)

1. **Phone table cards** (`lib/phone-table-cards.ts` pure rules + unit tests, `components/layout/PhoneTableCards.tsx`
   mounted in the back-office layout, CSS "Phone table cards" in `globals.css`). Below 640 px every `table.tbl` with 4+
   columns shows **one card per row**: the row's main cell (first labelled, non-tight cell that is not a running number:
   product / customer / document) is the card title; every other cell is a line "column name ... value" (the name is
   copied from the table header onto the cell as `data-label`). Columns hidden on narrow tables come back as card lines
   (a card has room for every field); running-number columns (`#`, `ลำดับ`) are left out; checkbox / chevron / action
   cells sit on the title line or at the card's end. The header row is hidden (sorting is a desktop thing). A table can
   opt out with `data-phone="table"` or force cards with `data-phone="card"`. A smaller table (1-3 columns) that is still
   wider than its box on the phone (long names / amounts) also becomes cards (`data-phone-card="fit"`). Above 640 px
   the component does nothing.
2. **Phone entry grids** (`table.entry-grid`, cells with `data-cell` / `data-label` in `OrderDocGrid` and `PoItemsGrid`):
   one small card per line - name across, code / qty / unit, then price / discount / total, each input with its column
   name above it; the empty typing line shows only the code / name boxes. The quotation / order editor and the PO editor
   scroll with the page on a phone (no inner box); the PO header row wraps.
3. Dialog headers keep clear of the round close button on a phone; `/finance` account grid `grid-cols-1`; `/claims`
   filter row wraps; new member tabs 2x2 on a phone; multi-bill payment narrower padding and a shorter save label
   ("บันทึกชำระหนี้ & พิมพ์") on a phone; claim dialog title wraps.

### Checks

- `e2e/73-phone-every-page.spec.ts`: 30 back-office routes at 390x844 and 360x800 - no sideways scroll, nothing cut off,
  no squeezed cell (`cutContent` in `e2e/layout.ts`); products card has the full name and labelled prices; member /
  payment dialogs and the quotation editor fit; 1366x768 keeps the ordinary tables.
