/**
 * TurnDiagnosticsPanel 组件测试（工单 19 / TDD 红→绿）
 *
 * 锁定核心行为：
 * 1. 常显按钮热区 ≥ 44px：展开/收起本轮诊断、只补查失败库 / 重试正文查询、补充通用建议；
 * 2. 展开后只读展示当轮原始快照，明确标明「当轮原始记录，新查询不会改写」；
 * 3. 单列补查结果区展示重试库、独立补查用量（未自动生成、未重复结算）、invalidated 旧依据阻断警告、新引用可点击；
 * 4. 点击「基于补查结果补充回答」先弹出新用量确认弹窗：取消不触发回调、确认才调用 onSupplementFromRetry。
 */

import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ChatStreamRetrievalResultEvent, TurnRetrievalRetryRecord } from '@repo/shared';
import { TurnDiagnosticsPanel } from './turn-diagnostics-panel';

function makeRetrievalResult(
  overrides: Partial<ChatStreamRetrievalResultEvent> = {}
): ChatStreamRetrievalResultEvent {
  return {
    type: 'retrieval_result',
    turnDiagnosticsId: 'diag-orig-1',
    recordedAt: '2026-12-29T01:00:00.000Z',
    scopeMode: 'explicit',
    requestedKnowledgeBaseIds: ['kb-1', 'kb-2'],
    actualKnowledgeBases: [
      { id: 'kb-1', name: '财务库', source: 'explicit' },
      { id: 'kb-2', name: '人事库', source: 'explicit' },
    ],
    overallStatus: 'partial_failed',
    statusLabel: '部分知识库检索失败',
    perKnowledgeBase: [
      {
        knowledgeBaseId: 'kb-1',
        knowledgeBaseName: '财务库',
        status: 'ok',
        isReranked: true,
        rankingPath: 'RRF + Cross-Encoder 精排',
        degradationReasons: [],
        relaxedInferredFilter: false,
        denseCandidateCount: 6,
        lexicalCandidateCount: 4,
        returnedChunkCount: 2,
        eligibleFaqs: [
          {
            faqId: 'faq-1',
            knowledgeBaseId: 'kb-1',
            question: '报销标准？',
            similarity: 0.91,
            adopted: true,
          },
        ],
        skippedFaqs: [
          {
            faqId: 'faq-2',
            knowledgeBaseId: 'kb-1',
            question: '旧版报销？',
            skipReason: '来源版本不一致',
          },
        ],
        durationMs: 42,
      },
      {
        knowledgeBaseId: 'kb-2',
        knowledgeBaseName: '人事库',
        status: 'all_failed',
        errorReason: '连接超时',
        chunkErrorReason: '正文向量库超时',
        faqErrorReason: 'FAQ 检索超时',
        degradationReasons: ['词法通道降级'],
        relaxedInferredFilter: true,
        relaxationNotice: '已放宽推断条件',
        denseCandidateCount: 0,
        lexicalCandidateCount: 0,
        returnedChunkCount: 0,
        eligibleFaqs: [],
        skippedFaqs: [],
        durationMs: 120,
      },
    ],
    retrievalUsage: {
      embeddingCalls: 2,
      rerankCalls: 1,
      queriedKnowledgeBaseCount: 2,
      durationMs: 162,
      generationBilled: true,
    },
    ...overrides,
  };
}

function makeRetryRecord(
  overrides: Partial<TurnRetrievalRetryRecord> = {}
): TurnRetrievalRetryRecord {
  return {
    retryId: 'retry-1',
    createdAt: '2026-12-29T01:06:00.000Z',
    retriedKnowledgeBaseIds: ['kb-2'],
    retryMode: 'failed_kbs',
    priorEvidenceStatus: 'invalidated',
    invalidatedSources: [
      {
        knowledgeBaseId: 'kb-1',
        documentId: 'doc-old',
        documentVersion: 1,
        reason: '原引用文档已删除、不存在或无权访问',
      },
    ],
    autoRegenerated: false,
    result: {
      type: 'retrieval_result',
      turnDiagnosticsId: 'retry-1',
      recordedAt: '2026-12-29T01:06:00.000Z',
      scopeMode: 'explicit',
      requestedKnowledgeBaseIds: ['kb-2'],
      actualKnowledgeBases: [{ id: 'kb-2', name: '人事库', source: 'explicit' }],
      overallStatus: 'ok',
      statusLabel: '已完成检索',
      perKnowledgeBase: [],
      citations: {
        1: {
          knowledgeBaseId: 'kb-2',
          documentId: 'doc-new',
          documentName: '人事新规.md',
          documentVersion: 2,
          chunkIndex: 0,
          pageNumber: 2,
          headingPath: '考勤',
        },
      },
      retrievalUsage: {
        embeddingCalls: 1,
        rerankCalls: 0,
        queriedKnowledgeBaseCount: 1,
        durationMs: 55,
        generationBilled: false,
      },
    },
    ...overrides,
  };
}

