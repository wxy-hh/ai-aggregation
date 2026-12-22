-- AlterTable: 为用户 Webhook 工具新增请求体模板、平台加签与自定义关键词字段（T1 / ADR-0100）
ALTER TABLE "user_webhook_tools" ADD COLUMN IF NOT EXISTS "bodyTemplate" TEXT;
ALTER TABLE "user_webhook_tools" ADD COLUMN IF NOT EXISTS "signingMode" TEXT;
ALTER TABLE "user_webhook_tools" ADD COLUMN IF NOT EXISTS "signingSecretEnc" TEXT;
ALTER TABLE "user_webhook_tools" ADD COLUMN IF NOT EXISTS "requiredKeyword" TEXT;
