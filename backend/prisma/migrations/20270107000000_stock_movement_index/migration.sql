-- Stock card (ประวัติสต็อกการ์ด, GET /inventory/movements/page): its rows are audit_logs whose action starts with
-- STOCK_, newest first. The old condition left(action, 6) = 'STOCK_' could use no index, so every page read the whole
-- audit log (which grows with every sale line). This partial index matches that condition exactly.
CREATE INDEX IF NOT EXISTS "audit_logs_stock_created_at_idx" ON "audit_logs" ("created_at" DESC, "id" DESC) WHERE left("action", 6) = 'STOCK_';
