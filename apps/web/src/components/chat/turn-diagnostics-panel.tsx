'use client';

/**
 * 单轮检索诊断与分库补查面板（工单 18 / 工单 19 / ADR-0105 / ADR-0106）
 *
 * 设计纪律：
 * 1. 仅使用 semantic token（border-border / bg-muted / text-foreground / text-muted-foreground / text-destructive）；
 * 2. 全部可交互按钮热区 ≥ 44px，不依赖 hover 暴露操作；
 * 3. 当轮诊断快照只读展示并显式标明「当轮原始记录，新查询不会改写」；
 * 4. 补查结果单列展示，点击「基于补查结果补充回答」先弹出新用量确认弹窗（Dialog）。
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Sparkles,
  BookOpen,
} from 'lucide-react';
import type {
  ChatStreamRetrievalResultEvent,
  CitationAnchor,
  TurnRetrievalRetryRecord,
} from '@repo/shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export interface TurnDiagnosticsPanelProps {
  messageId: string;
  retrievalResult: ChatStreamRetrievalResultEvent;
  retrievalRetries?: TurnRetrievalRetryRecord[];
  hasEvidenceGap?: boolean;
  onRetryRetrieval?: (
    messageId: string,
    options?: { retryMode?: 'failed_kbs' | 'chunks_only' }
  ) => void | Promise<unknown>;
  onSupplementFromRetry?: (messageId: string, retryId: string) => void | Promise<unknown>;
  onRequestGenericAdvice?: (messageId: string) => void | Promise<unknown>;
  onOpenCitation?: (anchor: CitationAnchor) => void;
}

function formatFilterSummary(filter: Record<string, unknown> | undefined): string {
  if (!filter || Object.keys(filter).length === 0) return '无';
  return Object.entries(filter)
    .map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : String(value)}`)
    .join('，');
}

function formatRecordedTime(iso: string | undefined): string {
  if (!iso) return '未知时间';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString('zh-CN', { hour12: false });
}

export function TurnDiagnosticsPanel({
  messageId,
  retrievalResult,
  retrievalRetries,
  hasEvidenceGap = false,
  onRetryRetrieval,
  onSupplementFromRetry,
  onRequestGenericAdvice,
  onOpenCitation,
}: TurnDiagnosticsPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [pendingRetryId, setPendingRetryId] = useState<string | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);

  const hasFailedKb = useMemo(
    () =>
      retrievalResult.perKnowledgeBase.some(
        (kb) =>
          kb.status === 'all_failed' ||
          kb.status === 'partial_failed' ||
          kb.status === 'scope_invalid' ||
          Boolean(kb.chunkErrorReason)
      ),
    [retrievalResult.perKnowledgeBase]
  );

  const isVerificationIncomplete =
    retrievalResult.faqVerificationStatus === 'verification_incomplete';

  const canRetry = hasFailedKb || isVerificationIncomplete;
  const retryMode: 'failed_kbs' | 'chunks_only' = hasFailedKb ? 'failed_kbs' : 'chunks_only';
  const retryLabel = hasFailedKb ? '只补查失败库' : '重试正文查询';

  const canRequestGenericAdvice =
    !retrievalResult.genericAdviceOnly &&
    (hasEvidenceGap ||
      retrievalResult.overallStatus === 'empty' ||
      retrievalResult.overallStatus === 'all_failed' ||
      retrievalResult.overallStatus === 'partial_failed' ||
      retrievalResult.overallStatus === 'scope_invalid' ||
      retrievalResult.faqVerificationStatus === 'no_doc_corroboration' ||
      retrievalResult.faqVerificationStatus === 'verification_incomplete' ||
      retrievalResult.conflictSummary?.status === 'unresolved' ||
      Boolean(retrievalResult.cannotComplyNotice));

  const handleRetryClick = async () => {
    if (!onRetryRetrieval || isRetrying) return;
    setIsRetrying(true);
    try {
      await onRetryRetrieval(messageId, { retryMode });
    } finally {
      setIsRetrying(false);
    }
  };

  const handleConfirmSupplement = () => {
    if (!pendingRetryId) return;
    const retryId = pendingRetryId;
    setPendingRetryId(null);
    void onSupplementFromRetry?.(messageId, retryId);
  };

  return (
    <div className="mt-2 flex flex-col gap-2 break-words">
      {/* 常显操作条：全部按钮 ≥ 44px 触控热区，不依赖 hover */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="turn-diagnostics-toggle"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors active:scale-[0.98]"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span>{expanded ? '收起本轮诊断' : '展开本轮诊断'}</span>
        </button>

        {canRetry && (
          <button
            type="button"
            data-testid="retry-failed-retrieval-btn"
            disabled={isRetrying}
            onClick={() => void handleRetryClick()}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-border bg-muted/60 px-3 text-xs font-medium text-foreground transition-colors disabled:opacity-50 active:scale-[0.98]"
          >
            <RefreshCw
              className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground', isRetrying && 'animate-spin')}
              aria-hidden="true"
            />
            <span>{isRetrying ? '正在补查…' : retryLabel}</span>
          </button>
        )}

        {canRequestGenericAdvice && (
          <button
            type="button"
            data-testid="request-generic-advice-btn"
            onClick={() => void onRequestGenericAdvice?.(messageId)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors active:scale-[0.98]"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>补充通用建议</span>
          </button>
        )}
      </div>

      {/* 展开后只读展示当轮原始诊断快照 */}
      {expanded && (
        <div
          data-testid="turn-diagnostics-detail"
          className="flex flex-col gap-2.5 rounded-xl border border-border bg-muted/40 p-3 text-xs text-muted-foreground"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
            <span className="font-semibold text-foreground">当轮原始记录，新查询不会改写</span>
            <span className="tabular-nums">{formatRecordedTime(retrievalResult.recordedAt)}</span>
          </div>

          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            <div>
              范围模式：
              <span className="text-foreground">
                {retrievalResult.scopeMode === 'skipped'
                  ? '跳过检索'
                  : retrievalResult.scopeMode === 'auto'
                    ? '自动范围'
                    : '指定范围'}
              </span>
            </div>
            <div>
              诊断编号：
              <span className="tabular-nums text-foreground">
                {retrievalResult.turnDiagnosticsId ?? '未记录'}
              </span>
            </div>
          </div>

          {retrievalResult.degradationReasons && retrievalResult.degradationReasons.length > 0 && (
            <div className="text-foreground">
              全局降级原因：{retrievalResult.degradationReasons.join('；')}
            </div>
          )}

          {retrievalResult.faqFailureReason && (
            <div className="text-destructive">
              标准问答通道故障：{retrievalResult.faqFailureReason}
            </div>
          )}

          {retrievalResult.perKnowledgeBase.length > 0 ? (
            <div className="flex flex-col gap-2">
              {retrievalResult.perKnowledgeBase.map((kb) => (
                <div
                  key={kb.knowledgeBaseId}
                  className="flex flex-col gap-1 rounded-lg border border-border bg-background p-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {kb.knowledgeBaseName ?? kb.knowledgeBaseId}
                    </span>
                    <span className="tabular-nums">耗时 {kb.durationMs} ms</span>
                  </div>

                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
                    <span>向量候选 {kb.denseCandidateCount}</span>
                    <span>词法候选 {kb.lexicalCandidateCount}</span>
                    <span>返回切片 {kb.returnedChunkCount}</span>
                  </div>

                  {kb.rankingPath && (
                    <div>
                      排序路径：<span className="text-foreground">{kb.rankingPath}</span>
                    </div>
                  )}

                  <div>
                    明确筛选：<span className="text-foreground">{formatFilterSummary(kb.explicitFilterApplied)}</span>
                    {' · '}
                    推断筛选：<span className="text-foreground">{formatFilterSummary(kb.inferredFilterApplied)}</span>
                  </div>

                  {kb.relaxedInferredFilter && (
                    <div className="text-foreground">
                      条件放宽：{kb.relaxationNotice ?? '已放宽推断条件'}
                    </div>
                  )}

                  {kb.degradationReasons.length > 0 && (
                    <div className="text-foreground">
                      降级记录：{kb.degradationReasons.join('；')}
                    </div>
                  )}

                  {kb.chunkErrorReason && (
                    <div className="text-destructive">正文通道失败：{kb.chunkErrorReason}</div>
                  )}

                  {kb.faqErrorReason && (
                    <div className="text-destructive">标准问答通道失败：{kb.faqErrorReason}</div>
                  )}

                  {kb.errorReason && !kb.chunkErrorReason && !kb.faqErrorReason && (
                    <div className="text-destructive">失败原因：{kb.errorReason}</div>
                  )}

                  {kb.eligibleFaqs.length > 0 && (
                    <div>
                      合格标准问答：
                      {kb.eligibleFaqs
                        .map(
                          (f) =>
                            `「${f.question}」（相似度 ${f.similarity.toFixed(2)}${f.adopted ? '，已采用' : ''}）`
                        )
                        .join('、')}
                    </div>
                  )}

                  {kb.skippedFaqs.length > 0 && (
                    <div>
                      跳过标准问答：
                      {kb.skippedFaqs
                        .map((s) => `「${s.question}」（${s.skipReason}）`)
                        .join('、')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div>本轮无分库执行明细。</div>
          )}
        </div>
      )}

      {/* 单列补查结果区（绝不覆盖原回答或原始诊断快照） */}
      {retrievalRetries && retrievalRetries.length > 0 && (
        <div
          data-testid="retrieval-retry-list"
          className="flex flex-col gap-2"
        >
          {retrievalRetries.map((retry) => {
            const citations = Object.entries(retry.result.citations ?? {});
            const usage = retry.result.retrievalUsage;
            return (
              <div
                key={retry.retryId}
                className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    单列补查记录（{retry.retryMode === 'chunks_only' ? '仅重试正文' : '仅补查失败库'}）
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    {formatRecordedTime(retry.createdAt)}
                  </span>
                </div>

                <div className="text-muted-foreground">
                  重试库：{retry.retriedKnowledgeBaseIds.join('、')} · 状态：
                  <span className="text-foreground">{retry.result.statusLabel}</span>
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums text-muted-foreground">
                  {usage && (
                    <span>
                      补查检索用量：查 {usage.queriedKnowledgeBaseCount} 个库
                      {usage.embeddingCalls > 0 ? ` · 向量 ${usage.embeddingCalls} 次` : ''}
                      {usage.rerankCalls > 0 ? ` · 精排 ${usage.rerankCalls} 次` : ''}
                      {` · ${usage.durationMs} ms`}
                    </span>
                  )}
                  <span className="font-medium text-foreground">未自动生成 · 未重复结算</span>
                </div>

                {retry.priorEvidenceStatus === 'invalidated' && (
                  <div className="flex flex-col gap-1 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-destructive">
                    <div className="flex items-center gap-1.5 font-medium">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>原回答部分旧依据已失效或无权访问，未合并到本次补查结果</span>
                    </div>
                    {retry.invalidatedSources?.map((src, idx) => (
                      <div key={`inv-${retry.retryId}-${idx}`} className="break-words">
                        - {src.reason}
                      </div>
                    ))}
                  </div>
                )}

                {citations.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <div className="text-muted-foreground">新查得参考来源：</div>
                    <div className="flex flex-wrap gap-1.5">
                      {citations.map(([key, anchor]) => (
                        <button
                          key={`${retry.retryId}-cite-${key}`}
                          type="button"
                          onClick={() => onOpenCitation?.(anchor)}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground transition-colors active:scale-[0.98]"
                        >
                          <BookOpen className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span>
                            《{anchor.documentName}》
                            {anchor.documentVersion > 0 ? `(v${anchor.documentVersion})` : ''}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {retry.result.cannotComplyNotice && (
                  <div className="font-medium text-destructive">
                    {retry.result.cannotComplyNotice}
                  </div>
                )}

                <div>
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="supplement-answer-btn"
                    onClick={() => setPendingRetryId(retry.retryId)}
                    className="min-h-[44px] rounded-xl text-xs"
                  >
                    基于补查结果补充回答
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 补充回答前的新用量确认弹窗（防误触计费） */}
      <Dialog
        open={pendingRetryId !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRetryId(null);
        }}
      >
        <DialogContent
          data-testid="supplement-usage-confirm-dialog"
          className="max-w-sm rounded-2xl"
        >
          <DialogHeader>
            <DialogTitle>确认补充回答</DialogTitle>
            <DialogDescription>
              基于本次补查结果发起补充回答将提交一条全新生成请求，可能产生新生成用量；原回答与原费用不变。是否继续？
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPendingRetryId(null)}
              className="min-h-[44px] min-w-[44px] rounded-xl"
            >
              取消
            </Button>
            <Button
              type="button"
              onClick={handleConfirmSupplement}
              className="min-h-[44px] min-w-[44px] rounded-xl"
            >
              确认补充回答
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
