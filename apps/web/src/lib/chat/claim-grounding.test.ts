import { describe, expect, it } from 'vitest';
import type { CitationAnchor } from '@repo/shared';
import {
  decomposeAnswerClaims,
  verifyAnswerClaimGrounding,
  type VisibleEvidenceEntry,
} from './claim-grounding';

function makeAnchor(overrides: Partial<CitationAnchor> = {}): CitationAnchor {
  return {
    knowledgeBaseId: 'kb-1',
    documentId: 'doc-1',
    documentName: '售后与差旅制度.md',
    documentVersion: 2,
    pageNumber: 1,
    headingPath: '1. 总则',
    chunkIndex: 0,
    ...overrides,
  };
}

function makeEvidence(overrides: Partial<VisibleEvidenceEntry> = {}): VisibleEvidenceEntry {
  return {
    citationIndex: 1,
    documentId: 'doc-1',
    documentName: '售后与差旅制度.md',
    documentVersion: 2,
    content: '差旅住宿标准为每晚 500 元。',
    ...overrides,
  };
}

describe('decomposeAnswerClaims', () => {
  it('能够拆分多条结论并提取角标、数值单位、代码赋值、否定词与适用范围', () => {
    const answer = [
      '2026年面向正式员工的上海站点差旅住宿标准为每晚 500 元 [^1]。',
      '系统配置必须保持 MAX_RETRY = 3 且 timeout: 30 [^2]。',
      '试用期员工不可退款 [^3]。',
    ].join('\n');

    const claims = decomposeAnswerClaims(answer);

    expect(claims).toHaveLength(3);
    expect(claims[0]?.citationIndices).toEqual([1]);
    expect(claims[0]?.numericUnits.some((n) => n.value === '500' && n.unit === '元')).toBe(true);
    expect(claims[0]?.scopes.years).toContain('2026');
    expect(claims[0]?.scopes.audiences.some((a) => a.includes('正式员工'))).toBe(true);
    expect(claims[0]?.scopes.locations.some((l) => l.includes('上海'))).toBe(true);

    expect(claims[1]?.citationIndices).toEqual([2]);
    expect(claims[1]?.codeAssignments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'MAX_RETRY', value: '3' }),
        expect.objectContaining({ key: 'timeout', value: '30' }),
      ])
    );

    expect(claims[2]?.citationIndices).toEqual([3]);
    expect(claims[2]?.negationTerms.length).toBeGreaterThan(0);
  });
});

