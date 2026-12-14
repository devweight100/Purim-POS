-- Line discount of quotation and back-office order lines (additive; existing lines keep NULL = no discount).
ALTER TABLE "quotation_items" ADD COLUMN "discount_type" TEXT;
ALTER TABLE "quotation_items" ADD COLUMN "discount_value" DECIMAL(12,2);
ALTER TABLE "online_order_items" ADD COLUMN "discount_type" TEXT;
ALTER TABLE "online_order_items" ADD COLUMN "discount_value" DECIMAL(12,2);
