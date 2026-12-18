-- LINE OA "add friend" link shown as a QR on the iPad customer display idle screen (docs/customer-display-ipad.md).
-- Additive: nullable column, existing rows stay NULL (no QR).
ALTER TABLE "store_settings" ADD COLUMN "line_friend_url" TEXT;
