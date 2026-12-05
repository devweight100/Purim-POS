-- POS change / success screen time (docs/pos-switch-drawer-member-change.md).
-- Additive: one column with a default; existing shops keep 5 seconds (the time before this setting existed).

-- AlterTable
ALTER TABLE "store_settings" ADD COLUMN "pos_change_screen_seconds" INTEGER NOT NULL DEFAULT 5;
