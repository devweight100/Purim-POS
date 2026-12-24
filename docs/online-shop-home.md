# Online shop home page, product list and order sheet (owner 2026-12-10)

Owner request (Thai, quoted): "https://line-shop.drysuper-etc.com/ อยากให้หน้าเว็บที่เอาไว้ให้ลูกค้าซื้อของใน line หน้าตา
การจัดเรียง การใช้งานเหมือนลิงค์ที่ส่งให้"

The owner sent a reference LINE shop. We copy its layout and how it is used, with Purim's own name, logo, products
and colours. Nothing of the reference shop's branding, pictures or text is used.

Owner's choices (asked 2026-12-10):

| Question | Choice |
|---|---|
| หน้าแรก | "แบ่งเป็นส่วนๆ แบบลิงก์": a home page with sections, a separate product list, a floating bottom menu |
| ส่วนเพิ่ม | "คำค้นยอดนิยม" and "แบนเนอร์รูปเลื่อนได้". The -% discount badges and "ขายแล้ว N ชิ้น" / bestsellers were **not** chosen. |
| สี | "เขียวอ่อนสบายตาแบบลิงก์": light green page, green buttons and prices |
| ใส่ตะกร้า | "กดการ์ด/ปุ่มตะกร้า แล้วขึ้นหน้าต่างจากด้านล่าง": the card shows photo, SKU, price, name, ♥ and a round cart button. Unit, quantity and "เพิ่มลงตะกร้า" are in a sheet that slides up from the bottom. |

See `docs/online-shop.md` for the shop as a whole (sessions, prices, tunnel), `docs/online-shop-catalog-redesign.md` for
the grid, ♥ and สั่งบ่อย, and `docs/online-shop-card-layout.md` for the owner's card settings.

