-- 创建文档索引投递意图表（ADR-0108：文件受理与投递恢复）
CREATE TABLE "document_dispatch_intents" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "knowledge_base_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "document_version" INTEGER NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'web_file',
    "request_id" TEXT,
    "content_hash" TEXT NOT NULL,
    "delivery_stage" TEXT NOT NULL DEFAULT 'received',
    "lease_token" TEXT,
    "lease_expires_at" TIMESTAMP(3),
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "next_retry_at" TIMESTAMP(3),
    "last_error" TEXT,
    "is_fatal" BOOLEAN NOT NULL DEFAULT false,
    "dispatched_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_dispatch_intents_pkey" PRIMARY KEY ("id")
);

-- 创建唯一约束与查询索引
CREATE UNIQUE INDEX "document_dispatch_intents_document_id_document_version_key" ON "document_dispatch_intents"("document_id", "document_version");

CREATE UNIQUE INDEX "document_dispatch_intents_user_id_knowledge_base_id_channel_key" ON "document_dispatch_intents"("user_id", "knowledge_base_id", "channel", "request_id");

CREATE INDEX "document_dispatch_intents_delivery_stage_next_retry_at_idx" ON "document_dispatch_intents"("delivery_stage", "next_retry_at");

CREATE INDEX "document_dispatch_intents_document_id_idx" ON "document_dispatch_intents"("document_id");

CREATE INDEX "document_dispatch_intents_user_id_idx" ON "document_dispatch_intents"("user_id");

-- 添加级联删除外键，关联文档主表
ALTER TABLE "document_dispatch_intents" ADD CONSTRAINT "document_dispatch_intents_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
