-- LINE shop (docs/online-shop-photos-home-visibility.md). Additive: every existing product stays in the shop, and a
-- NULL home_sections keeps the old home page (first 3 categories + newest products).
ALTER TABLE "products" ADD COLUMN "show_online" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "online_shop_config" ADD COLUMN "home_sections" JSONB;
