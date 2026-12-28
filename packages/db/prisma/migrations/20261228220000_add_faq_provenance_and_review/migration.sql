-- 标准问答来源归属、复核状态与人工修订迁移（工单 07 / ADR-0106）
-- 注意：严禁复用 enabled 表示来源复核资格；存量条目默认为 approved + is_independent = true。

ALTER TABLE "knowledge_faqs"
  ADD COLUMN IF NOT EXISTS "review_status" TEXT NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS "review_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "source_knowledge_base_id" TEXT,
  ADD COLUMN IF NOT EXISTS "source_document_id" TEXT,
  ADD COLUMN IF NOT EXISTS "source_document_version" INTEGER,
  ADD COLUMN IF NOT EXISTS "source_content_hash" TEXT,
  ADD COLUMN IF NOT EXISTS "source_metadata_snapshot" JSONB,
  ADD COLUMN IF NOT EXISTS "is_independent" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "edit_revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "revalidation_epoch" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "kfaq_kb_user_eligible_idx"
  ON "knowledge_faqs"("knowledge_base_id", "user_id", "enabled", "review_status");

CREATE INDEX IF NOT EXISTS "kfaq_source_doc_idx"
  ON "knowledge_faqs"("source_document_id");
