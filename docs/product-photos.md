# Product photos: up to 8 per product (2026-12-10)

Owner: "อยากให้เพิ่มรูปสินค้าได้สินค้าละ 8 ภาพ เพราะสินค้าบางอย่างมีหลายลาย แต่ไม่ต้องแสดงทีเดียว 8 ภาพ กรอบทำรอไว้ 3 อัน
เหมือนเดิม แล้วให้ทำปุ่มเพิ่ม ถ้าสินค้าตัวไหนมีรูปมากกว่า 3 อันก็ให้เลื่อนดูได้แบบกดลูกศร"

- Limit: `shared/src/product-images.ts` `MAX_PRODUCT_IMAGES = 8`, `PRODUCT_IMAGES_VISIBLE = 3`, `windowStartFor`.
- Server: `CreateProductDto.images` `@ArrayMaxSize(8)` ("รูปสินค้าได้สูงสุด 8 รูป"), also on edit (PartialType). Storage
  unchanged (`product_images`, `sort_order` = position, saved photos kept by id). No migration.
- Product form (`components/products/form/ProductImagesSection.tsx`):
  - always 3 frames; up to 3 photos = as before (photos, the add frame, empty frames), no arrows;
  - more than 3: every photo + the add frame (until 8), 3 at a time, ‹ › (`product-images-prev/next`) move one frame,
    disabled at the ends; "รูปที่ a–b จาก n" above; a number on each photo;
  - "เพิ่มรูป" button (`product-images-add`) always next to the count, off at 8; after adding, the window shows the
    newest; more files than free places -> the first ones are used and a toast says so;
  - cover / delete buttons also show on keyboard focus; Enter on an arrow presses it (does not save the form).
- Elsewhere already fine with any number: the shop photo viewer (`ImageZoom`, ‹ › and swipe) and the PO photo preview.
- Tests: shared `product-images.spec.ts`, backend e2e "up to 8 photos per product", Playwright
  `e2e/70-product-photos-8.spec.ts` (3 sizes, arrows, add, limit, saved order).
