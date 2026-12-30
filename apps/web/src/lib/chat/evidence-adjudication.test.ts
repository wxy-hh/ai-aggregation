/**
 * 证据冲突裁决与核验纯函数测试（工单 18 / ADR-0105）
 */

import { describe, expect, it } from 'vitest';
import type { FaqEligibilityCandidate, RetrievedChunk } from '@repo/shared';
import {
  adjudicateFaqCandidates,
  adjudicateFaqWithChunks,
} from './evidence-adjudication';

function makeFaq(overrides: Partial<FaqEligibilityCandidate> = {}): FaqEligibilityCandidate {
  return {
    faqId: 'faq-1',
    knowledgeBaseId: 'kb-1',
    question: '差旅报销标准是多少？',
    answer: '每人每天 500 元。',
    matchedQuestionText: '差旅报销标准是多少？',
    similarity: 0.96,
    isIndependent: false,
    sourceDocumentId: 'doc-1',
    sourceDocumentVersion: 1,
    sourceMetadataSnapshot: null,
    ...overrides,
  };
}

function makeChunk(overrides: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    chunkId: 'chunk-1',
    documentId: 'doc-1',
    documentName: '差旅制度',
    documentVersion: 1,
    content: '公司差旅报销标准为每人每天 500 元。',
    contentSegmented: '公司 差旅 报销 标准 每人 每天 500 元',
    score: 0.9,
    denseRank: 1,
    lexicalRank: 1,
    citationAnchor: {
      knowledgeBaseId: 'kb-1',
      documentId: 'doc-1',
      documentName: '差旅制度',
      documentVersion: 1,
      chunkIndex: 0,
      pageNumber: 1,
      headingPath: null,
    },
    ...overrides,
  };
}

describe('adjudicateFaqCandidates 同题冲突标准问答裁决', () => {
  it('按明确取代/废止关系裁决胜出者（未指定旧年份时）', () => {
    const oldFaq = makeFaq({
      faqId: 'faq-old',
      question: '2025年差旅补贴是多少？',
      answer: '2025年差旅补贴为每人每天 400 元。',
      similarity: 0.99,
      sourceMetadataSnapshot: { metadata: { year: 2025 } },
    });
    const newFaq = makeFaq({
      faqId: 'faq-new',
      question: '新版差旅补贴是多少？',
      answer: '自2026年起，差旅补贴为每人每天 600 元，取代原 2025 年规定。',
      similarity: 0.92,
      sourceMetadataSnapshot: { metadata: { year: 2026 } },
    });

    const verdict = adjudicateFaqCandidates('差旅补贴是多少？', [oldFaq, newFaq]);
    expect(verdict.status).toBe('resolved');
    if (verdict.status === 'resolved') {
      expect(verdict.winner.faqId).toBe('faq-new');
      expect(verdict.conflictSummary.status).toBe('resolved');
      expect(verdict.conflictSummary.kind).toBe('faq_vs_faq');
      expect(verdict.conflictSummary.reason).toContain('取代');
    }
  });

  it('提问明确适用对象或年份时精确匹配唯一胜出者', () => {
    const enterpriseFaq = makeFaq({
      faqId: 'faq-ent',
      question: '企业客户退款时效是多久？',
      answer: '企业客户退款 7 个工作日到账。',
      similarity: 0.91,
    });
    const personalFaq = makeFaq({
      faqId: 'faq-per',
      question: '个人客户退款时效是多久？',
      answer: '个人客户退款 1 个工作日到账。',
      similarity: 0.98,
    });

    const verdict = adjudicateFaqCandidates('企业客户退款几天到账？', [personalFaq, enterpriseFaq]);
    expect(verdict.status).toBe('resolved');
    if (verdict.status === 'resolved') {
      expect(verdict.winner.faqId).toBe('faq-ent');
      expect(verdict.conflictSummary.reason).toContain('适用对象');
    }
  });

  it('无法按对象/时间/取代关系消解时返回 unresolved_conflict，严禁以相似度高低裁决', () => {
    const highSim = makeFaq({
      faqId: 'faq-a',
      knowledgeBaseId: 'kb-a',
      question: '远程办公补贴是多少？',
      answer: '每月 300 元。',
      similarity: 0.99,
    });
    const lowSim = makeFaq({
      faqId: 'faq-b',
      knowledgeBaseId: 'kb-b',
      question: '远程办公补贴怎么发？',
      answer: '每月 500 元。',
      similarity: 0.93,
    });

    const verdict = adjudicateFaqCandidates('远程办公补贴是多少？', [highSim, lowSim]);
    expect(verdict.status).toBe('unresolved_conflict');
    if (verdict.status === 'unresolved_conflict') {
      expect(verdict.conflictSummary.status).toBe('unresolved');
      expect(verdict.conflictSummary.kind).toBe('faq_vs_faq');
      expect(verdict.conflictSummary.candidates).toHaveLength(2);
      expect(verdict.conflictSummary.followUpQuestions.length).toBeGreaterThan(0);
    }
  });
});

