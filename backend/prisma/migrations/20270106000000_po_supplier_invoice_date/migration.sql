-- Date printed on the supplier's bill. NULL = not entered (every existing PO).
ALTER TABLE "purchase_orders" ADD COLUMN "supplier_invoice_date" TIMESTAMP(3);
