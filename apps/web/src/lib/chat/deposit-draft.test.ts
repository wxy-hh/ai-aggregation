import { describe, expect, it } from 'vitest';
import type { Message } from '@/types/chat-message';
import {
  createDraftOperationKey,
  deriveArtifactDraftRestrictions,
  deriveMessageDraftRestrictions,
  distillFaqDraftRequestSchema,
  distillFaqDraftResponseSchema,
  extractMissingTopics,
  findMissingTopicHits,
  sanitizeNarrowedSimilarQuestions,
  validateDepositDraftBeforeConfirm,
} from './deposit-draft';

describe('deposit-draft 领域规则 (工单 24)', () => {
  describe('本地扩展 Schema', () => {
    it('distillFaqDraftRequestSchema 支持可选交付状态、缺口与缺失主题', () => {
      const parsed = distillFaqDraftRequestSchema.parse({
        userQuery: '2025 与 2026 报销标准分别是多少？',
        aiResponse: '2025 年差旅标准为 500 元/天；暂未查到 2026 年标准。',
        sourceDeliveryState: 'incomplete',
        evidenceGap: { partial: true, missingSummary: '缺少 2026 年报销标准' },
        missingTopics: ['2026 年报销标准'],
      });
      expect(parsed.sourceDeliveryState).toBe('incomplete');
      expect(parsed.evidenceGap?.partial).toBe(true);
      expect(parsed.missingTopics).toEqual(['2026 年报销标准']);
    });

    it('distillFaqDraftResponseSchema 保留降级仅对照及确认门禁字段', () => {
      const parsed = distillFaqDraftResponseSchema.parse({
        question: '报销标准是多少？',
        answer: '500 元/天。',
        similarQuestions: [],
        isFallback: true,
        fallbackReferenceOnly: true,
        referenceOriginalQuery: '请问报销标准是多少？',
        referenceOriginalAnswer: '目前查到是 500 元/天。',
        requiresCompletenessConfirmation: true,
        requiresScopeNarrowing: true,
      });
      expect(parsed.fallbackReferenceOnly).toBe(true);
      expect(parsed.similarQuestions).toEqual([]);
      expect(parsed.requiresCompletenessConfirmation).toBe(true);
      expect(parsed.requiresScopeNarrowing).toBe(true);
    });
  });

  describe('deriveMessageDraftRestrictions', () => {
    it('正常完成且无缺证的消息不受限制，同时提取最小来源约束', () => {
      const msg: Message = {
        id: 'm-ok',
        role: 'assistant',
        content: '根据协议 [^1]，报销时限为 30 天。',
        deliveryState: 'complete',
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-1',
            documentName: '财务报销制度',
            documentVersion: 3,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: '第 1 节',
          },
        },
        sourceProof: {
          messageId: 'm-ok',
          mode: 'kb_grounded',
          sources: [{ knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentVersion: 3 }],
          faqIds: ['faq-1'],
          token: 'sig_abc',
        },
      };

      const res = deriveMessageDraftRestrictions(msg);
      expect(res.isIncomplete).toBe(false);
      expect(res.hasEvidenceGap).toBe(false);
      expect(res.bothRestricted).toBe(false);
      expect(res.sourceDeliveryState).toBe('complete');
      expect(res.provenance.mode).toBe('kb_grounded');
      expect(res.provenance.sources).toEqual([
        {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-1',
          documentName: '财务报销制度',
          documentVersion: 3,
        },
      ]);
      expect(res.provenance.faqIds).toEqual(['faq-1']);
      expect(res.provenance.sourceProofToken).toBe('sig_abc');
    });

    it.each([
      { label: 'deliveryState=incomplete', patch: { deliveryState: 'incomplete' as const } },
      { label: 'deliveryState=stop_requested', patch: { deliveryState: 'stop_requested' as const } },
      { label: 'deliveryState=stopped', patch: { deliveryState: 'stopped' as const } },
      { label: 'stopped=true', patch: { stopped: true } },
      { label: 'failed=true', patch: { failed: true } },
    ])('准确识别未完成场景：$label', ({ patch }) => {
      const msg: Message = { id: 'm-inc', role: 'assistant', content: '半截回答', ...patch };
      const res = deriveMessageDraftRestrictions(msg);
      expect(res.isIncomplete).toBe(true);
      expect(res.hasEvidenceGap).toBe(false);
      expect(res.bothRestricted).toBe(false);
    });

    it.each([
      { label: 'evidenceGap.partial=true', patch: { evidenceGap: { partial: true, missingSummary: '缺少 2026 Q4 数据' } } },
      {
        label: 'overallStatus=partial_failed',
        patch: {
          retrievalResult: {
            type: 'retrieval_result' as const,
            scopeMode: 'explicit' as const,
            requestedKnowledgeBaseIds: ['kb-1', 'kb-2'],
            actualKnowledgeBases: [{ id: 'kb-1' }],
            overallStatus: 'partial_failed' as const,
            statusLabel: '部分知识库查询失败',
            perKnowledgeBase: [],
          },
        },
      },
      {
        label: 'overallStatus=empty',
        patch: {
          retrievalResult: {
            type: 'retrieval_result' as const,
            scopeMode: 'explicit' as const,
            requestedKnowledgeBaseIds: ['kb-1'],
            actualKnowledgeBases: [{ id: 'kb-1' }],
            overallStatus: 'empty' as const,
            statusLabel: '未检索到匹配证据',
            perKnowledgeBase: [],
          },
        },
      },
      {
        label: 'faqVerificationStatus=verification_incomplete',
        patch: {
          retrievalResult: {
            type: 'retrieval_result' as const,
            scopeMode: 'explicit' as const,
            requestedKnowledgeBaseIds: ['kb-1'],
            actualKnowledgeBases: [{ id: 'kb-1' }],
            overallStatus: 'ok' as const,
            statusLabel: '查询完成',
            perKnowledgeBase: [],
            faqVerificationStatus: 'verification_incomplete' as const,
            faqVerificationReason: '缺少正文佐证',
          },
        },
      },
    ])('准确识别部分有据/缺证场景：$label', ({ patch }) => {
      const msg: Message = { id: 'm-gap', role: 'assistant', content: '部分回答', deliveryState: 'complete', ...patch };
      const res = deriveMessageDraftRestrictions(msg);
      expect(res.hasEvidenceGap).toBe(true);
      expect(res.isIncomplete).toBe(false);
    });

    it('未完成与缺证并存时 bothRestricted 为 true', () => {
      const msg: Message = {
        id: 'm-both',
        role: 'assistant',
        content: '部分且中断的内容',
        deliveryState: 'stopped',
        evidenceGap: { partial: true, missingSummary: '缺少补充协议' },
      };
      const res = deriveMessageDraftRestrictions(msg);
      expect(res.isIncomplete).toBe(true);
      expect(res.hasEvidenceGap).toBe(true);
      expect(res.bothRestricted).toBe(true);
    });
  });

  describe('extractMissingTopics 与 sanitizeNarrowedSimilarQuestions', () => {
    it('从缺口摘要与未查到语句中提取缺失子问题关键词', () => {
      const topics = extractMissingTopics(
        '缺少 2026 Q4、补充协议 数据',
        '关于 2025 年预算已确认；但暂未查到违约金标准。'
      );
      expect(topics).toContain('2026 Q4');
      expect(topics).toContain('补充协议');
      expect(topics).toContain('违约金标准');
    });

    it('过滤包含缺失子问题关键词的相似问，保留安全收窄后的相似问', () => {
      const result = sanitizeNarrowedSimilarQuestions(
        [
          '2025 年报销标准是多少',
          '2026 Q4 报销预算和标准',
          '差旅补贴怎么算',
          '补充协议里怎么约定报销',
        ],
        ['2026 Q4', '补充协议']
      );
      expect(result.kept).toEqual(['2025 年报销标准是多少', '差旅补贴怎么算']);
      expect(result.removed).toEqual(['2026 Q4 报销预算和标准', '补充协议里怎么约定报销']);
      expect(findMissingTopicHits('2026 q4 预算是多少', ['2026 Q4'])).toEqual(['2026 Q4']);
    });
  });

  describe('validateDepositDraftBeforeConfirm', () => {
    it('中断回答未勾选完整性确认时阻断提交', () => {
      const res = validateDepositDraftBeforeConfirm({
        targetKbId: 'kb-1',
        question: '如何报销？',
        answer: '先提单。',
        similarQuestions: ['怎么报销'],
        isIncomplete: true,
        completenessConfirmed: false,
        hasEvidenceGap: false,
        missingTopics: [],
      });
      expect(res.valid).toBe(false);
      expect(res.fieldErrors.completeness).toBeTruthy();
      expect(res.errors.length).toBe(1);
    });

    it('部分有据时主问或任一相似问包含缺失主题则阻断提交', () => {
      const res = validateDepositDraftBeforeConfirm({
        targetKbId: 'kb-1',
        question: '2025 与 2026 Q4 报销标准是什么？',
        answer: '仅说明 2025 年为 500 元。',
        similarQuestions: ['2025 报销标准', '补充协议怎么算'],
        isIncomplete: false,
        completenessConfirmed: false,
        hasEvidenceGap: true,
        missingTopics: ['2026 Q4', '补充协议'],
      });
      expect(res.valid).toBe(false);
      expect(res.fieldErrors.question).toContain('2026 Q4');
      expect(res.fieldErrors.similarQuestions).toEqual(['补充协议怎么算']);
    });

    it('缺证与未完成并存时两项规则同时阻断', () => {
      const res = validateDepositDraftBeforeConfirm({
        targetKbId: 'kb-1',
        question: '补充协议生效时间？',
        answer: '部分正文',
        similarQuestions: ['2026 Q4 协议条款'],
        isIncomplete: true,
        completenessConfirmed: false,
        hasEvidenceGap: true,
        missingTopics: ['补充协议', '2026 Q4'],
      });
      expect(res.valid).toBe(false);
      expect(res.fieldErrors.completeness).toBeTruthy();
      expect(res.fieldErrors.question).toBeTruthy();
      expect(res.fieldErrors.similarQuestions).toEqual(['2026 Q4 协议条款']);
      expect(res.errors.length).toBeGreaterThanOrEqual(3);
    });

    it('满足全部约束时校验通过', () => {
      const res = validateDepositDraftBeforeConfirm({
        targetKbId: 'kb-1',
        question: '2025 年差旅报销标准是什么？',
        answer: '500 元/天。',
        similarQuestions: ['2025 出差补贴多少'],
        isIncomplete: true,
        completenessConfirmed: true,
        hasEvidenceGap: true,
        missingTopics: ['2026 Q4', '补充协议'],
      });
      expect(res.valid).toBe(true);
      expect(res.errors).toEqual([]);
    });
  });

  describe('createDraftOperationKey 与 deriveArtifactDraftRestrictions', () => {
    it('同源同 nonce 生成稳定防重操作键，换 nonce 得到新键', () => {
      const k1 = createDraftOperationKey('faq', 'msg_123', 'nonce_a');
      const k2 = createDraftOperationKey('faq', 'msg_123', 'nonce_a');
      const k3 = createDraftOperationKey('faq', 'msg_123', 'nonce_b');
      expect(k1).toBe(k2);
      expect(k1).not.toBe(k3);
      expect(k1.length).toBeLessThanOrEqual(128);
    });

    it('正确判定产物是否未完成', () => {
      expect(
        deriveArtifactDraftRestrictions({
          id: 'a1',
          type: 'markdown',
          title: '报告',
          content: '正文',
          status: 'complete',
        }).isIncomplete
      ).toBe(false);
      expect(
        deriveArtifactDraftRestrictions({
          id: 'a2',
          type: 'markdown',
          title: '报告',
          content: '半截',
          status: 'streaming',
        }).isIncomplete
      ).toBe(true);
      expect(
        deriveArtifactDraftRestrictions({
          id: 'a3',
          type: 'markdown',
          title: '报告',
          content: '中断',
          status: 'error',
        }).isIncomplete
      ).toBe(true);
    });
  });

  describe('来源约束去重与空消息边界', () => {
    it('空消息返回 hasBoundSources=false 且 mode=no_kb', () => {
      const res = deriveMessageDraftRestrictions(null);
      expect(res.provenance.mode).toBe('no_kb');
      expect(res.provenance.hasBoundSources).toBe(false);
      expect(res.provenance.sources).toEqual([]);
      expect(res.provenance.faqIds).toEqual([]);
    });

    it('同一来源补齐缺失的 documentName 且已有字段不被后续同键条目覆盖；documentVersion=0 与缺省不碰撞', () => {
      const msg: Message = {
        id: 'm-dedup',
        role: 'assistant',
        content: '综合答案',
        deliveryState: 'complete',
        sourceProof: {
          messageId: 'm-dedup',
          mode: 'kb_grounded',
          sources: [
            { documentId: 'doc-x', documentVersion: 0 },
            { documentId: 'doc-x' },
            { knowledgeBaseId: 'kb-1', documentId: 'doc-x', documentVersion: 2 },
          ],
          faqIds: [],
          token: 'sig_x',
        },
        citations: {
          1: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-x',
            documentName: '首份文档名',
            documentVersion: 2,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: '',
          },
          2: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-x',
            documentName: '不应覆盖的新名',
            documentVersion: 2,
            chunkIndex: 1,
            pageNumber: 1,
            headingPath: '',
          },
        },
      };

      const res = deriveMessageDraftRestrictions(msg);
      const docXNoKb = res.provenance.sources.filter((s) => s.documentId === 'doc-x' && !s.knowledgeBaseId);
      // documentVersion=0 与 undefined 各自保留，不得因 || 碰撞为一条
      expect(docXNoKb).toHaveLength(2);
      expect(docXNoKb.some((s) => s.documentVersion === 0)).toBe(true);
      expect(docXNoKb.some((s) => s.documentVersion === undefined)).toBe(true);

      const v2 = res.provenance.sources.find((s) => s.documentVersion === 2 && s.knowledgeBaseId === 'kb-1');
      expect(v2?.documentName).toBe('首份文档名');
      expect(v2?.knowledgeBaseId).toBe('kb-1');
    });

    it('citations 跳过空项与缺失 documentId，且 documentVersion<=0 归一化为 undefined', () => {
      const msg: Message = {
        id: 'm-cite-edge',
        role: 'assistant',
        content: '回答',
        deliveryState: 'complete',
        citations: {
          1: null as unknown as NonNullable<Message['citations']>[number],
          2: {
            knowledgeBaseId: 'kb-1',
            documentId: '',
            documentName: '空ID',
            documentVersion: 1,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: '',
          },
          3: {
            knowledgeBaseId: 'kb-1',
            documentId: 'doc-v0',
            documentName: '零版本',
            documentVersion: 0,
            chunkIndex: 0,
            pageNumber: 1,
            headingPath: '',
          },
        },
      };
      const res = deriveMessageDraftRestrictions(msg);
      expect(res.provenance.sources).toEqual([
        {
          knowledgeBaseId: 'kb-1',
          documentId: 'doc-v0',
          documentName: '零版本',
        },
      ]);
    });
  });
});
