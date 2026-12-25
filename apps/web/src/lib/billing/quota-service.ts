/**
 * 配额服务 shim — 实现位于 @repo/db，此处 re-export 保持路径不变（仅保留命理使用的配额能力）。
 */
export {
  reserveAiQuota,
  reserveAiQuotaBatch,
  useExistingAiQuota,
  settleAiQuota,
  releaseAiQuota,
  getAvailableQuota,
} from '@repo/db';
export type { ReserveAiQuotaInput } from '@repo/db';
