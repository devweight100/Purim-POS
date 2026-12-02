-- Add optional per-product low-stock alert threshold (NULL = use StoreSettings.lowStockThreshold)
ALTER TABLE "products" ADD COLUMN "min_stock_alert" DECIMAL(12,2);