describe('adjudicateFaqWithChunks 标准问答与正文核对裁决', () => {
  it('正文零命中返回 consistent_no_chunks', () => {
    const res = adjudicateFaqWithChunks('差旅报销标准是多少？', makeFaq(), []);
    expect(res.status).toBe('consistent_no_chunks');
  });

  it('同源同版本且数值与事实一致时返回 consistent_corroborated', () => {
    const res = adjudicateFaqWithChunks(
      '差旅报销标准是多少？',
      makeFaq(),
      [makeChunk()]
    );
    expect(res.status).toBe('consistent_corroborated');
  });

  it('正文明文宣告取代/废止 FAQ 旧规时返回 resolved_by_document', () => {
    const res = adjudicateFaqWithChunks(
      '差旅报销标准是多少？',
      makeFaq({ answer: '每人每天 500 元。' }),
      [
        makeChunk({
          documentId: 'doc-2',
          documentVersion: 2,
          documentName: '2026 新版差旅制度',
          content: '自2026年1月起，差旅标准调整为每人每天 650 元，以新版为准，原规定废止。',
        }),
      ]
    );
    expect(res.status).toBe('resolved_by_document');
    if (res.status === 'resolved_by_document') {
      expect(res.conflictSummary.status).toBe('resolved');
      expect(res.conflictSummary.kind).toBe('faq_vs_doc');
    }
  });

  it('FAQ 与有效正文数值矛盾且无取代关系时返回 unresolved_conflict', () => {
    const res = adjudicateFaqWithChunks(
      '差旅报销标准是多少？',
      makeFaq({ answer: '每人每天 500 元。' }),
      [
        makeChunk({
          documentId: 'doc-2',
          documentVersion: 1,
          documentName: '行政报销细则',
          content: '差旅报销标准为每人每天 300 元。',
        }),
      ]
    );
    expect(res.status).toBe('unresolved_conflict');
    if (res.status === 'unresolved_conflict') {
      expect(res.conflictSummary.status).toBe('unresolved');
      expect(res.conflictSummary.kind).toBe('faq_vs_doc');
      expect(res.conflictSummary.candidates).toHaveLength(2);
      expect(res.conflictSummary.followUpQuestions.length).toBeGreaterThan(0);
    }
  });

  it('边界处理：非普通对象 snapshot（数组）、正好 100 字答案不截断、年份边界 1999/2000/2099/2100', () => {
    const exact100 = '甲'.repeat(100);
    const faqA = makeFaq({
      faqId: 'faq-arr',
      question: '1999年与2100年补贴？',
      answer: `${exact100}`,
      sourceMetadataSnapshot: ['not-a-plain-object'] as unknown as Record<string, unknown>,
    });
    const faqB = makeFaq({
      faqId: 'faq-b',
      question: '补贴标准？',
      answer: '每月 500 元。',
      sourceMetadataSnapshot: null,
    });
    const unresolved = adjudicateFaqCandidates('2000年补贴是多少？', [faqA, faqB]);
    expect(unresolved.status).toBe('unresolved_conflict');
    if (unresolved.status === 'unresolved_conflict') {
      const summaryA = unresolved.conflictSummary.candidates.find((c) => c.faqId === 'faq-arr')?.summary;
      expect(summaryA).toBe(exact100);
      expect(summaryA?.endsWith('…')).toBe(false);
    }

    // 2000 年与 2099 年在有效范围内可参与按年份精确裁决
    const faq2000 = makeFaq({
      faqId: 'faq-2000',
      question: '2000年报销标准是多少？',
      answer: '每人每天 200 元。',
    });
    const faq2099 = makeFaq({
      faqId: 'faq-2099',
      question: '2099年报销标准是多少？',
      answer: '每人每天 900 元。',
    });
    const by2000 = adjudicateFaqCandidates('2000年报销标准是多少？', [faq2000, faq2099]);
    expect(by2000.status).toBe('resolved');
    if (by2000.status === 'resolved') {
      expect(by2000.winner.faqId).toBe('faq-2000');
    }
    const by2099 = adjudicateFaqCandidates('2099年报销标准是多少？', [faq2000, faq2099]);
    expect(by2099.status).toBe('resolved');
    if (by2099.status === 'resolved') {
      expect(by2099.winner.faqId).toBe('faq-2099');
    }

    // 1999 与 2000 对比时，仅 2000 属于 [2000, 2099]，故查询 2000 必须唯一命中 faq-2000；查询 1999 不得命中 faq-1999
    const faq1999 = makeFaq({
      faqId: 'faq-1999',
      question: '1999年报销标准是多少？',
      answer: '每人每天 100 元。',
    });
    const outOfRange = adjudicateFaqCandidates('1999年报销标准是多少？', [faq1999, faq2000]);
    expect(outOfRange.status).toBe('unresolved_conflict');

    // nestedMeta.year=0 不得被 || 回退为 snapshot.year=2025（faqZeroYear 年份为 0，与 2025 不同，故 faq-2025-meta 胜出）
    const faqZeroYear = makeFaq({
      faqId: 'faq-zero',
      question: '补贴标准？',
      answer: '每人每天 300 元。',
      sourceMetadataSnapshot: { year: 2025, metadata: { year: 0 } },
    });
    const faq2025Meta = makeFaq({
      faqId: 'faq-2025-meta',
      question: '补贴标准？',
      answer: '每人每天 450 元。',
      sourceMetadataSnapshot: { metadata: { year: 2025 } },
    });
    const byMeta = adjudicateFaqCandidates('2025年补贴标准是多少？', [faqZeroYear, faq2025Meta]);
    expect(byMeta.status).toBe('resolved');
    if (byMeta.status === 'resolved') {
      expect(byMeta.winner.faqId).toBe('faq-2025-meta');
    }

    // 浮点年份 2025.5 不得被纳入年份集合，与 faq-2025-meta 对比仍为 unresolved_conflict
    const faqFloatYear = makeFaq({
      faqId: 'faq-float',
      question: '补贴标准？',
      answer: '每人每天 350 元。',
      sourceMetadataSnapshot: { year: 2025.5 },
    });
    const withFloat = adjudicateFaqCandidates('2025年补贴标准是多少？', [faqFloatYear, faq2025Meta]);
    expect(withFloat.status).toBe('unresolved_conflict');

    // 字符串年份 '2025' 正确解析参与裁决；范围外字符串 '1999' 被忽略
    const faqStr2025 = makeFaq({
      faqId: 'faq-str-2025',
      question: '补贴标准？',
      answer: '每人每天 520 元。',
      sourceMetadataSnapshot: { year: '2025' },
    });
    const faqStr2024 = makeFaq({
      faqId: 'faq-str-2024',
      question: '补贴标准？',
      answer: '每人每天 410 元。',
      sourceMetadataSnapshot: { year: '2024' },
    });
    const byStr = adjudicateFaqCandidates('2025年补贴标准是多少？', [faqStr2024, faqStr2025]);
    expect(byStr.status).toBe('resolved');
    if (byStr.status === 'resolved') {
      expect(byStr.winner.faqId).toBe('faq-str-2025');
    }

    const faqStr1999 = makeFaq({
      faqId: 'faq-str-1999',
      question: '补贴标准？',
      answer: '每人每天 120 元。',
      sourceMetadataSnapshot: { year: '1999' },
    });
    const outStr = adjudicateFaqCandidates('1999年补贴标准是多少？', [faqStr1999, faqStr2025]);
    expect(outStr.status).toBe('unresolved_conflict');

    // nestedMeta.audience 为空串时不得被 || 回退为顶层 snapshot.audience='企业客户'
    const faqEmptyNestedAudience = makeFaq({
      faqId: 'faq-empty-nested-aud',
      question: '退款时效是多久？',
      answer: '7 个工作日到账。',
      sourceMetadataSnapshot: { metadata: { audience: '' }, audience: '企业客户' },
    });
    const faqPersonal = makeFaq({
      faqId: 'faq-per-only',
      question: '个人客户退款时效是多久？',
      answer: '1 个工作日到账。',
    });
    const audConflict = adjudicateFaqCandidates('企业客户退款几天到账？', [
      faqEmptyNestedAudience,
      faqPersonal,
    ]);
    expect(audConflict.status).toBe('unresolved_conflict');
  });
});
