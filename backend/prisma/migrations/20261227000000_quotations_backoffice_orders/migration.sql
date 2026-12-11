-- ใบเสนอราคา + บิลสั่งของ keyed in the back office (docs/quotations-and-picking-check.md). Additive: existing
-- online orders get source 'LINE' and keep their LINE account; line_user_id only becomes optional.
-- AlterTable
ALTER TABLE "online_orders" ADD COLUMN     "quotation_id" TEXT,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'LINE',
ALTER COLUMN "line_user_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "quotations" (
    "id" TEXT NOT NULL,
    "quotation_no" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "customer_id" TEXT,
    "price_level" INTEGER NOT NULL DEFAULT 1,
    "fulfillment" "OnlineFulfillment" NOT NULL DEFAULT 'PICKUP',
    "contact_name" TEXT NOT NULL,
    "contact_phone" TEXT NOT NULL DEFAULT '',
    "address" TEXT,
    "note" TEXT,
    "valid_until" TIMESTAMP(3),
    "subtotal" DECIMAL(12,2) NOT NULL,
    "delivery_fee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(12,2) NOT NULL,
    "created_by_id" TEXT,
    "converted_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quotations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotation_items" (
    "id" TEXT NOT NULL,
    "quotation_id" TEXT NOT NULL,
    "product_id" TEXT,
    "product_name" TEXT NOT NULL,
    "sku" TEXT NOT NULL DEFAULT '',
    "unit_id" TEXT,
    "unit_name" TEXT NOT NULL,
    "factor" INTEGER NOT NULL DEFAULT 1,
    "quantity" DECIMAL(12,2) NOT NULL,
    "unit_price" DECIMAL(10,2) NOT NULL,
    "total" DECIMAL(12,2) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "quotation_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "quotations_quotation_no_key" ON "quotations"("quotation_no");

-- CreateIndex
CREATE INDEX "quotations_status_created_at_idx" ON "quotations"("status", "created_at");

-- CreateIndex
CREATE INDEX "quotations_customer_id_idx" ON "quotations"("customer_id");

-- CreateIndex
CREATE INDEX "quotation_items_quotation_id_idx" ON "quotation_items"("quotation_id");

-- CreateIndex
CREATE INDEX "quotation_items_product_id_idx" ON "quotation_items"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "online_orders_quotation_id_key" ON "online_orders"("quotation_id");

-- CreateIndex
CREATE INDEX "online_orders_source_status_created_at_idx" ON "online_orders"("source", "status", "created_at");

-- AddForeignKey
ALTER TABLE "online_orders" ADD CONSTRAINT "online_orders_quotation_id_fkey" FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_quotation_id_fkey" FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

