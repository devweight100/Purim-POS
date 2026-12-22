-- Customer's note on one line of a LINE order (docs/online-shop-line-note.md). Additive: existing lines stay NULL.
ALTER TABLE "online_order_items" ADD COLUMN "note" TEXT;
