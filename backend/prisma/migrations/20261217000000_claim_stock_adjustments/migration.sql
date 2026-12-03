-- Defective (claim) stock adjustments + the index for the claim supplier rule (docs/claim-stock-supplier-and-adjust.md).
-- Additive only: a new table, a new index and a new view; no existing row is changed.

-- CreateTable
CREATE TABLE "claim_stock_adjustments" (
    "id" TEXT NOT NULL,
    "adjust_number" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "supplier_id" TEXT,
    "kind" TEXT NOT NULL,
    "quantity" DECIMAL(12,2) NOT NULL,
    "previous_quantity" DECIMAL(12,2) NOT NULL,
    "new_quantity" DECIMAL(12,2) NOT NULL,
    "entered_quantity" DECIMAL(12,2) NOT NULL,
    "unit_name" TEXT,
    "unit_factor" INTEGER NOT NULL DEFAULT 1,
    "unit_cost" DECIMAL(14,4) NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "deducted_from_stock" BOOLEAN NOT NULL DEFAULT false,
    "return_doc_id" TEXT,
    "user_id" TEXT,
    "user_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_stock_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "claim_stock_adjustments_adjust_number_key" ON "claim_stock_adjustments"("adjust_number");

-- CreateIndex
CREATE INDEX "claim_stock_adjustments_product_id_supplier_id_idx" ON "claim_stock_adjustments"("product_id", "supplier_id");

-- CreateIndex
CREATE INDEX "claim_stock_adjustments_created_at_idx" ON "claim_stock_adjustments"("created_at");

-- CreateIndex
CREATE INDEX "claim_stock_adjustments_return_doc_id_idx" ON "claim_stock_adjustments"("return_doc_id");

-- CreateIndex (supplier of the newest PO with a product)
CREATE INDEX "purchase_order_items_product_id_idx" ON "purchase_order_items"("product_id");

-- AddForeignKey
ALTER TABLE "claim_stock_adjustments" ADD CONSTRAINT "claim_stock_adjustments_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_stock_adjustments" ADD CONSTRAINT "claim_stock_adjustments_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- An adjustment as a claim-stock row: the columns of claim_records, in the same order, so the claim-stock and
-- supplier-return screens read both with one UNION ALL. res_type / status 'STOCK_ADJUST'; quantity signed.
CREATE VIEW claim_stock_adjustment_records AS
SELECT
  a.id AS claim_id,
  a.adjust_number AS claim_key,
  a.created_at AS received_date,
  a.product_id,
  NULL::text AS customer_id,
  ''::text AS order_id,
  (a.created_at AT TIME ZONE 'UTC') AS claim_date,
  'STOCK_ADJUST'::text AS res_type,
  'STOCK_ADJUST'::text AS status,
  (a.return_doc_id IS NOT NULL) AS has_return_doc,
  a.return_doc_id,
  a.quantity::double precision AS quantity,
  1::double precision AS conversion_factor,
  a.quantity::double precision AS base_quantity,
  COALESCE(p.price_level_1, p.base_price, 0)::double precision AS unit_price,
  0::double precision AS total_claim_value,
  NULL::jsonb AS refund_amount,
  '-'::text AS order_number,
  '-'::text AS customer_name,
  '-'::text AS customer_phone,
  COALESCE(NULLIF(p.name, ''), 'สินค้า') AS product_name,
  COALESCE(NULLIF(p.sku, ''), '-') AS sku,
  a.reason AS defect_reason,
  COALESCE(NULLIF(p.unit, ''), 'ชิ้น') AS unit_name,
  NULL::text AS replacement_unit_name,
  a.supplier_id,
  NULL::text AS supplier_name,
  a.unit_cost::double precision AS cost_price
FROM claim_stock_adjustments a
JOIN products p ON p.id = a.product_id;
