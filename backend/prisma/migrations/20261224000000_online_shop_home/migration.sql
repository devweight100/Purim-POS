-- Online shop home page (docs/online-shop-home.md): banners in a slider and popular search words.
-- Additive: one nullable column and one new empty table; nothing existing changes.

-- AlterTable
ALTER TABLE "online_shop_config" ADD COLUMN "popular_keywords" JSONB;

-- CreateTable
CREATE TABLE "online_shop_banners" (
    "id" TEXT NOT NULL,
    "data_url" TEXT NOT NULL,
    "title" VARCHAR(60),
    "link_kind" VARCHAR(16) NOT NULL DEFAULT 'none',
    "link_value" VARCHAR(80),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "online_shop_banners_pkey" PRIMARY KEY ("id")
);
