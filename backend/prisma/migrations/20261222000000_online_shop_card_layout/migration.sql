-- Online shop product card layout (docs/online-shop-card-layout.md).
-- Additive: one nullable column; NULL = the default card (exactly the card before this setting existed).

-- AlterTable
ALTER TABLE "online_shop_config" ADD COLUMN "card_layout" JSONB;