describe('TurnDiagnosticsPanel', () => {
  it('常显按钮展开只读原始诊断快照并支持触发只补查失败库与补充通用建议', async () => {
    const onRetry = vi.fn();
    const onRequestGenericAdvice = vi.fn();

    render(
      <TurnDiagnosticsPanel
        messageId="msg-1"
        retrievalResult={makeRetrievalResult()}
        onRetryRetrieval={onRetry}
        onRequestGenericAdvice={onRequestGenericAdvice}
      />
    );

    const toggleBtn = screen.getByTestId('turn-diagnostics-toggle');
    expect(toggleBtn).toHaveTextContent('展开本轮诊断');
    expect(toggleBtn.className).toContain('min-h-[44px]');

    const retryBtn = screen.getByTestId('retry-failed-retrieval-btn');
    expect(retryBtn).toHaveTextContent('只补查失败库');
    expect(retryBtn.className).toContain('min-h-[44px]');
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(onRetry).toHaveBeenCalledWith('msg-1', { retryMode: 'failed_kbs' });
      expect(retryBtn).not.toBeDisabled();
    });

    const genericBtn = screen.getByTestId('request-generic-advice-btn');
    expect(genericBtn).toHaveTextContent('补充通用建议');
    fireEvent.click(genericBtn);
    expect(onRequestGenericAdvice).toHaveBeenCalledWith('msg-1');

    // 展开后展示不可变原始诊断快照
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveTextContent('收起本轮诊断');
    const detail = screen.getByTestId('turn-diagnostics-detail');
    expect(detail).toHaveTextContent('当轮原始记录，新查询不会改写');
    expect(detail).toHaveTextContent('RRF + Cross-Encoder 精排');
    expect(detail).toHaveTextContent('来源版本不一致');
    expect(detail).toHaveTextContent('已放宽推断条件');
    expect(detail).toHaveTextContent('正文向量库超时');
    expect(detail).toHaveTextContent('FAQ 检索超时');
  });

  it('verification_incomplete 且无其他失败库时按钮显示「重试正文查询」并传 chunks_only', async () => {
    const onRetry = vi.fn();
    render(
      <TurnDiagnosticsPanel
        messageId="msg-2"
        retrievalResult={makeRetrievalResult({
          overallStatus: 'empty',
          faqVerificationStatus: 'verification_incomplete',
          perKnowledgeBase: [
            {
              knowledgeBaseId: 'kb-1',
              status: 'ok',
              degradationReasons: [],
              relaxedInferredFilter: false,
              denseCandidateCount: 0,
              lexicalCandidateCount: 0,
              returnedChunkCount: 0,
              eligibleFaqs: [],
              skippedFaqs: [],
              durationMs: 10,
            },
          ],
        })}
        onRetryRetrieval={onRetry}
      />
    );

    const retryBtn = screen.getByTestId('retry-failed-retrieval-btn');
    expect(retryBtn).toHaveTextContent('只重试正文');
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(onRetry).toHaveBeenCalledWith('msg-2', { retryMode: 'chunks_only' });
      expect(retryBtn).not.toBeDisabled();
    });
  });

  it('genericAdviceOnly 为 true 时不显示「补充通用建议」按钮', () => {
    render(
      <TurnDiagnosticsPanel
        messageId="msg-3"
        retrievalResult={makeRetrievalResult({
          overallStatus: 'empty',
          genericAdviceOnly: true,
          perKnowledgeBase: [],
        })}
      />
    );

    expect(screen.queryByTestId('request-generic-advice-btn')).not.toBeInTheDocument();
  });

  it('单列补查记录展示 invalidated 警告与新引用，补充回答前先弹新用量确认弹窗', () => {
    const onSupplement = vi.fn();
    const onOpenCitation = vi.fn();

    render(
      <TurnDiagnosticsPanel
        messageId="msg-4"
        retrievalResult={makeRetrievalResult()}
        retrievalRetries={[makeRetryRecord()]}
        onSupplementFromRetry={onSupplement}
        onOpenCitation={onOpenCitation}
      />
    );

    const retryList = screen.getByTestId('retrieval-retry-list');
    expect(retryList).toHaveTextContent('未自动生成');
    expect(retryList).toHaveTextContent('未重复结算');
    expect(retryList).toHaveTextContent('原引用文档已删除、不存在或无权访问');
    expect(retryList).toHaveTextContent('人事新规.md');

    // 点击新补查引用触发 onOpenCitation
    fireEvent.click(screen.getByText(/人事新规\.md/));
    expect(onOpenCitation).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-new', documentVersion: 2 })
    );

    // 点击补充回答先弹出确认弹窗
    fireEvent.click(screen.getByTestId('supplement-answer-btn'));
    const dialog = screen.getByTestId('supplement-usage-confirm-dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveTextContent('新生成用量');
    expect(dialog).toHaveTextContent('原回答与原费用不变');

    // 取消不触发生成
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onSupplement).not.toHaveBeenCalled();

    // 重新打开并确认才触发生成
    fireEvent.click(screen.getByTestId('supplement-answer-btn'));
    fireEvent.click(screen.getByRole('button', { name: '确认补充回答' }));
    expect(onSupplement).toHaveBeenCalledWith('msg-4', 'retry-1');
  });

  it('格式化空/对象筛选条件、非法时间字符串；status=ok 但存在 chunkErrorReason 时仍展示「只补查失败库」', () => {
    render(
      <TurnDiagnosticsPanel
        messageId="msg-5"
        retrievalResult={makeRetrievalResult({
          recordedAt: 'not-a-valid-date',
          perKnowledgeBase: [
            {
              knowledgeBaseId: 'kb-ok-chunk-err',
              knowledgeBaseName: '部分通道异常库',
              status: 'ok',
              chunkErrorReason: '正文子通道降级',
              explicitFilterApplied: { year: { $in: [2025, 2026] }, dept: '财务' },
              inferredFilterApplied: {},
              degradationReasons: [],
              relaxedInferredFilter: false,
              denseCandidateCount: 0,
              lexicalCandidateCount: 0,
              returnedChunkCount: 0,
              eligibleFaqs: [],
              skippedFaqs: [],
              durationMs: 12,
            },
          ],
        })}
        onRetryRetrieval={vi.fn()}
      />
    );

    expect(screen.getByTestId('retry-failed-retrieval-btn')).toHaveTextContent('只重试正文');
    expect(screen.getByTestId('retry-failed-retrieval-btn')).not.toBeDisabled();
    expect(screen.queryByTestId('turn-diagnostics-detail')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('turn-diagnostics-toggle'));
    const detail = screen.getByTestId('turn-diagnostics-detail');
    expect(detail).toHaveTextContent('not-a-valid-date');
    expect(detail).toHaveTextContent('year={"$in":[2025,2026]}');
    expect(detail).toHaveTextContent('dept=财务');
    expect(detail).toHaveTextContent('无');
  });

  it('有效时间采用 24 小时制格式（不含上午/下午），且无缺口与失败时默认不显通用建议按钮', () => {
    render(
      <TurnDiagnosticsPanel
        messageId="msg-6"
        retrievalResult={makeRetrievalResult({
          overallStatus: 'ok',
          recordedAt: '2026-12-29T06:00:00.000Z',
          perKnowledgeBase: [],
        })}
        onRequestGenericAdvice={vi.fn()}
      />
    );

    expect(screen.queryByTestId('request-generic-advice-btn')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('turn-diagnostics-toggle'));
    const detail = screen.getByTestId('turn-diagnostics-detail');
    expect(detail.textContent).not.toMatch(/上午|下午/);
  });
});

describe('补查按钮通道模式与标签一致', () => {
  it('仅正文失败时按钮显示「只重试正文」并传 retryMode=chunks_only', async () => {
    const onRetry = vi.fn(async () => {});
    render(
      <TurnDiagnosticsPanel
        messageId="msg-chunk"
        retrievalResult={makeRetrievalResult({
          perKnowledgeBase: [
            {
              knowledgeBaseId: 'kb-1',
              status: 'partial_failed',
              chunkErrorReason: '正文超时',
              degradationReasons: [],
              relaxedInferredFilter: false,
              denseCandidateCount: 0,
              lexicalCandidateCount: 0,
              returnedChunkCount: 0,
              eligibleFaqs: [],
              skippedFaqs: [],
              durationMs: 30,
            },
          ],
        })}
        onRetryRetrieval={onRetry}
      />
    );
    const btn = screen.getByTestId('retry-failed-retrieval-btn');
    expect(btn).toHaveTextContent('只重试正文');
    fireEvent.click(btn);
    await waitFor(() => expect(onRetry).toHaveBeenCalledWith('msg-chunk', { retryMode: 'chunks_only' }));
  });
});
