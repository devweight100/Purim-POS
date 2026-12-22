-- Google / Gmail address linked to a shop user (docs/google-login.md). Signing in through Cloudflare Access with this
-- address (e.g. Google as the Access login method) signs in as the user. Additive: existing users stay NULL.
ALTER TABLE "users" ADD COLUMN "google_email" TEXT;
CREATE UNIQUE INDEX "users_google_email_key" ON "users"("google_email");
