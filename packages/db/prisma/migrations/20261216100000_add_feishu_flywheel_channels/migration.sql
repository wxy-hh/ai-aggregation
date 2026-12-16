-- 新增多渠道接入与飞书高频闭环数据模型（PRD-06 / ADR-0093）
-- 包含：
-- 1. documents 表扩展 content_hash 防重列及 (user_id, content_hash) / (user_id, source_url) 索引
-- 2. user_channel_bindings（用户渠道授权绑定，default_kb_id 采用 ON DELETE SET NULL 兼容 ADR-0090 硬删）
-- 3. channel_conversations & channel_messages（独立渠道会话载体，与 ADR-0058 记忆缓冲物理隔离）
-- 4. channel_session_anchors（飞书消息卡片与会话/文档持久化映射锚点）

-- 1. documents 表防重字段与索引
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "content_hash" TEXT;
CREATE INDEX IF NOT EXISTS "documents_user_id_content_hash_idx" ON "documents"("user_id", "content_hash");
CREATE INDEX IF NOT EXISTS "documents_user_id_source_url_idx" ON "documents"("user_id", "source_url");

-- 2. 用户渠道授权绑定表
CREATE TABLE IF NOT EXISTS "user_channel_bindings" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "channel_type" TEXT NOT NULL,
    "external_user_id" TEXT,
    "tenant_brand" TEXT,
    "app_id" TEXT NOT NULL,
    "encrypted_app_secret" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'connected',
    "disconnect_reason" TEXT,
    "default_kb_id" TEXT,
    "p2p_plain_text_bubble" BOOLEAN NOT NULL DEFAULT false,
    "last_sync_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_channel_bindings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "user_channel_bindings_user_id_channel_type_key" ON "user_channel_bindings"("user_id", "channel_type");
CREATE UNIQUE INDEX IF NOT EXISTS "user_channel_bindings_channel_type_app_id_key" ON "user_channel_bindings"("channel_type", "app_id");
CREATE INDEX IF NOT EXISTS "user_channel_bindings_status_idx" ON "user_channel_bindings"("status");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_channel_bindings_user_id_fkey') THEN
        ALTER TABLE "user_channel_bindings"
            ADD CONSTRAINT "user_channel_bindings_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_channel_bindings_default_kb_id_fkey') THEN
        ALTER TABLE "user_channel_bindings"
            ADD CONSTRAINT "user_channel_bindings_default_kb_id_fkey"
            FOREIGN KEY ("default_kb_id") REFERENCES "knowledge_bases"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

-- 3. 独立渠道会话表
CREATE TABLE IF NOT EXISTS "channel_conversations" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "channel_type" TEXT NOT NULL,
    "external_chat_id" TEXT,
    "chat_type" TEXT NOT NULL DEFAULT 'p2p',
    "title" TEXT NOT NULL DEFAULT '新对话',
    "version" INTEGER NOT NULL DEFAULT 1,
    "last_completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_conversations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "channel_conversations_user_id_channel_type_updated_at_idx" ON "channel_conversations"("user_id", "channel_type", "updated_at");
CREATE INDEX IF NOT EXISTS "channel_conversations_user_id_external_chat_id_last_complete_idx" ON "channel_conversations"("user_id", "external_chat_id", "last_completed_at");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'channel_conversations_user_id_fkey') THEN
        ALTER TABLE "channel_conversations"
            ADD CONSTRAINT "channel_conversations_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- 4. 渠道消息明细表
CREATE TABLE IF NOT EXISTS "channel_messages" (
    "id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "version_number" INTEGER,
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "artifacts" JSONB NOT NULL DEFAULT '[]',
    "citations" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_messages_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "channel_messages_conversation_id_created_at_idx" ON "channel_messages"("conversation_id", "created_at");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'channel_messages_conversation_id_fkey') THEN
        ALTER TABLE "channel_messages"
            ADD CONSTRAINT "channel_messages_conversation_id_fkey"
            FOREIGN KEY ("conversation_id") REFERENCES "channel_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- 5. 渠道卡片锚点映射表
CREATE TABLE IF NOT EXISTS "channel_session_anchors" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "channel_type" TEXT NOT NULL,
    "external_message_id" TEXT NOT NULL,
    "external_chat_id" TEXT NOT NULL,
    "anchor_type" TEXT NOT NULL,
    "conversation_id" TEXT,
    "channel_message_id" TEXT,
    "kb_id" TEXT,
    "doc_id" TEXT,
    "source_url" TEXT,
    "payload_meta" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_session_anchors_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "channel_session_anchors_channel_type_external_message_id_key" ON "channel_session_anchors"("channel_type", "external_message_id");
CREATE INDEX IF NOT EXISTS "channel_session_anchors_user_id_channel_type_external_chat_id_idx" ON "channel_session_anchors"("user_id", "channel_type", "external_chat_id");
CREATE INDEX IF NOT EXISTS "channel_session_anchors_conversation_id_idx" ON "channel_session_anchors"("conversation_id");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'channel_session_anchors_user_id_fkey') THEN
        ALTER TABLE "channel_session_anchors"
            ADD CONSTRAINT "channel_session_anchors_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'channel_session_anchors_conversation_id_fkey') THEN
        ALTER TABLE "channel_session_anchors"
            ADD CONSTRAINT "channel_session_anchors_conversation_id_fkey"
            FOREIGN KEY ("conversation_id") REFERENCES "channel_conversations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;
