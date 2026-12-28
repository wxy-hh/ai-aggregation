/**
 * RAG 双版本切换放量与安全回退策略测试 (rag-cutover-policy.test.ts · 工单 14 / ADR-0108)
 */
import { describe, expect, it } from 'vitest';
import {
  RAG_CUTOVER_MODE_ENV_KEY,
  resolveRagCutoverMode,
  isVersionSwitchPublishAllowed,
  isDispatchRecoveryAllowed,
  describeCutoverPauseReason,
} from '../rag-cutover-policy';

describe('RAG 双版本切换放量与安全回退策略', () => {
  it('未配置或空字符串时默认放行 (enabled)', () => {
    expect(resolveRagCutoverMode({})).toBe('enabled');
    expect(resolveRagCutoverMode({ [RAG_CUTOVER_MODE_ENV_KEY]: '' })).toBe('enabled');
    expect(resolveRagCutoverMode({ [RAG_CUTOVER_MODE_ENV_KEY]: '   ' })).toBe('enabled');
    expect(isVersionSwitchPublishAllowed({})).toBe(true);
    expect(isDispatchRecoveryAllowed({})).toBe(true);
    expect(describeCutoverPauseReason('enabled')).toBeNull();
  });

  it('显式配置 paused 或 rollback 时暂停新版本切换发布与新补发', () => {
    expect(resolveRagCutoverMode({ [RAG_CUTOVER_MODE_ENV_KEY]: 'paused' })).toBe('paused');
    expect(resolveRagCutoverMode({ [RAG_CUTOVER_MODE_ENV_KEY]: ' PAUSED ' })).toBe('paused');
    expect(isVersionSwitchPublishAllowed({ [RAG_CUTOVER_MODE_ENV_KEY]: 'paused' })).toBe(false);
    expect(isDispatchRecoveryAllowed({ [RAG_CUTOVER_MODE_ENV_KEY]: 'paused' })).toBe(false);

    expect(resolveRagCutoverMode({ [RAG_CUTOVER_MODE_ENV_KEY]: 'rollback' })).toBe('rollback');
    expect(resolveRagCutoverMode({ [RAG_CUTOVER_MODE_ENV_KEY]: 'Rollback' })).toBe('rollback');
    expect(isVersionSwitchPublishAllowed({ [RAG_CUTOVER_MODE_ENV_KEY]: 'rollback' })).toBe(false);
    expect(isDispatchRecoveryAllowed({ [RAG_CUTOVER_MODE_ENV_KEY]: 'rollback' })).toBe(false);
  });

  it('非法非空配置值安全回退为 paused，避免误放量', () => {
    expect(resolveRagCutoverMode({ [RAG_CUTOVER_MODE_ENV_KEY]: 'unknown_mode' })).toBe('paused');
    expect(isVersionSwitchPublishAllowed({ [RAG_CUTOVER_MODE_ENV_KEY]: 'invalid' })).toBe(false);
    expect(isDispatchRecoveryAllowed({ [RAG_CUTOVER_MODE_ENV_KEY]: 'invalid' })).toBe(false);
  });

  it('暂停与回退原因文案为中文且明确说明保护项持续生效', () => {
    const pausedReason = describeCutoverPauseReason('paused');
    expect(pausedReason).toBeTruthy();
    expect(pausedReason).toContain('暂停');
    expect(pausedReason).toContain('删除保护');
    expect(pausedReason).toContain('权限校验');
    expect(pausedReason).toContain('对象安全回收');
    expect(pausedReason).toContain('已结算结果');
    expect(pausedReason).toContain('人工编辑');

    const rollbackReason = describeCutoverPauseReason('rollback');
    expect(rollbackReason).toBeTruthy();
    expect(rollbackReason).toContain('回退');
    expect(rollbackReason).toContain('有效版本');
    expect(rollbackReason).toContain('删除保护');
    expect(rollbackReason).toContain('人工编辑');
  });
});
