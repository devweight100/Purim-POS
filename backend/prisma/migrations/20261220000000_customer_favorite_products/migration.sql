-- Online shop "♥ โปรด" (docs/online-shop-catalog-redesign.md): favourite products per linked member.
-- Additive: one new empty table; nothing existing changes.

-- CreateTable
CREATE TABLE "customer_favorite_products" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_favorite_products_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_favorite_products_product_id_idx" ON "customer_favorite_products"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_favorite_products_customer_id_product_id_key" ON "customer_favorite_products"("customer_id", "product_id");

-- AddForeignKey
ALTER TABLE "customer_favorite_products" ADD CONSTRAINT "customer_favorite_products_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_favorite_products" ADD CONSTRAINT "customer_favorite_products_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
