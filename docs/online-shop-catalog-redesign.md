# Online shop storefront: photo grid, category dropdown, ♥ โปรด, ↻ สั่งบ่อย, photo zoom (owner 2026-12-03)

Owner request (Thai, quoted): "แก้ไขหน้าขายออนไลน์ที่เอาไว้ให้ลูกค้าช็อป เป็น เข้าไปแล้วให้แสดงสินค้าทั้งหมดเลย หมวดหมู่เป็นตัวเลือกแบบ
dropdown ด้านบน แล้วรูปแบบการ์ดที่แสดงสินค้าให้เน้นการแสดงรูปเป็นหลัก เมื่อจิ้มที่รูปแล้วให้เป็นการขยายรูปของสินค้านั้น แล้วให้ทำปุ่ม
favourite ไว้ด้วย เอาไว้ให้ลูกค้ากดได้เพื่อเอาไว้คราวหน้ามาสั่งของจะได้ง่าย แล้วก็มีหัวข้อสั่งบ่อยที่เป็นการรวบรวมสินค้าที่ลูกค้าคนนั้นๆ
สั่งมาก่อนหน้านี้เพื่อง่ายต่อการสั่งซื้อสินค้าในครั้งต่อๆไป"

> **2026-12-10:** the look and layout changed to follow the owner's reference shop (`docs/online-shop-home.md`): `/shop`
> is now a home page with sections, this grid lives at `/shop/products` with category **chips** instead of the dropdown,
> and units / quantity / "เพิ่มลงตะกร้า" moved from the card into a bottom order sheet (the photo zoom opens from the
> sheet). ♥, สั่งบ่อย, the API and the SQL below are unchanged.

Customer-facing LINE shop (`/shop`, LIFF, phones first). Back office unchanged. See `docs/online-shop.md` for the shop
as a whole (prices, sessions, tunnel isolation).

## Owner's decisions
- The shop opens straight on ALL products (server-paged, infinite scroll; the page never downloads the whole catalogue).
- Top bar: `[หมวดหมู่ ▼]` (ทั้งหมด + categories) `[♥ โปรด]` `[↻ สั่งบ่อย]`. The two buttons are toggles that filter the same
  grid; pressing the active one returns to every product. Search kept (under the bar).
- Cards: 2 per row on phones, a SQUARE photo dominates; under it name, price per unit, unit choice, quantity and
  "+ ใส่ตะกร้า" (same unit / pack / quantity behaviour as before); ♥ at the photo's corner; มีของ / หมด on the photo.
  Tapping the photo opens a full-screen zoom viewer. Products without a photo get a clean drawn placeholder ("ไม่มีรูป").
- ♥ is stored on the SERVER per linked member (not localStorage). A visitor not linked yet is asked to link
  ("ผูกบัญชีลูกค้าประจำ"), like the other member features.
- สั่งบ่อย = products this customer bought before, online orders AND in-store POS bills of the linked member, voided /
  cancelled / refunded left out, most often first (then most recent), only products still sold online, replaced products
  mapped to their replacement. Computed on the server in SQL, paged.
- Only `/shop` and `/api/public/shop/*` reach the internet: all new endpoints are under `/api/public/shop/`; no allow
  list changed (the 3 layers already allow exactly that prefix).

## Data: `customer_favorite_products` (migration `20261220000000_customer_favorite_products`, additive)
`id`, `customer_id` (FK customers, cascade), `product_id` (FK products, cascade), `created_at`; unique
(`customer_id`, `product_id`), index on `product_id`. Per member, so every LINE account linked to the same member
(two phones) sees the same list. Deleting a product with a replacement (`product-replace.ts`, step 5b) copies its
favourites to the replacement (a member who already has it keeps one row); a plain delete removes them (cascade).

## API (all public shop routes, shop session token like the other customer routes, `no-store`)
| Route | What |
|---|---|
| `GET /api/public/shop/products?view=all\|favorites\|frequent&categoryId=&q=&page=&limit=` | the grid; `view` added. Members get `favorite: boolean` per product (guests get no such field, like `levelPrice`); `view=frequent` adds `boughtCount`. |
| `GET /api/public/shop/favorites` | = `products?view=favorites` (newest ♥ first). 401 without a session, 403 `{code: 'LINK_REQUIRED'}` when the LINE account is not linked to a member. |
| `POST /api/public/shop/favorites/:productId` | ♥ on (idempotent). Only public products (active, not a service product): else 404. At most 500 per member. |
| `POST /api/public/shop/favorites/:productId/remove` | ♥ off (also for a product no longer sold). |
| `GET /api/public/shop/frequent` | = `products?view=frequent`. Needs a session; a LINE account not linked yet sees its own online orders only. |
| `GET /api/public/shop/products/:id/images` | photos of one public product for the zoom viewer, cover first: `{images: [{id, thumbUrl, url}]}`; 404 for products that are not public. |
| `GET /api/public/shop/images/:id?size=full` | the full photo (default stays the thumbnail). |

Why POST and not PUT / DELETE for ♥: the tunnel gateway (`backend/src/online-shop/public-exposure.ts`) passes only
GET / HEAD / POST / OPTIONS; widening it was not needed.

The request query is parsed by the shared rule `shared/src/shop-catalog.ts` (`parseShopCatalogQuery`: page 1..10000,
limit 1..40, at most 5 search words, view), which the page also uses for its address (`readShopGridState`,
`shopGridSearch`, `toggleShopView`, `shopCatalogRequest`).

