-- 文档双版本模型迁移（ADR-0108：分离最新提交版本与当前检索版本）

-- 1. documents 表新增当前检索版本相关列（向后兼容，可空/默认值）
ALTER TABLE "documents"
  ADD COLUMN IF NOT EXISTS "serving_version" INTEGER,
  ADD COLUMN IF NOT EXISTS "serving_storage_key" TEXT,
  ADD COLUMN IF NOT EXISTS "serving_chunk_count" INTEGER NOT NULL DEFAULT 0;

-- 2. 创建 document_versions 版本记录表
CREATE TABLE IF NOT EXISTS "document_versions" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "knowledge_base_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "storage_key" TEXT NOT NULL,
    "derived_content_key" TEXT,
    "content_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "chunk_count" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_versions_pkey" PRIMARY KEY ("id")
);

-- 3. 创建唯一约束与查询索引
CREATE UNIQUE INDEX IF NOT EXISTS "document_versions_document_id_version_key"
  ON "document_versions"("document_id", "version");

CREATE INDEX IF NOT EXISTS "document_versions_document_id_status_idx"
  ON "document_versions"("document_id", "status");

CREATE INDEX IF NOT EXISTS "document_versions_user_id_idx"
  ON "document_versions"("user_id");

-- 4. 添加级联删除外键，关联文档主表（幂等）
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'document_versions_document_id_fkey'
  ) THEN
    ALTER TABLE "document_versions"
      ADD CONSTRAINT "document_versions_document_id_fkey"
      FOREIGN KEY ("document_id") REFERENCES "documents"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 5. 幂等回填存量已就绪文档的当前检索版本字段
UPDATE "documents"
SET
  "serving_version" = "version",
  "serving_storage_key" = "storage_key",
  "serving_chunk_count" = "chunk_count"
WHERE "status" = 'ready'
  AND "serving_version" IS NULL;

-- 6. 幂等向 document_versions 插入存量就绪文档对应的版本记录
INSERT INTO "document_versions" (
  "id",
  "document_id",
  "knowledge_base_id",
  "user_id",
  "version",
  "storage_key",
  "content_hash",
  "status",
  "chunk_count",
  "error_message",
  "published_at",
  "created_at",
  "updated_at"
)
SELECT
  'docv_' || md5(d."id" || ':' || d."version"::text),
  d."id",
  d."knowledge_base_id",
  d."user_id",
  d."version",
  d."storage_key",
  d."content_hash",
  'ready',
  d."chunk_count",
  NULL,
  COALESCE(d."updated_at", d."created_at"),
  d."created_at",
  d."updated_at"
FROM "documents" d
WHERE d."status" = 'ready'
ON CONFLICT ("document_id", "version") DO NOTHING;
