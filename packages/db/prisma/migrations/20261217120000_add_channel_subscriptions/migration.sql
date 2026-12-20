-- 新增飞书订阅式定时简报配置表（PRD-06 场景 4 / ADR-0095）

CREATE TABLE IF NOT EXISTS "channel_subscriptions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "channel_type" TEXT NOT NULL DEFAULT 'feishu',
    "title" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "frequency" TEXT NOT NULL,
    "day_of_week" INTEGER,
    "hour" INTEGER NOT NULL,
    "minute" INTEGER NOT NULL DEFAULT 0,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "target_chat_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "pause_reason" TEXT,
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "helpful_count" INTEGER NOT NULL DEFAULT 0,
    "noise_count" INTEGER NOT NULL DEFAULT 0,
    "last_run_at" TIMESTAMP(3),
    "last_run_status" TEXT,
    "last_error" TEXT,
    "next_run_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_subscriptions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "channel_subscriptions_user_id_channel_type_created_at_idx"
    ON "channel_subscriptions"("user_id", "channel_type", "created_at");

CREATE INDEX IF NOT EXISTS "channel_subscriptions_status_next_run_at_idx"
    ON "channel_subscriptions"("status", "next_run_at");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'channel_subscriptions_user_id_fkey') THEN
        ALTER TABLE "channel_subscriptions"
            ADD CONSTRAINT "channel_subscriptions_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