### สั่งบ่อย in SQL (`OnlineShopService.boughtSql`)
Per product: `count(DISTINCT document)` and `max(date)` over
- online orders of the visitor (`line_user_id` = the LINE account, or `customer_id` = the linked member) whose status is
  not CANCELLED and that are NOT paid through a POS bill (`pos_order_id IS NULL`), plus
- POS bills of the linked member with status COMPLETED (VOIDED / REFUNDED / PENDING left out).

An online order paid at the POS is counted once (its bill). Voiding that bill unlinks the order (existing rule), so it
counts again as an open online order. Partial returns keep the bill COMPLETED: the product still counts as bought.
Old product ids map through `product_replacements` (lines are normally already moved by the replace). The result is
joined to the same public-product conditions as the catalogue (active, not service, category, search), ordered by
count desc, last purchase desc, name, id, and paged with LIMIT / OFFSET.

## Frontend
- `components/shop/ShopCatalog.tsx`: the page (`/shop` and the old `/shop/products`, which keeps `?q=` / `?category=`
  links working). State in the address (`?category=&view=&q=`) so reload / back keep the grid. Sticky top bar under the
  header (dropdown + toggles), search under it, heading with the count, grid 2 / 3 / 4 / 5 columns (phone / sm / lg / xl;
  the shop column widens to `max-w-6xl` on the grid pages only), 24 products per request, IntersectionObserver loads the
  next page 600 px early ("ดูสินค้าเพิ่ม" button kept for keyboards). Empty states per view; "♥ โปรด" for a visitor who is
  not linked shows the link prompt instead of a 403.
- `components/shop/ProductCard.tsx`: grid card (square photo button "ขยายรูป <ชื่อ>", ♥ `aria-pressed`, มีของ / หมด
  badge, "↻ สั่งแล้ว N ครั้ง" in สั่งบ่อย, unit radios, quantity stepper, "+ ใส่ตะกร้า"). `NoPhoto` placeholder (drawn
  SVG, no emoji). Every tap target >= 44 px (buttons 48 px tall).
- `components/shop/ImageZoom.tsx`: full-screen viewer (`role=dialog`): all photos of the product (thumbnail shown at
  once, full size loaded), swipe (scroll-snap) or ‹ › / ← → between photos, "1 / 3", pinch (two pointers), double-tap /
  double-click, wheel and + / − to zoom, drag to move a zoomed photo; closes with "ปิด", Esc or the back gesture (it
  pushes one history entry while open and closes on `popstate`; "ปิด" / Esc go back through that entry). Focus stays
  inside and returns to the photo afterwards.
- `lib/shop/shop-favorites.ts`: ♥ pressed on this page (optimistic, reverted on error), the link prompt flag.
- `ShopShell`: 16 px side padding on every shop page (was 12 px).

## Tests
- Backend e2e block "catalogue grid: ♥ favourites per member + สั่งบ่อย" (4 tests): auth (401 / 403 LINK_REQUIRED),
  non-public products refused (inactive, service, unknown), idempotent add, newest first, member prices, no cost, other
  member's list invisible, inactive favourite hidden then back, remove, same list on a second linked LINE account,
  favourites follow a replaced product; สั่งบ่อย counts online orders + POS bills, leaves out a cancelled order and a
  voided bill, counts an online order paid at the POS once, hides a product no longer sold, paging and search, other
  member empty, unlinked visitor = own online orders; photos endpoint (cover first, full size, 404 for non-public,
  reachable through the tunnel).
- Shared `shared/test/shop-catalog.spec.ts` (jest + vitest).
- Playwright `56-shop-catalog.spec.ts` (6): grid shows all (count = server total, 2 per row, square photos),
  dropdown filters + survives reload, placeholder; ♥ persists after reload, ♥ โปรด toggle on / off; สั่งบ่อย shows the
  previously bought product with its count and can add it; zoom opens (full size, 1 / 2 -> 2 / 2, zoom +), closes by
  ปิด, Esc and back; unlinked visitor gets the link prompt; 3 window sizes without sideways scroll and with the spacing
  rule. `15-online-shop` uses the dropdown instead of the old category tiles.

## Search inside the filter, smoother scrolling (2026-12-12)

- Search words are always searched inside the chosen category / ♥ โปรด / ↻ สั่งบ่อย (the address keeps `q` together
  with `category` / `view`). The header 🔍 button used to open `/shop/products?search=1` again, which dropped the
  filter; on the product list it now only moves the cursor to the search box (`toSearchBox` in `ShopShell.tsx`). From
  another page it still opens `/shop/products?search=1`.
- The box says where it searches: "ค้นในหมวดนี้" / "ค้นในสินค้าโปรด" / "ค้นในสั่งบ่อย" (the heading names the category).
- Phone: the search box has its own full-width row, โปรด / สั่งบ่อย share the row below (the old box was ~100 px wide
  and cut even "ค้นหาสินค้า เช่น ปูน").
- The header, the category bar and the bottom bar are solid instead of see-through + `backdrop-blur`: a blur is
  redrawn on every scroll frame, which is slow on phones / the LINE in-app browser (one cause of "slow motion"
  scrolling). Measured here (simulated 300 ms tunnel delay): first products after ~1.5 s (config → session → products,
  3 round trips), a category tap = 1 request, shop JS ~244 KB.
- Test: e2e 56 "search keeps the chosen category".

## Not done / open
- The category tiles of the old home page are gone (the dropdown replaces them); the old `/shop/products` address
  shows the same grid.
- The zoom viewer uses its own pinch handling inside the viewer; the browser's page zoom is not used.
- No "add all of สั่งบ่อย to the cart" button (not asked).
