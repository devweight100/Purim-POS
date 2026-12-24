# Product photo editor: hide / remove prices on photos (2026-12-24)

Owner: "ต้องการวิธี การลบราคาออกรูปภาพสินค้า ต้องทำหลายรูป รูปที่ส่งให้คือตัวอย่างของรูปที่มีราคาติดมาให้ภาพ ต้องการลบราคาออก
โดยจะวาดรูปทรงทับก็ได้ หรือลบออกก็ได้"

The round was started by another agent whose code was never pushed; it was built here from its announced plan (a button
in the product page, a page for many photos, blend / cover / crop, frames reused on many photos).

## Where

- `/products` header "ปิดราคา / แต่งรูป" -> `/products/photos` (empty: search products or open files from the computer).
- `/products` rows ticked -> bulk bar "ปิดราคา / แต่งรูป" -> the same page with the photos of those products
  (ids in `sessionStorage`, `lib/photo-edit/selection.ts`; products without a photo are skipped with a notice).
- Product form, "รูปภาพสินค้า" -> "ปิดราคา / แต่งรูป": a dialog for that product's photos. The result goes back to the
  form and is saved with the product.
- Permission: `MANAGE_INVENTORY` (route prefix `/products` and both endpoints).

## Tools (`components/photo-edit/PhotoWorkspace.tsx`)

| Tool | What it does | Good for |
|---|---|---|
| เกลี่ยสี (blend) | fills the frame with the colours around it (`lib/photo-edit/erase.ts`) | plain or shaded background |
| ป้ายทับ (cover) | a label: rounded / rectangle / ellipse, any colour (or picked from the photo), optional text | price on the product or on a pattern |
| ตัดขอบ (crop) | keeps the part inside the frame | price at the edge |
| ลายน้ำ (logo watermark) | the shop logo over the photo, see-through | marking the shop's photos |

- Blend is plain arithmetic in the browser, no AI and no internet: it cannot redraw a product detail hidden behind a price.
- Frames are fractions (0..1) of the original picture: "คัดลอก / วาง" and "ใช้กับทุกรูป" work on pictures of any size.
  Both REPLACE the frames of the target picture; undo is per picture.
- The picture list shows the finished pictures, so they can be looked over before saving.
- Keyboard: `1` - `4` tool, `Insert` new frame, arrows move, `Shift`+arrows resize, `Delete`, `Ctrl+Z` / `Ctrl+Y`,
  `Ctrl+C` / `Ctrl+V` frames, `Page Up` / `Page Down` picture, `Esc` lets go of the frame, `Ctrl+S` saves (page).

## Logo watermark (tool 4)

Owner 2026-12-24: "ทำให้ใส่โลโก้เป็นลายน้ำทับภาพได้". `components/photo-edit/LogoPanel.tsx`, `logoBox` / `logoPlace` /
`fitLogo` / `withLogosOf` in `lib/photo-edit/ops.ts`.

- Logo: `logoUrl` of the shop settings, else `/brand/purim-logo.png`. "ใช้โลโก้อื่น" opens another file for this visit only
  (nothing is uploaded). A see-through PNG is best: a JPG logo brings its own background.
- 9 places (one click puts the logo on, another moves it), size 10-90 % of the short side, strength 10-100 % (start:
  lower right, 30 %, 50 %). It can also be drawn, dragged and resized like any frame; the logo is never stretched.
- Places count from the part that is kept, so crop first, then place the logo.
- "ใส่โลโก้ทุกรูป" replaces only the logos of the other pictures: their hidden prices and crop stay ("ใช้กับทุกรูป" and paste
  replace everything).
- The logo becomes part of the saved photo. Editing a saved photo again and adding the logo puts a second one on it.

## Saving

- `POST /products/photos` `{ ids }` (max 500): name + photo URLs per product, in the order asked.
- `POST /products/photos/:imageId/replace` `{ dataUrl, thumbDataUrl }`: a NEW photo row with the old one's place, name
  and cover flag, the old row deleted, in one transaction (photo URLs are cached for good, so a row's data never changes).
  Only that photo is touched. 404 when somebody replaced / deleted it first. Audit `PRODUCT_PHOTO_EDIT`.
- Photos are saved one by one; a failed one stays in the list with its frames and can be saved again.
- Sizes as a normal upload: longest side 900 px and a 240 px small copy, JPEG 0.9.
- **The original is not kept in the system.** The save question says so, and "เก็บรูปเดิม" downloads the originals of the
  edited photos first.
- Pictures from the computer are download only (one JPEG, or a ZIP made by `lib/photo-edit/zip.ts`), up to 2000 px.

## CSS

`globals.css` has an unlayered `* { border-color }` that beats Tailwind border colours; `.photo-editor *` opts out, else the
frames are almost invisible.

## Tests

- Vitest `photo-edit.test.ts` (frames, undo, blend, ZIP), backend e2e "photo editor: one photo is replaced ...",
  Playwright `e2e/93-photo-edit.spec.ts` (many products, keyboard only, files, product form, 3 sizes), and the page in
  `e2e/73-phone-every-page.spec.ts`.

## Not done

- No automatic price detection: the owner draws the frame once and reuses it.
- No migration, no `desktop/` change.
