-- 确认入库意图与防重身份记录及文档人工修订计数迁移（工单 23 / ADR-0107）
-- 注意：knowledge_deposit_intents 不建指向知识库、文档或 FAQ 的级联外键，
-- 防止撤销或硬删后丢失操作身份并避免重放请求复活已撤销资产。

ALTER TABLE "documents"
  ADD COLUMN IF NOT EXISTS "edit_revision" INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS "knowledge_deposit_intents" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "knowledge_base_id" TEXT NOT NULL,
  "asset_kind" TEXT NOT NULL,
  "operation_key" TEXT NOT NULL,
  "source_session_id" TEXT,
  "source_message_id" TEXT,
  "source_artifact_id" TEXT,
  "source_artifact_version" INTEGER,
  "source_delivery_state" TEXT NOT NULL DEFAULT 'complete',
  "completeness_confirmed" BOOLEAN NOT NULL DEFAULT false,
  "save_mode" TEXT NOT NULL DEFAULT 'default',
  "content_hash" TEXT NOT NULL,
  "provenance_snapshot" JSONB,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "verification_status" TEXT NOT NULL DEFAULT 'pending_verification',
  "verification_reason" TEXT,
  "verification_epoch" INTEGER NOT NULL DEFAULT 0,
  "lease_token" TEXT,
  "lease_expires_at" TIMESTAMP(3),
  "target_faq_id" TEXT,
  "target_document_id" TEXT,
  "initial_version" INTEGER NOT NULL DEFAULT 1,
  "initial_edit_revision" INTEGER NOT NULL DEFAULT 1,
  "last_error" TEXT,
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "knowledge_deposit_intents_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "kdi_user_kb_kind_op_key"
  ON "knowledge_deposit_intents"("user_id", "knowledge_base_id", "asset_kind", "operation_key");

CREATE INDEX IF NOT EXISTS "kdi_user_kb_kind_src_msg_idx"
  ON "knowledge_deposit_intents"("user_id", "knowledge_base_id", "asset_kind", "source_message_id");

CREATE INDEX IF NOT EXISTS "kdi_user_kb_kind_src_art_idx"
  ON "knowledge_deposit_intents"("user_id", "knowledge_base_id", "asset_kind", "source_artifact_id", "source_artifact_version");

CREATE INDEX IF NOT EXISTS "kdi_target_faq_idx"
  ON "knowledge_deposit_intents"("target_faq_id");

CREATE INDEX IF NOT EXISTS "kdi_target_doc_idx"
  ON "knowledge_deposit_intents"("target_document_id");
