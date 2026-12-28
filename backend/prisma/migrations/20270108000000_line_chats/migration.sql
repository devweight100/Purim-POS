-- Customer chats with the shop's LINE OA, for the POS alert (docs/pos-line-chat-alert.md). New table only.
CREATE TABLE "line_chats" (
    "line_user_id" TEXT NOT NULL,
    "display_name" TEXT,
    "last_text" TEXT NOT NULL,
    "last_at" TIMESTAMP(3) NOT NULL,
    "last_message_id" TEXT,
    "waiting" INTEGER NOT NULL DEFAULT 0,
    "seen_at" TIMESTAMP(3),
    "seen_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "line_chats_pkey" PRIMARY KEY ("line_user_id")
);

CREATE INDEX "line_chats_waiting_last_at_idx" ON "line_chats"("waiting", "last_at");
