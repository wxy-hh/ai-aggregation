/**
 * Webhook 凭证对称加密件兼容出口
 *
 * 实现已下沉至 `@repo/shared/server`（供 Web 与 Worker 共用）；
 * 本文件保留薄重导出以保持既有导入路径与测试接缝稳定。
 */

export {
  resolveWebhookSecretKey,
  encryptWebhookSecret,
  decryptWebhookSecret,
  encryptChannelSecret,
  decryptChannelSecret,
} from '@repo/shared/server';
