-- ยังไม่ได้นับ (docs/stock-uncounted.md)
ALTER TABLE "products" ADD COLUMN "stock_uncounted" BOOLEAN NOT NULL DEFAULT false;
