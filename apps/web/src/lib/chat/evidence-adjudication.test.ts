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
});
