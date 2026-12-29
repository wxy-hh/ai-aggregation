'use client';

import React, { useState, useMemo } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { summarizeCitedDocuments, type CitationAnchor } from '@repo/shared';
import { extractCitationIndices, formatCitationAnchorText } from '@/lib/rag/citation';
import type { ClaimGroundingSummary } from '@/lib/chat/claim-grounding';

export interface CitationReferenceCardProps {
  /** 1-based 编号映射的引用锚点字典 */
  citations: Record<number, CitationAnchor>;
  /** 可选回答正文：传入后仅统计正文中实际映射到的有效文档引用（排除未用候选、FAQ 与记忆） */
  answerText?: string;
  /** 可选逐项结论与角标核验摘要（工单 22） */
  claimGrounding?: ClaimGroundingSummary;
  /** 点击任意引用条目打开抽屉回调 */
  onSelectCitation?: (anchor: CitationAnchor) => void;
  className?: string;
}

/**
 * AI 消息底部的参考来源折叠卡片组件 (CitationReferenceCard)
 * 契约：ADR-0025 / 工单 10（首层显示实际引用文档篇数及版本号）
 *       工单 22（逐项核验结论与角标；证据不足时绝不显示「已核验」标识）
 */
export function CitationReferenceCard({
  citations,
  answerText,
  claimGrounding,
  onSelectCitation,
  className,
}: CitationReferenceCardProps) {
  const [expanded, setExpanded] = useState(false);

  // 统计实际引用到的有效文档篇数与版本清单
  const citedStats = useMemo(() => {
    return summarizeCitedDocuments(citations, answerText);
  }, [citations, answerText]);

  // 提取可展开展示的有效文档引用条目列表
  const citationList = useMemo(() => {
    const usedSet =
      answerText !== undefined ? new Set(extractCitationIndices(answerText)) : null;

    return Object.entries(citations)
      .map(([key, anchor]) => ({
        index: Number(key),
        anchor,
      }))
      .filter(
        (item) =>
          Number.isInteger(item.index) &&
          item.index > 0 &&
          Boolean(item.anchor) &&
          item.anchor.locatorStatus !== 'unverifiable' &&
          Boolean(item.anchor.documentId?.trim()) &&
          Number.isInteger(item.anchor.documentVersion) &&
          item.anchor.documentVersion > 0 &&
          (usedSet === null || usedSet.has(item.index))
      )
      .sort((a, b) => a.index - b.index);
  }, [citations, answerText]);

  // 严格守卫：只有全部有据、无硬错误、无未支持项且无缺失子问题时才可展示「已核验」
  const isFullyVerified = Boolean(
    claimGrounding &&
      claimGrounding.status === 'verified' &&
      !claimGrounding.hasHardError &&
      claimGrounding.unsupportedClaimCount === 0 &&
      claimGrounding.missingSubQuestions.length === 0 &&
      claimGrounding.verifiedCitationIndices.length > 0
  );

  const hasGroundingIssue = Boolean(
    claimGrounding &&
      (claimGrounding.hasHardError ||
        claimGrounding.unsupportedClaimCount > 0 ||
        claimGrounding.missingSubQuestions.length > 0 ||
        claimGrounding.status === 'unverified' ||
        claimGrounding.status === 'partial')
  );

  const verifiedCitationSet = useMemo(
    () => new Set(claimGrounding?.verifiedCitationIndices ?? []),
    [claimGrounding]
  );

  const unverifiedCitationSet = useMemo(
    () => new Set(claimGrounding?.unverifiedCitationIndices ?? []),
    [claimGrounding]
  );

  if (citationList.length === 0 && !claimGrounding) {
    return null;
  }

  // 无有效引用且无核验异常时维持原有隐藏行为
  if (citationList.length === 0 && claimGrounding && !hasGroundingIssue && !isFullyVerified) {
    return null;
  }

  const versionSummary = citedStats.documents
    .map((doc) => `《${doc.documentName}》(v${doc.documentVersion})`)
    .join('、');

  const ratePercent =
    claimGrounding && claimGrounding.supportedCitationRate !== null
      ? Math.round(claimGrounding.supportedCitationRate * 100)
      : null;

  return (
    <div
      data-testid="citation-reference-card"
      className={cn(
        'mt-3.5 pt-2 text-xs select-none border-t border-border/60',
        className
      )}
    >
      {/* 折叠/展开控制按钮（触控热区 >= 44px，移动端可自然换行，不依赖 hover） */}
      <button
        type="button"
        data-testid="citation-reference-card-toggle"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-muted-foreground hover:bg-muted/70 hover:text-foreground transition-colors"
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 flex-1">
          <BookOpen className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="font-medium text-foreground">
            {citationList.length > 0
              ? `实际引用 ${citedStats.documentCount} 篇文档`
              : '引用与结论核对'}
          </span>
          {citationList.length > 0 && (
            <span className="text-[11px] text-muted-foreground break-all tabular-nums">
              · {citationList.length} 处引用{versionSummary ? ` · ${versionSummary}` : ''}
            </span>
          )}
          {isFullyVerified && (
            <span
              data-testid="claim-grounding-verified-badge"
              className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-accent px-2 py-0.5 text-[11px] font-medium text-primary"
            >
              <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>已核验</span>
            </span>
          )}
          {hasGroundingIssue && (
            <span
              data-testid="claim-grounding-warning-badge"
              className="inline-flex items-center gap-1 rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive"
            >
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>
                {claimGrounding?.status === 'partial' ? '存在未支持项' : '核验未通过'}
              </span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 text-[11px] text-muted-foreground shrink-0">
          <span>{expanded ? '收起' : '展开'}</span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </div>
      </button>

      {/* 首层醒目告警：存在硬错误、未支持结论或缺失子问题时直接可见，不依赖展开或 hover */}
      {hasGroundingIssue && claimGrounding && (
        <div
          data-testid="claim-grounding-warning"
          className="mt-1.5 flex flex-col gap-1 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive break-words"
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-medium">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{claimGrounding.summaryText}</span>
          </div>
          {claimGrounding.missingSubQuestions.length > 0 && (
            <div className="text-[11px] text-foreground">
              缺失子问题：{claimGrounding.missingSubQuestions.join('、')}
            </div>
          )}
        </div>
      )}

      {/* 展开后的条目列表与逐项结论核对详情 */}
      {expanded && (
        <div className="mt-2 space-y-2 pl-1 pr-1 pb-1 animate-in fade-in-0 duration-fast">
          {citationList.length > 0 && (
            <div className="space-y-1.5">
              {citationList.map(({ index, anchor }) => {
                const anchorDesc = formatCitationAnchorText(anchor);
                const isCiteVerified = isFullyVerified || (
                  claimGrounding?.status === 'partial' &&
                  verifiedCitationSet.has(index) &&
                  !unverifiedCitationSet.has(index)
                );
                const isCiteUnverified = Boolean(claimGrounding && unverifiedCitationSet.has(index));
                return (
                  <button
                    key={`cite-ref-row-${index}`}
                    type="button"
                    data-testid={`citation-ref-item-${index}`}
                    onClick={() => onSelectCitation?.(anchor)}
                    className="group flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/40 px-3 py-2 text-left hover:border-primary/40 hover:bg-accent/50 transition-colors cursor-pointer"
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <span className="inline-flex items-center justify-center font-mono text-[11px] font-semibold text-primary bg-accent px-1.5 py-0.5 rounded-md shrink-0 mt-0.5 tabular-nums">
                        [^{index}]
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground group-hover:text-primary text-xs">
                          <span className="truncate">《{anchor.documentName}》</span>
                          <span className="text-[10px] text-muted-foreground font-mono tabular-nums">
                            v{anchor.documentVersion}
                          </span>
                          {isCiteVerified && (
                            <span className="rounded-full border border-primary/30 bg-accent px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              有据
                            </span>
                          )}
                          {isCiteUnverified && (
                            <span className="rounded-full border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                              未核实
                            </span>
                          )}
                        </div>
                        <div className="break-words text-[11px] text-muted-foreground mt-0.5">
                          {anchorDesc}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 text-[11px] text-muted-foreground group-hover:text-primary shrink-0">
                      <span className="hidden sm:inline">查看原文</span>
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {claimGrounding && (
            <div
              data-testid="claim-grounding-panel"
              className="space-y-2 rounded-xl border border-border bg-muted/40 p-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="font-medium text-foreground">逐项结论核对明细</span>
                <span className="tabular-nums">
                  {ratePercent !== null
                    ? `角标支持率 ${ratePercent}%（${claimGrounding.verifiedCitationIndices.length}/${claimGrounding.uniqueCitedCount}）`
                    : '角标支持率：不适用（无角标）'}
                </span>
              </div>

              {claimGrounding.supportedClaims.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-foreground tabular-nums">
                    有据结论（{claimGrounding.supportedClaims.length}）
                  </div>
                  {claimGrounding.supportedClaims.map((item) => (
                    <div
                      key={item.claim.id}
                      className="rounded-lg border border-border/70 bg-background px-2.5 py-1.5 text-[11px] text-foreground break-words"
                    >
                      {item.claim.text}
                    </div>
                  ))}
                </div>
              )}

              {claimGrounding.unsupportedClaims.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-destructive tabular-nums">
                    未支持或存在异常的结论（{claimGrounding.unsupportedClaims.length}）
                  </div>
                  {claimGrounding.unsupportedClaims.map((item) => (
                    <div
                      key={item.claim.id}
                      className="space-y-1 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] break-words"
                    >
                      <div className="text-foreground">{item.claim.text}</div>
                      <div className="font-medium text-destructive">
                        原因：{item.reasonLabels.join('；')}
                      </div>
                      {item.details && item.details.length > 0 && (
                        <div className="text-muted-foreground">{item.details.join('；')}</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
