-- 移除与 @unique 重复的 token 索引，新增过期时间索引加速清理任务，并为 User.email 补齐唯一约束
DROP INDEX IF EXISTS "refresh_tokens_token_idx";
CREATE INDEX IF NOT EXISTS "refresh_tokens_expiresAt_idx" ON "refresh_tokens"("expiresAt");

-- 1. 建唯一索引前将历史空字符串或纯空白邮箱规范化为 NULL（PostgreSQL UNIQUE 索引允许多个 NULL）
UPDATE "users"
SET "email" = NULL
WHERE "email" IS NOT NULL AND BTRIM("email") = '';

-- 2. 前置检测历史重复非空邮箱：若存在重复则立即中止迁移并给出排查指引，避免静默覆盖用户数据
DO $$
DECLARE
  dup_email_groups INTEGER;
  dup_user_rows INTEGER;
BEGIN
  SELECT COUNT(*), COALESCE(SUM(cnt), 0)
  INTO dup_email_groups, dup_user_rows
  FROM (
    SELECT "email", COUNT(*) AS cnt
    FROM "users"
    WHERE "email" IS NOT NULL
    GROUP BY "email"
    HAVING COUNT(*) > 1
  ) AS duplicates;

  IF dup_email_groups > 0 THEN
    RAISE EXCEPTION
      '迁移中止：users 表存在 % 组重复非空 email（涉及 % 条记录），请先人工核查并清理后再执行 migrate deploy（排查 SQL：SELECT email, COUNT(*) FROM users WHERE email IS NOT NULL GROUP BY email HAVING COUNT(*) > 1;）',
      dup_email_groups,
      dup_user_rows;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "users_email_key" ON "users"("email");