## Pages
| Address | What |
|---|---|
| `/shop` | **Home.** In order: notice, banner slider, search box with "ยอดนิยม:" words, link prompt for visitors who are not members, หมวดหมู่สินค้า (round picture + name + "N รายการ", sideways), สั่งบ่อย row (members who bought before), one row for each of the first 3 categories (newest 8, "ดูทั้งหมด"; since 2026-12-23 the owner may choose the categories and move or hide สินค้าใหม่, docs/online-shop-photos-home-visibility.md), then สินค้าใหม่ล่าสุด (2-column grid, 12 per page, loads more while scrolling plus a "ดูสินค้าเพิ่ม" button). |
| `/shop/products` | **Product list.** Category chips (ทั้งหมด + every category, sideways; the chosen one scrolls into view), search box with ♥ โปรด and ↻ สั่งบ่อย toggles, "ทั้งหมด N รายการ" and a heading, the photo grid. State in the address: `?category=&view=&q=`. `?search=1` (the header's search button) puts the cursor in the search box. |
| `/shop?product=<id>` | Opens that product's order sheet on the home page. Used by banners that lead to one product. |
| `/shop?q=` / `?category=` / `?view=` | Old links from before the home page (bookmarks, LINE menus). They are replaced with `/shop/products?…`. |

Every shop page shares the shell (`ShopShell`):
- **Header:** ☰ on the home and list pages (‹ ย้อนกลับ on the others), the shop logo in the middle (`config.logoUrl`, the
  store name when there is none), a search button and "ออเดอร์ของฉัน".
- **Bottom menu:** a floating pill with หน้าแรก / โปรด / สินค้า / ตะกร้า. The current page shows its label in a light green
  pill. The cart shows a red count of cart lines. The bottom menu is hidden on checkout.
- **☰ menu:** a panel from the left with the pages, every category with its count, and "โทรหาร้าน". Esc, ✕, a tap outside
  or choosing a page closes it.
- **"✓ ใส่ … ลงตะกร้าแล้ว":** shown for 3 s after the sheet adds a product, with a "ดูตะกร้า" link. It replaces the old cart
  bar.

## Order sheet (`components/shop/ProductSheet.tsx`, store `lib/shop/shop-sheet.ts`)
One sheet for the whole shop, drawn by the shell. Any card opens it: the photo, the name area or the round green cart
button. The sheet shows:
- The photo (a tap opens the zoom viewer), name, SKU (when the owner shows SKUs), price per unit, and the retail note for
  members.
- Unit chips (when there are several units), the − / + quantity, and "เพิ่มลงตะกร้า (2 แพ็ค)". A unit that is out of stock
  says "{unit}นี้หมด" and the button is greyed out.
- The quantity box (`QtyStepper`, also in the cart) is a text field with the numeric keypad. While typing it keeps exactly
  what was typed (empty / "0" too) and passes up only a valid 1..9999; leaving the box puts back a valid number
  (empty / 0 = 1). Root cause of "พิมพ์ 8 แล้ว 4 กลายเป็น 48" (2026-12-16): the old `type="number"` box forced an empty
  value straight back to 1, React rewrote the field under the cursor and the browser moved the cursor (to the start on
  phones; on desktop the result was 184).
- It closes with ✕, Esc (from anywhere on the page), a tap outside, or the phone's back gesture. Opening it adds one
  history entry. The zoom viewer on top adds its own, so back closes the viewer first, then the sheet. Focus returns to
  where it was.

## Cards (`components/shop/ProductCard.tsx`)
- Square photo (owner's size and fit settings). ♥ at the top right. Round green cart button at the bottom right. Badge
  at the bottom left: "N หน่วย" when the product has several units, "หมด" when sold out. A sold-out card has no cart
  button.
- Under the photo: the SKU on the left (when shown) and the price on the right (whole baht without ".00", "/ ชิ้น" when
  shown). Then the name, the retail note, and "↻ สั่งแล้ว N ครั้ง" in สั่งบ่อย.
- Without a photo (owner setting), the name is the button that opens the sheet.
- The owner's card settings still apply: columns, photo, sizes, SKU, price, unit name, badge, ♥ and bought count.
  "ปุ่มเลือกหน่วย" and "ช่องจำนวน" are no longer on the card: the sheet always has them. The stored values are kept and
  ignored, so no migration was needed for that.

## Back office: หน้าแรกร้านออนไลน์ (`/online-shop-home`, MANAGE_SETTINGS)
Menu: งานขาย & ลูกค้า → การ์ดสินค้าร้านออนไลน์, then the tab "หน้าแรกร้าน (แบนเนอร์ / คำค้นยอดนิยม)". Both pages
show the two tabs (`components/online-shop/OnlineShopSettingsTabs.tsx`). There is no second menu item: it made the
sidebar scroll at 1366x768 (e2e 27).
- **แบนเนอร์** (at most 8):
  - "เพิ่มแบนเนอร์" opens a window. Choose a picture (JPG / PNG / WebP, up to 15 MB). The browser crops it to 2 : 1
    from the middle and saves a 1200 × 600 JPEG, so the owner sees exactly what customers see.
  - Optional name: for the owner and for screen readers.
  - "กดรูปแล้วไปที่": ไม่ลิงก์ / หมวดหมู่สินค้า (searchable list) / ค้นหาคำ (text) / สินค้าชิ้นเดียว (search, then pick).
  - Each row has ↑ ↓ (order), ซ่อน / แสดง, แก้ไข and ลบ (asks first). Banner changes are saved at once.
- **คำค้นยอดนิยม** (at most 12, 30 characters each): type a word and press Enter. Duplicates are refused. ↑ ↓ and ✕ change
  the list. "บันทึก" or Ctrl+S saves. The page asks before leaving with unsaved words.
- Keyboard: in the banner window, Enter moves to the next field and Ctrl+S saves. Spacing: 8 px between buttons, no
  sideways scroll at 1366 / 1920 / 1093.
- No banners means no slider. No words means no "ยอดนิยม" row.

## Data (migration `20261224000000_online_shop_home`, additive)
- `online_shop_config.popular_keywords` JSONB (null = none).
- `online_shop_banners`: `id` uuid, `data_url` text (the picture), `title` varchar(60), `link_kind` varchar(16)
  (`none|category|search|product`), `link_value` varchar(80), `sort_order`, `is_active`, `created_at`, `updated_at`.

The rules for what may be saved and where a banner leads are in `shared/src/shop-home.ts` (`SHOP_HOME_LIMITS`,
`normalizeShopKeywords`, `normalizeBannerLink`, `bannerHref`), used by the backend and both pages.
`shared/src/shop-catalog.ts` gained `sort=new` (newest first) for the home rows.

## API
Public (tunnel-safe, all under `/api/public/shop/`):

| Route | What |
|---|---|
| `GET config` | Now also has `banners` (active, in order: `{id, title, link, imageUrl}`), `keywords` and `logoUrl`. |
| `GET products?sort=new` | Newest first (`created_at DESC`). The default stays by name. |
| `GET products/:id` | One public product, priced for the visitor: `{item, level}`. 404 if it is not sold online. |
| `GET banners/:id/image` | The picture of an **active** banner (404 when hidden). Cached for a day; `?v=` changes with the picture. |
| `GET logo` | The shop logo from store settings (an uploaded file or a data URL). 404 when there is none. |

Owner (`/api/online-shop/home*`, `MANAGE_SETTINGS`, never reachable through the tunnel):

| Route | What |
|---|---|
| `GET home` | `{banners: [{id, title, link, linkName, isActive, imageUrl}], keywords, limits}` |
| `PUT home/keywords` | `{keywords: string[]}`, cleaned by the shared rule |
| `POST home/banners` | `{dataUrl, title?, link}`: JPEG / PNG / WebP only, ≤ 3 MB; a category link needs an active category, a product link a public product; at most 8 banners |
| `PATCH home/banners/:id` | any of `title`, `link`, `isActive`, `dataUrl` |
| `DELETE home/banners/:id` | |
| `POST home/banners/order` | `{ids}`: the new order. Unknown ids are ignored; banners left out keep their place after the listed ones. |
| `GET home/banners/:id/image` | the picture of any banner, also hidden ones (the back office loads it with the staff token) |

Every change is written to the audit log: `ONLINE_SHOP_KEYWORDS`, `ONLINE_SHOP_BANNER_ADD|EDIT|DELETE|ORDER`.

**Rate limit:** pictures (product thumbnails, banners, logo) now have their own budget of 1,200 per minute per IP. The
home page shows several rows of photos at once, and with the old shared budget of 240 a few home-page loads on one IP
(for example customers behind the same mobile network) used it up. The API (JSON) stays at 240 per minute per IP.

## Look (`components/shop/shop-theme.ts`)
- Page `#eef3ea`. Buttons `#367d24` with white text (5.1 : 1). Prices `#2f7420` (5.8 : 1). Light green pills
  `#e3f0dc` with `#24601a` text (6.4 : 1).
- White cards with a soft shadow and round corners. Icons are drawn SVG; there are no emoji in the shop UI.
- Tap targets are ≥ 44 px. Sideways rows (banners, words, categories, product rows, chips) scroll inside themselves
  and are marked `data-scroll-x`. The page itself never scrolls sideways. On phones the rows run to the screen edge,
  like the reference; from 640 px up they stay inside the 16 px page margin.

## Tests
- Shared: `shared/test/shop-home.spec.ts` (words, banner links), `shop-catalog.spec.ts` (sort), and
  `public-exposure.spec.ts` (new public paths allowed; the owner's routes and page are not).
- Unit: `frontend/src/components/shop/__tests__/product-card-layout.test.tsx` (the new card).
- e2e `67-shop-home.spec.ts`:
  - API permissions and checks; a hidden banner is not public.
  - The owner page: banner from a file (saved as a 1200 × 600 JPEG), category link, order, keywords with Enter and
    Ctrl+S, 3 window sizes.
  - The customer's home: banners lead to the category, words to a search, the header search, the sheet with units and
    quantity, the cart count, the ☰ menu, old links, and `?product=`.
- e2e specs 15, 19, 56 and 62 were updated for the sheet, chips and bottom menu. The shared helper
  `shopAddToCart(page, card, {unit, qty})` is in `e2e/helpers.ts`. `e2e/layout.ts`'s `horizontalOverflow` skips
  `data-scroll-x` rows.
