-- Bill lines keep the order the cashier made them in (docs/order-item-line-order.md).
-- NULL = bills written before this column (they keep the order they were read in until now).
ALTER TABLE "order_items" ADD COLUMN "line_no" INTEGER;
