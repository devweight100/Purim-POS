-- Customer display (iPad) pairing, docs/customer-display-ipad.md. Additive: a new table only.
CREATE TABLE "customer_display_devices" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "terminal_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3),
    "last_ip" TEXT,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "customer_display_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "customer_display_devices_token_hash_key" ON "customer_display_devices"("token_hash");

CREATE INDEX "customer_display_devices_terminal_id_idx" ON "customer_display_devices"("terminal_id");
