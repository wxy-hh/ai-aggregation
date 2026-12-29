/**
 * 知识闭环确认入库 Schema 契约测试（工单 23 / ADR-0107）
 */

import { describe, expect, it } from 'vitest';
import {
  DEPOSIT_SAVE_MODES,
  DEPOSIT_SOURCE_DELIVERY_STATES,
  DEPOSIT_VERIFICATION_STATUSES,
  depositArtifactSchema,
  depositFaqSchema,
  depositProvenanceSchema,
  distillFaqRequestSchema,
  distillFaqResponseSchema,
} from '../schemas/knowledge-loop';

describe('knowledge-loop 确认入库 Schema 契约', () => {
  it('导出约定的核验状态、保存模式与来源交付状态枚举常量', () => {
    expect(DEPOSIT_VERIFICATION_STATUSES).toEqual([
      'pending_verification',
      'verified',
      'verification_failed',
    ]);
    expect(DEPOSIT_SAVE_MODES).toEqual(['default', 'save_as_new']);
    expect(DEPOSIT_SOURCE_DELIVERY_STATES).toEqual([
      'complete',
      'incomplete',
      'stop_requested',
      'stopped',
    ]);
  });

  it('depositProvenanceSchema 允许合法来源快照并拒绝非法版本号', () => {
    const valid = depositProvenanceSchema.safeParse({
      sourceKnowledgeBaseId: 'kb_src_1',
      sourceDocumentId: 'doc_src_1',
      sourceDocumentVersion: 2,
      sourceContentHash: 'abc123',
      sourceMetadataSnapshot: { tags: ['报销'], metadata: { dept: '财务' } },
    });
    expect(valid.success).toBe(true);

    const invalid = depositProvenanceSchema.safeParse({
      sourceDocumentVersion: 0,
    });
    expect(invalid.success).toBe(false);
  });

  it('depositFaqSchema 兼容既有手动创建字段并支持入库防重与来源字段', () => {
    const minimal = depositFaqSchema.safeParse({
      question: '差旅住宿标准是多少？',
      answer: '一线城市每晚不超过 600 元。',
    });
    expect(minimal.success).toBe(true);
    if (minimal.success) {
      expect(minimal.data.enabled).toBe(true);
    }

    const full = depositFaqSchema.safeParse({
      question: '差旅住宿标准是多少？',
      answer: '一线城市每晚不超过 600 元。',
      similarQuestions: ['出差酒店报销上限'],
      enabled: true,
      operationKey: '  op_faq_001  ',
      saveMode: 'save_as_new',
      sourceSessionId: 'sess_1',
      sourceMessageId: 'msg_1',
      sourceDeliveryState: 'incomplete',
      completenessConfirmed: true,
      provenance: {
        sourceKnowledgeBaseId: 'kb_src',
        sourceDocumentId: 'doc_src',
        sourceDocumentVersion: 1,
      },
    });
    expect(full.success).toBe(true);
    if (full.success) {
      expect(full.data.operationKey).toBe('op_faq_001');
      expect(full.data.saveMode).toBe('save_as_new');
      expect(full.data.sourceDeliveryState).toBe('incomplete');
      expect(full.data.completenessConfirmed).toBe(true);
    }

    const badMode = depositFaqSchema.safeParse({
      question: '测试',
      answer: '测试',
      saveMode: 'overwrite',
    });
    expect(badMode.success).toBe(false);
  });

  it('depositArtifactSchema 向后兼容工单 13 字段并扩展确认入库字段', () => {
    const legacy = depositArtifactSchema.safeParse({
      artifactId: 'art_1',
      title: '竞品分析报告',
      content: '# 结论\n内容详情',
      type: 'markdown',
    });
    expect(legacy.success).toBe(true);

    const extended = depositArtifactSchema.safeParse({
      artifactId: 'art_1',
      artifactVersion: 2,
      title: '竞品分析报告',
      content: '# 结论\n内容详情',
      type: 'markdown',
      operationKey: 'op_art_001',
      saveMode: 'save_as_new',
      sourceSessionId: 'sess_1',
      sourceMessageId: 'msg_2',
      sourceDeliveryState: 'stopped',
      completenessConfirmed: true,
      provenance: {
        sourceKnowledgeBaseId: 'kb_src',
        sourceDocumentId: 'doc_src',
        sourceDocumentVersion: 3,
      },
    });
    expect(extended.success).toBe(true);
    if (extended.success) {
      expect(extended.data.operationKey).toBe('op_art_001');
      expect(extended.data.saveMode).toBe('save_as_new');
      expect(extended.data.sourceMessageId).toBe('msg_2');
      expect(extended.data.sourceDeliveryState).toBe('stopped');
      expect(extended.data.completenessConfirmed).toBe(true);
    }
  });

  it('保持 distillFaqRequestSchema 与 distillFaqResponseSchema 既有契约不变', () => {
    expect(
      distillFaqRequestSchema.safeParse({
        userQuery: '如何报销？',
        aiResponse: '进入财务系统提交单据。',
      }).success
    ).toBe(true);

    expect(
      distillFaqResponseSchema.safeParse({
        question: '如何报销？',
        answer: '进入财务系统提交单据。',
        similarQuestions: ['报销流程'],
        isFallback: false,
      }).success
    ).toBe(true);
  });
});