describe('verifyAnswerClaimGrounding', () => {
  it('全部结论均有当轮同版可见证据支持时标为已核验，并正确计算去重角标支持率', () => {
    const answer = '住宿标准为每晚 500 元 [^1]。餐补每天 100 元 [^2]。住宿上限仍以 500 元为准 [^1]。';
    const visibleEvidenceMap: Record<number, VisibleEvidenceEntry> = {
      1: makeEvidence({
        citationIndex: 1,
        content: '差旅住宿标准为每晚 500 元，住宿上限以 500 元为准。',
      }),
      2: makeEvidence({
        citationIndex: 2,
        documentId: 'doc-2',
        documentName: '餐补制度.md',
        documentVersion: 1,
        content: '员工餐补每天 100 元。',
      }),
    };
    const citations: Record<number, CitationAnchor> = {
      1: makeAnchor(),
      2: makeAnchor({ documentId: 'doc-2', documentName: '餐补制度.md', documentVersion: 1 }),
    };

    const summary = verifyAnswerClaimGrounding({
      answerText: answer,
      visibleEvidenceMap,
      citations,
    });

    expect(summary.status).toBe('verified');
    expect(summary.hasHardError).toBe(false);
    expect(summary.supportedClaimCount).toBe(3);
    expect(summary.unsupportedClaimCount).toBe(0);
    // 去重后只有 [^1] 和 [^2] 两个唯一角标，全部核验通过
    expect(summary.uniqueCitedCount).toBe(2);
    expect(summary.verifiedCitationIndices).toEqual([1, 2]);
    expect(summary.unverifiedCitationIndices).toEqual([]);
    expect(summary.supportedCitationRate).toBe(1);
  });

  it('无角标回答的去重角标支持率严格返回 null，绝不用无角标回答抬高支持率', () => {
    const summary = verifyAnswerClaimGrounding({
      answerText: '公司通常允许提前申请调休。',
      visibleEvidenceMap: {},
      citations: {},
    });

    expect(summary.uniqueCitedCount).toBe(0);
    expect(summary.supportedCitationRate).toBeNull();
    expect(summary.status).not.toBe('verified');
  });

  it('精确拦截非法角标、未入上下文候选与跨版引用', () => {
    const summary = verifyAnswerClaimGrounding({
      answerText: '住宿标准为每晚 500 元 [^9]。餐补每天 100 元 [^1]。',
      visibleEvidenceMap: {
        1: makeEvidence({
          citationIndex: 1,
          documentVersion: 3,
          content: '员工餐补每天 100 元。',
        }),
      },
      citations: {
        1: makeAnchor({ documentVersion: 2 }),
      },
    });

    expect(summary.status).toBe('unverified');
    expect(summary.hasHardError).toBe(true);
    expect(summary.supportedClaimCount).toBe(0);
    expect(summary.unsupportedClaimCount).toBe(2);
    expect(summary.failureReasons).toContain('invalid_or_missing_citation');
    expect(summary.failureReasons).toContain('version_mismatch');
    expect(summary.verifiedCitationIndices).toEqual([]);
    expect(summary.supportedCitationRate).toBe(0);
  });

  it('精确拦截角标互换（citation_swapped）并指出实际匹配的角标编号', () => {
    const summary = verifyAnswerClaimGrounding({
      answerText: '差旅住宿标准为每晚 500 元 [^2]。员工餐补为每天 100 元 [^1]。',
      visibleEvidenceMap: {
        1: makeEvidence({
          citationIndex: 1,
          content: '差旅住宿标准为每晚 500 元。',
        }),
        2: makeEvidence({
          citationIndex: 2,
          documentId: 'doc-2',
          documentVersion: 1,
          content: '员工餐补为每天 100 元。',
        }),
      },
      citations: {
        1: makeAnchor(),
        2: makeAnchor({ documentId: 'doc-2', documentVersion: 1 }),
      },
    });

    expect(summary.status).toBe('unverified');
    expect(summary.hasHardError).toBe(true);
    expect(summary.supportedClaimCount).toBe(0);
    expect(summary.unsupportedClaims[0]?.reasons).toContain('citation_swapped');
    expect(summary.unsupportedClaims[0]?.swappedWithIndices).toContain(1);
    expect(summary.unsupportedClaims[1]?.reasons).toContain('citation_swapped');
    expect(summary.unsupportedClaims[1]?.swappedWithIndices).toContain(2);
  });

  it('精确拦截肯定/否定极性反转（原文不可退，回答可全额退）', () => {
    const summary = verifyAnswerClaimGrounding({
      answerText: '特价票购买后可全额退款 [^1]。',
      visibleEvidenceMap: {
        1: makeEvidence({
          citationIndex: 1,
          content: '特价票购买后不可退款。',
        }),
      },
      citations: { 1: makeAnchor() },
    });

    expect(summary.status).toBe('unverified');
    expect(summary.hasHardError).toBe(true);
    expect(summary.unsupportedClaims[0]?.reasons).toContain('negation_contradiction');
    expect(summary.verifiedCitationIndices).toEqual([]);
  });

  it('精确拦截数值、单位与代码赋值不符（7天 vs 15天、500元 vs 500美元、MAX_RETRY 3 vs 5）', () => {
    const summary = verifyAnswerClaimGrounding({
      answerText: [
        '商品支持 15 天无理由退货 [^1]。',
        '住宿报销上限为 500 美元 [^2]。',
        '重试参数配置为 MAX_RETRY = 5 [^3]。',
      ].join('\n'),
      visibleEvidenceMap: {
        1: makeEvidence({
          citationIndex: 1,
          content: '商品支持 7 天无理由退货。',
        }),
        2: makeEvidence({
          citationIndex: 2,
          documentId: 'doc-2',
          documentVersion: 1,
          content: '住宿报销上限为 500 元。',
        }),
        3: makeEvidence({
          citationIndex: 3,
          documentId: 'doc-3',
          documentVersion: 1,
          content: '系统重试参数配置为 MAX_RETRY = 3。',
        }),
      },
      citations: {
        1: makeAnchor(),
        2: makeAnchor({ documentId: 'doc-2', documentVersion: 1 }),
        3: makeAnchor({ documentId: 'doc-3', documentVersion: 1 }),
      },
    });

    expect(summary.status).toBe('unverified');
    expect(summary.hasHardError).toBe(true);
    expect(summary.unsupportedClaimCount).toBe(3);
    for (const item of summary.unsupportedClaims) {
      expect(item.reasons).toContain('numeric_or_unit_mismatch');
    }
  });

  it('明确条件、适用对象、年份或地点不符时即使文本高相似度也拒判已核验', () => {
    const summary = verifyAnswerClaimGrounding({
      answerText: '2026年面向正式员工的上海站点差旅住宿标准为每晚 500 元 [^1]。',
      visibleEvidenceMap: {
        1: makeEvidence({
          citationIndex: 1,
          content: '2025年面向实习生的北京站点差旅住宿标准为每晚 500 元。',
        }),
      },
      citations: { 1: makeAnchor() },
      explicitConditions: [
        { key: 'year', value: 2026 },
        { key: 'location', value: '上海' },
      ],
    });

    expect(summary.status).toBe('unverified');
    expect(summary.hasHardError).toBe(true);
    expect(summary.unsupportedClaims[0]?.reasons).toContain('condition_or_scope_mismatch');
  });

  it('多来源综合回答中保留有据结论、单列无据额外断言与缺失子问题', () => {
    const summary = verifyAnswerClaimGrounding({
      answerText: [
        '差旅住宿标准为每晚 500 元 [^1]。',
        '此外员工每年还可领取 2000 元健身补贴。',
      ].join('\n'),
      visibleEvidenceMap: {
        1: makeEvidence({
          citationIndex: 1,
          content: '差旅住宿标准为每晚 500 元。',
        }),
      },
      citations: { 1: makeAnchor() },
      requiredSubQuestions: ['住宿标准', '手续费比例'],
    });

    expect(summary.status).toBe('partial');
    expect(summary.supportedClaimCount).toBe(1);
    expect(summary.unsupportedClaimCount).toBe(1);
    expect(summary.unsupportedClaims[0]?.reasons).toContain('unsupported_extra_claim');
    expect(summary.missingSubQuestions).toEqual(['手续费比例']);
    expect(summary.verifiedCitationIndices).toEqual([1]);
    expect(summary.supportedCitationRate).toBe(1);
  });

  it('对同义但无角标或挂载角标完全无关的断言标为 unsupported_extra_claim', () => {
    const summary = verifyAnswerClaimGrounding({
      answerText: '公司免费提供往返机场专车接送服务 [^1]。',
      visibleEvidenceMap: {
        1: makeEvidence({
          citationIndex: 1,
          content: '差旅住宿标准为每晚 500 元。',
        }),
      },
      citations: { 1: makeAnchor() },
    });

    expect(summary.status).toBe('unverified');
    expect(summary.unsupportedClaims[0]?.reasons).toContain('unsupported_extra_claim');
  });

  it('忽略零号非法角标 [^0]，不将其计入有效引用列表', () => {
    const summary = verifyAnswerClaimGrounding({
      answerText: '差旅住宿标准为每晚 500 元 [^0]。',
      visibleEvidenceMap: {
        0: makeEvidence({
          citationIndex: 0,
          content: '差旅住宿标准为每晚 500 元。',
        }),
      },
      citations: {},
    });

    expect(summary.uniqueCitedCount).toBe(0);
    expect(summary.supportedCitationRate).toBeNull();
    expect(summary.status).toBe('unverified');
  });

  it('区分 2025年（归入年份范围）与 2025元（作为金额严格比对数值）', () => {
    const summary = verifyAnswerClaimGrounding({
      answerText: '2025年住宿补贴为 2025元 [^1]。',
      visibleEvidenceMap: {
        1: makeEvidence({
          citationIndex: 1,
          content: '2025年住宿补贴为 1000元。',
        }),
      },
      citations: { 1: makeAnchor() },
    });

    expect(summary.status).toBe('unverified');
    expect(summary.hasHardError).toBe(true);
    expect(summary.unsupportedClaims[0]?.reasons).toContain('numeric_or_unit_mismatch');
    expect(summary.unsupportedClaims[0]?.reasons).not.toContain('condition_or_scope_mismatch');
  });
});
