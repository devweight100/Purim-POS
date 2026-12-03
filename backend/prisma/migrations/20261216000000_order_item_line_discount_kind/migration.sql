-- Per-unit line discount as the cashier typed it (docs/pos-line-discount-per-unit.md).
-- Additive and nullable: existing bills keep NULL and keep showing only their stored total discount.
ALTER TABLE "order_items" ADD COLUMN "line_discount_type" TEXT;
ALTER TABLE "order_items" ADD COLUMN "line_discount_value" DECIMAL(12,2);
