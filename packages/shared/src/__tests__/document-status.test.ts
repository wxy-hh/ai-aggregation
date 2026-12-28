/**
 * 文档生命周期与投递状态契约测试 (ADR-0053, C7 / ADR-0108)
 *
 * 验证四态与五态投递阶段的运行时清单、边界守卫、派生规则、可检索判定与中文标签映射。
 */
import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_STATUSES,
  DOCUMENT_DELIVERY_STAGES,
  isDocumentStatus,
  isDocumentDeliveryStage,
  deriveDocumentDeliveryStage,
  isDocumentSearchable,
  isDocumentInFlightStage,
  formatDocumentDeliveryLabel,
  DOCUMENT_VERSION_STATUSES,
  isDocumentVersionStatus,
  formatDocumentVersionSummary,
} from '../document-status';

describe('document-status 文档生命周期状态契约', () => {
  it('四态清单与状态机一致', () => {
    expect(DOCUMENT_STATUSES).toEqual(['pending', 'processing', 'ready', 'failed']);
  });

  it('守卫接受四个合法状态', () => {
    for (const status of DOCUMENT_STATUSES) {
      expect(isDocumentStatus(status), status).toBe(true);
    }
  });

  it('守卫拒绝非四态值，不做模糊匹配', () => {
    for (const value of ['archived', 'READY', '', 'pending ', null, undefined, 1, {}]) {
      expect(isDocumentStatus(value), String(value)).toBe(false);
    }
  });

  it('五态投递阶段清单与守卫校验', () => {
    expect(DOCUMENT_DELIVERY_STAGES).toEqual([
      'received',
      'queued',
      'processing',
      'ready',
      'failed',
    ]);
    for (const stage of DOCUMENT_DELIVERY_STAGES) {
      expect(isDocumentDeliveryStage(stage), stage).toBe(true);
    }
    for (const value of ['pending', 'QUEUED', '', 'received ', null, undefined, 1, {}]) {
      expect(isDocumentDeliveryStage(value), String(value)).toBe(false);
    }
  });

  it('deriveDocumentDeliveryStage 优先采用有效投递意图阶段，缺失时按四态兼容派生', () => {
    expect(deriveDocumentDeliveryStage('pending', 'queued')).toBe('queued');
    expect(deriveDocumentDeliveryStage('pending', 'received')).toBe('received');
    expect(deriveDocumentDeliveryStage('processing', 'queued')).toBe('queued');
    expect(deriveDocumentDeliveryStage('pending', 'ready')).toBe('ready');
    expect(deriveDocumentDeliveryStage('pending', 'failed')).toBe('failed');
    expect(deriveDocumentDeliveryStage('pending', 'invalid_stage')).toBe('received');
    expect(deriveDocumentDeliveryStage('pending')).toBe('received');
    expect(deriveDocumentDeliveryStage('processing')).toBe('processing');
    expect(deriveDocumentDeliveryStage('ready')).toBe('ready');
    expect(deriveDocumentDeliveryStage('failed')).toBe('failed');
    expect(deriveDocumentDeliveryStage('unknown')).toBe('received');
  });

  it('isDocumentSearchable 仅在 ready 阶段返回 true', () => {
    expect(isDocumentSearchable('ready')).toBe(true);
    expect(isDocumentSearchable('received')).toBe(false);
    expect(isDocumentSearchable('queued')).toBe(false);
    expect(isDocumentSearchable('processing')).toBe(false);
    expect(isDocumentSearchable('failed')).toBe(false);
  });

  it('isDocumentInFlightStage 准确识别非终态在途阶段', () => {
    expect(isDocumentInFlightStage('received')).toBe(true);
    expect(isDocumentInFlightStage('queued')).toBe(true);
    expect(isDocumentInFlightStage('processing')).toBe(true);
    expect(isDocumentInFlightStage('ready')).toBe(false);
    expect(isDocumentInFlightStage('failed')).toBe(false);
  });

  it('formatDocumentDeliveryLabel 返回符合规格的简体中文标签与重试/修复提示', () => {
    expect(formatDocumentDeliveryLabel('received')).toBe('已接收，等待投递');
    expect(formatDocumentDeliveryLabel('queued')).toBe('已排队');
    expect(formatDocumentDeliveryLabel('processing')).toBe('处理中');
    expect(formatDocumentDeliveryLabel('ready')).toBe('已可检索');
    expect(formatDocumentDeliveryLabel('failed')).toBe('处理失败');
    expect(
      formatDocumentDeliveryLabel('queued', {
        attemptCount: 1,
        maxAttempts: 3,
        nextRetryAt: '2026-12-28T12:00:00.000Z',
      })
    ).toBe('等待重试');
    expect(
      formatDocumentDeliveryLabel('failed', {
        isFatal: true,
      })
    ).toBe('文件异常，请修复');
  });

  it('文档版本状态五态清单与守卫校验', () => {
    expect(DOCUMENT_VERSION_STATUSES).toEqual([
      'pending',
      'processing',
      'ready',
      'failed',
      'superseded',
    ]);
    for (const status of DOCUMENT_VERSION_STATUSES) {
      expect(isDocumentVersionStatus(status), status).toBe(true);
    }
    for (const value of ['queued', 'received', 'READY', '', null, undefined, 1]) {
      expect(isDocumentVersionStatus(value), String(value)).toBe(false);
    }
  });

  it('formatDocumentVersionSummary 清晰区分首次构建、单版本就绪与新版处理中/失败', () => {
    expect(
      formatDocumentVersionSummary({
        latestVersion: 1,
        servingVersion: null,
        deliveryStage: 'received',
      })
    ).toBe('最新提交 v1（已接收，等待投递）');

    expect(
      formatDocumentVersionSummary({
        latestVersion: 2,
        servingVersion: 2,
        deliveryStage: 'ready',
      })
    ).toBe('当前检索 v2');

    expect(
      formatDocumentVersionSummary({
        latestVersion: 2,
        servingVersion: 1,
        deliveryStage: 'processing',
      })
    ).toBe('当前检索 v1 · 最新提交 v2（处理中）');

    expect(
      formatDocumentVersionSummary({
        latestVersion: 2,
        servingVersion: 1,
        deliveryStage: 'failed',
      })
    ).toBe('当前检索 v1 · 最新提交 v2（处理失败）');

    expect(
      formatDocumentVersionSummary({
        latestVersion: 2,
        servingVersion: 1,
        deliveryStage: 'failed',
        isFatal: true,
      })
    ).toBe('当前检索 v1 · 最新提交 v2（文件异常，请修复）');
  });
});
