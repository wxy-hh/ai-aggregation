import React from 'react';
import { describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CitationAnchor } from '@repo/shared';
import { CitationReferenceCard } from './citation-reference-card';
import { verifyAnswerClaimGrounding } from '@/lib/chat/claim-grounding';

const BASE_ANCHOR: CitationAnchor = {
  knowledgeBaseId: 'kb-1',
  documentId: 'doc-1',
  documentName: '差旅制度.md',
  documentVersion: 2,
  pageNumber: 1,
  headingPath: '1. 住宿标准',
  chunkIndex: 0,
};

describe('CitationReferenceCard 逐项核验展示', () => {
  it('全部结论有据且无硬错误时展示已核验标识与去重角标支持率', async () => {
    const user = userEvent.setup();
    const answerText = '差旅住宿标准为每晚 500 元 [^1]。';
    const claimGrounding = verifyAnswerClaimGrounding({
      answerText,
      visibleEvidenceMap: {
        1: {
          citationIndex: 1,
          documentId: 'doc-1',
          documentName: '差旅制度.md',
          documentVersion: 2,
          content: '差旅住宿标准为每晚 500 元。',
        },
      },
      citations: { 1: BASE_ANCHOR },
    });

    render(
      <CitationReferenceCard
        citations={{ 1: BASE_ANCHOR }}
        answerText={answerText}
        claimGrounding={claimGrounding}
      />
    );

    expect(screen.getByTestId('claim-grounding-verified-badge')).toHaveTextContent('已核验');
    const toggle = screen.getByTestId('citation-reference-card-toggle');
    expect(toggle.className).toContain('min-h-[44px]');
    await user.click(toggle);

    expect(screen.getByTestId('claim-grounding-panel')).toBeInTheDocument();
    expect(screen.getByText(/角标支持率/)).toHaveTextContent('100%');
    expect(screen.getByText(/差旅住宿标准为每晚 500 元/)).toBeInTheDocument();
  });

  it('存在未支持、角标互换、数值或条件不符时展示明确告警且绝不显示已核验标识', async () => {
    const user = userEvent.setup();
    const answerText = '特价票可全额退款 [^1]。商品支持 15 天退货 [^2]。';
    const citations: Record<number, CitationAnchor> = {
      1: BASE_ANCHOR,
      2: {
        ...BASE_ANCHOR,
        documentId: 'doc-2',
        documentName: '退货政策.md',
        documentVersion: 1,
      },
    };
    const claimGrounding = verifyAnswerClaimGrounding({
      answerText,
      visibleEvidenceMap: {
        1: {
          citationIndex: 1,
          documentId: 'doc-1',
          documentVersion: 2,
          content: '特价票不可退款。',
        },
        2: {
          citationIndex: 2,
          documentId: 'doc-2',
          documentVersion: 1,
          content: '商品支持 7 天退货。',
        },
      },
      citations,
    });

    render(
      <CitationReferenceCard
        citations={citations}
        answerText={answerText}
        claimGrounding={claimGrounding}
      />
    );

    expect(screen.queryByTestId('claim-grounding-verified-badge')).not.toBeInTheDocument();
    expect(screen.queryByText('已核验')).not.toBeInTheDocument();
    expect(screen.getByTestId('claim-grounding-warning')).toBeInTheDocument();

    await user.click(screen.getByTestId('citation-reference-card-toggle'));
    expect(screen.getByText(/否定极性/)).toBeInTheDocument();
    expect(screen.getByText(/数值或单位不符/)).toBeInTheDocument();
  });

  it('证据不足且无有效角标时仍然渲染告警，绝不显示已核验标识', () => {
    const claimGrounding = verifyAnswerClaimGrounding({
      answerText: '公司提供每年 15 天额外带薪假期。',
      visibleEvidenceMap: {},
      citations: {},
      requiredSubQuestions: ['审批流程'],
    });

    render(
      <CitationReferenceCard
        citations={{}}
        answerText="公司提供每年 15 天额外带薪假期。"
        claimGrounding={claimGrounding}
      />
    );

    expect(screen.queryByTestId('claim-grounding-verified-badge')).not.toBeInTheDocument();
    expect(screen.queryByText('已核验')).not.toBeInTheDocument();
    expect(screen.getByTestId('claim-grounding-warning')).toBeInTheDocument();
    expect(screen.getByText(/缺失子问题/)).toBeInTheDocument();
  });
});
