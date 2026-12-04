-- Customer display ads: new table + 2 settings columns with defaults (additive; existing rows keep working)
-- CreateEnum
CREATE TYPE "CustomerDisplayMediaKind" AS ENUM ('IMAGE', 'VIDEO');

-- CreateTable
CREATE TABLE "customer_display_media" (
    "id" TEXT NOT NULL,
    "kind" "CustomerDisplayMediaKind" NOT NULL,
    "original_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "file_ext" TEXT NOT NULL,
    "duration_sec" INTEGER NOT NULL DEFAULT 8,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_display_media_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_display_media_is_active_sort_order_idx" ON "customer_display_media"("is_active", "sort_order");

-- AlterTable
ALTER TABLE "store_settings" ADD COLUMN "customer_display_idle_sec" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN "customer_display_ads_during_sale" BOOLEAN NOT NULL DEFAULT true;
