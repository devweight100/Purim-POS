-- How many price levels the screens show (1-5). Additive: existing shops keep 5, every stored price stays.
ALTER TABLE "store_settings" ADD COLUMN "price_level_count" INTEGER NOT NULL DEFAULT 5;
