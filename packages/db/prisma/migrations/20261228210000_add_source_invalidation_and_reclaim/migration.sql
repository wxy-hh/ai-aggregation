-- 删除失效标记、来源依赖与安全存储回收迁移（工单 05 / ADR-0106 / ADR-0108）
-- 注意：以下三张表均不建指向 knowledge_bases / documents 的级联外键，
-- 确保整库物理删除后回收清单、删除墓碑与依赖失效标记依然完整留存。

-- 1. 创建对象存储异步安全回收任务表
CREATE TABLE IF NOT EXISTS "storage_reclaim_tasks" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "knowledge_base_id" TEXT,
    "document_id" TEXT,
    "document_version" INTEGER,
    "storage_key" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "next_retry_at" TIMESTAMP(3),
    "last_error" TEXT,
    "reclaimed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "storage_reclaim_tasks_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "storage_reclaim_tasks_status_next_retry_at_idx"
  ON "storage_reclaim_tasks"("status", "next_retry_at");

CREATE INDEX IF NOT EXISTS "storage_reclaim_tasks_user_id_storage_key_idx"
  ON "storage_reclaim_tasks"("user_id", "storage_key");

CREATE INDEX IF NOT EXISTS "storage_reclaim_tasks_document_id_idx"
  ON "storage_reclaim_tasks"("document_id");

-- 2. 创建知识来源删除墓碑表
CREATE TABLE IF NOT EXISTS "knowledge_source_tombstones" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "knowledge_base_id" TEXT,
    "document_id" TEXT,
    "last_serving_version" INTEGER,
    "reason" TEXT NOT NULL DEFAULT 'deleted',
    "deleted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_source_tombstones_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_source_tombstones_user_id_source_type_source_id_key"
  ON "knowledge_source_tombstones"("user_id", "source_type", "source_id");

CREATE INDEX IF NOT EXISTS "knowledge_source_tombstones_user_id_knowledge_base_id_idx"
  ON "knowledge_source_tombstones"("user_id", "knowledge_base_id");

CREATE INDEX IF NOT EXISTS "knowledge_source_tombstones_user_id_document_id_idx"
  ON "knowledge_source_tombstones"("user_id", "document_id");

-- 3. 创建知识来源依赖关系表
CREATE TABLE IF NOT EXISTS "knowledge_source_dependencies" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "consumer_type" TEXT NOT NULL,
    "consumer_id" TEXT NOT NULL,
    "consumer_knowledge_base_id" TEXT,
    "source_knowledge_base_id" TEXT,
    "source_document_id" TEXT,
    "source_document_version" INTEGER,
    "source_faq_id" TEXT,
    "parent_consumer_type" TEXT,
    "parent_consumer_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "invalidation_reason" TEXT,
    "invalidated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_source_dependencies_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ksd_user_consumer_idx"
  ON "knowledge_source_dependencies"("user_id", "consumer_type", "consumer_id");

CREATE INDEX IF NOT EXISTS "ksd_user_src_kb_idx"
  ON "knowledge_source_dependencies"("user_id", "source_knowledge_base_id");

CREATE INDEX IF NOT EXISTS "ksd_user_src_doc_idx"
  ON "knowledge_source_dependencies"("user_id", "source_document_id");

CREATE INDEX IF NOT EXISTS "ksd_user_src_faq_idx"
  ON "knowledge_source_dependencies"("user_id", "source_faq_id");

CREATE INDEX IF NOT EXISTS "ksd_user_parent_consumer_idx"
  ON "knowledge_source_dependencies"("user_id", "parent_consumer_type", "parent_consumer_id");

CREATE INDEX IF NOT EXISTS "ksd_user_consumer_kb_idx"
  ON "knowledge_source_dependencies"("user_id", "consumer_knowledge_base_id");
