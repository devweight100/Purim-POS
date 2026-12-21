-- Colour / pattern options of a product and the picks of a bill / online order line (docs/product-variant-options.md).
-- Additive: existing products get no options, existing lines stay NULL (= mixed).
ALTER TABLE "products" ADD COLUMN "variant_options" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "order_items" ADD COLUMN "variant_picks" JSONB;
ALTER TABLE "online_order_items" ADD COLUMN "variant_picks" JSONB;
