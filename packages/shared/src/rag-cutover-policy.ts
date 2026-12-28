/**
 * RAG 双版本切换放量与安全回退策略 (rag-cutover-policy.ts · 工单 14 / ADR-0108)
 *
 * 暂停或回退模式仅停止新版本切换发布与新补发，绝不关闭：
 * - 删除保护与来源失效判定
 * - 归属与权限校验
 * - 对象安全回收
 * - 已结算计费结果
 * - 人工编辑与用户自定义元数据保护
 */

export type RagCutoverMode = 'enabled' | 'paused' | 'rollback';

export const RAG_CUTOVER_MODE_ENV_KEY = 'RAG_DUAL_VERSION_CUTOVER_MODE';

/**
 * 解析当前 RAG 双版本切换放量模式。
 * 未配置或为空字符串时默认放行 ('enabled')；
 * 非法非空配置值按安全优先原则回退为 'paused'，避免误放量。
 */
export function resolveRagCutoverMode(
  env: Record<string, string | undefined> = process.env
): RagCutoverMode {
  const raw = env[RAG_CUTOVER_MODE_ENV_KEY];
  if (raw === undefined || raw.trim() === '') {
    return 'enabled';
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'enabled' || normalized === 'paused' || normalized === 'rollback') {
    return normalized;
  }
  return 'paused';
}

/**
 * 判断是否允许将已存在服务版本的文档切换发布到新版本。
 */
export function isVersionSwitchPublishAllowed(
  env: Record<string, string | undefined> = process.env
): boolean {
  return resolveRagCutoverMode(env) === 'enabled';
}

/**
 * 判断是否允许调度器扫描并补发待处理的文档索引投递意图。
 */
export function isDispatchRecoveryAllowed(
  env: Record<string, string | undefined> = process.env
): boolean {
  return resolveRagCutoverMode(env) === 'enabled';
}

/**
 * 返回暂停或回退状态的中文说明；正常放行时返回 null。
 */
export function describeCutoverPauseReason(mode: RagCutoverMode): string | null {
  if (mode === 'enabled') {
    return null;
  }
  if (mode === 'rollback') {
    return '已进入新版本切换回退模式，新版本发布与自动补发已暂停；继续服务获授权的现有有效版本，删除保护、权限校验、对象安全回收、已结算结果与人工编辑保护保持生效。';
  }
  return '新版本切换发布与自动补发已暂停；现有有效版本、删除保护、权限校验、对象安全回收、已结算结果与人工编辑保护保持生效。';
}
