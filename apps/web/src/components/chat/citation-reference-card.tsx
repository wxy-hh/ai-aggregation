'use client';

import React, { useState, useMemo } from 'react';
import { BookOpen, ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';
import { summarizeCitedDocuments, type CitationAnchor } from '@repo/shared';
import { extractCitationIndices, formatCitationAnchorText } from '@/lib/rag/citation';

export interface CitationReferenceCardProps {
  /** 1-based 编号映射的引用锚点字典 */
  citations: Record<number, CitationAnchor>;
  /** 可选回答正文：传入后仅统计正文中实际映射到的有效文档引用（排除未用候选、FAQ 与记忆） */
  answerText?: string;
  /** 点击任意引用条目打开抽屉回调 */
  onSelectCitation?: (anchor: CitationAnchor) => void;
  className?: string;
}

/**
 * AI 消息底部的参考来源折叠卡片组件 (CitationReferenceCard)
 * 契约：ADR-0025 / 工单 10（首层显示实际引用文档篇数及版本号）
 */
export function CitationReferenceCard({
  citations,
  answerText,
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

  if (citationList.length === 0) {
    return null;
  }

  const versionSummary = citedStats.documents
    .map((doc) => `《${doc.documentName}》(v${doc.documentVersion})`)
    .join('、');

  return (
    <div
      data-testid="citation-reference-card"
      className={cn(
        'mt-3.5 pt-2 text-xs select-none border-t border-border/60',
        className
      )}
    >
      {/* 折叠/展开控制按钮（触控热区 >= 44px，移动端可自然换行） */}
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
            实际引用 {citedStats.documentCount} 篇文档
          </span>
          <span className="text-[11px] text-muted-foreground break-all">
            · {citationList.length} 处引用{versionSummary ? ` · ${versionSummary}` : ''}
          </span>
        </div>
        <div className="flex items-center gap-1 text-[11px] text-muted-foreground shrink-0">
          <span>{expanded ? '收起' : '展开'}</span>
          {expanded ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
        </div>
      </button>

      {/* 展开后的条目列表 */}
      {expanded && (
        <div className="mt-2 space-y-1.5 pl-1 pr-1 pb-1 animate-in fade-in-0 duration-fast">
          {citationList.map(({ index, anchor }) => {
            const anchorDesc = formatCitationAnchorText(anchor);
            return (
              <button
                key={`cite-ref-row-${index}`}
                type="button"
                data-testid={`citation-ref-item-${index}`}
                onClick={() => onSelectCitation?.(anchor)}
                className="group flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/40 px-3 py-2 text-left hover:border-primary/40 hover:bg-accent/50 transition-colors cursor-pointer"
              >
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <span className="inline-flex items-center justify-center font-mono text-[11px] font-semibold text-primary bg-accent px-1.5 py-0.5 rounded-md shrink-0 mt-0.5">
                    [^{index}]
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground group-hover:text-primary text-xs">
                      《{anchor.documentName}》
                      <span className="ml-1.5 text-[10px] text-muted-foreground font-mono">
                        v{anchor.documentVersion}
                      </span>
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
    </div>
  );
}
