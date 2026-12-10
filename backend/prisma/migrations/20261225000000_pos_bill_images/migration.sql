-- POS bill picture sent to a member's LINE (docs/pos-bill-image.md).
-- Additive: one new empty table; nothing existing changes.

-- CreateTable
CREATE TABLE "pos_bill_images" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "image" BYTEA NOT NULL,
    "preview" BYTEA NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pos_bill_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pos_bill_images_created_at_idx" ON "pos_bill_images"("created_at");
