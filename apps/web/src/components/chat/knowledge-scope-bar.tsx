'use client';

/**
 * 会话知识范围条与内联范围确认卡片（工单 15 / ADR-0105）
 *
 * 遵循 DESIGN.md 与移动端红线：
 * - 全部可点击按钮最小热区 ≥ 44×44；
 * - 仅使用语义色板与暗色模式前缀，不硬编码非白名单色值；
 * - 不依赖悬停暴露关键信息；
 * - 内联确认卡片在 confirmationInFlight 期间禁用全部按钮防重复点击。
 */

import { AlertTriangle, BookOpen, EyeOff, RotateCcw } from 'lucide-react';
import type {
  ChatStreamScopeConfirmationRequiredEvent,
  ConversationKnowledgeScope,
} from '@repo/shared';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface KnowledgeScopeBarProps {
  /** 当前会话模式：对比模式提示不使用已选资料，切回后保留选择 */
  mode: 'single' | 'compare';
  /** 当前会话知识范围（null 或 auto 表示自动范围） */
  knowledgeScope: ConversationKnowledgeScope | null;
  /** 本轮是否跳过知识库检索 */
  skipKnowledgeThisTurn: boolean;
  /** 最近一次范围状态提示（如「本轮未检索」） */
  lastStatusLabel?: string | null;
  /** 当前待处理的范围或条件确认事件 */
  pendingConfirmation: ChatStreamScopeConfirmationRequiredEvent | null;
  /** 确认请求是否正在执行中（防止重复点击） */
  confirmationInFlight: boolean;
  /** 切换「本轮不查」 */
  onToggleSkip: () => void;
  /** 恢复为自动范围 */
  onResetAuto: () => void;
  /** 响应确认卡片选项 */
  onRespondConfirmation: (optionId: string) => void;
  className?: string;
}

function formatScopeSummary(scope: ConversationKnowledgeScope | null): string {
  if (!scope || scope.mode !== 'explicit') return '自动范围';
  const kbCount = scope.knowledgeBaseIds.length;
  const docCount = scope.documentTargets?.length ?? 0; // qa-mutate-ignore: length 为非负整数或 undefined，?? 与 || 语义等价
  if (kbCount > 0 && docCount > 0) {
    return `已选 ${kbCount} 个知识库 · ${docCount} 篇文档`;
  }
  if (kbCount > 0) {
    return `已选 ${kbCount} 个知识库`;
  }
  if (docCount > 0) {
    return `已选 ${docCount} 篇文档`;
  }
  return '已选资料为空';
}

export function KnowledgeScopeBar({
  mode,
  knowledgeScope,
  skipKnowledgeThisTurn,
  lastStatusLabel,
  pendingConfirmation,
  confirmationInFlight,
  onToggleSkip,
  onResetAuto,
  onRespondConfirmation,
  className,
}: KnowledgeScopeBarProps) {
  const hasExplicitScope = knowledgeScope?.mode === 'explicit';
  const shouldRender =
    hasExplicitScope ||
    skipKnowledgeThisTurn ||
    Boolean(pendingConfirmation) ||
    Boolean(lastStatusLabel);

  if (!shouldRender) return null;

  return (
    <div className={cn('mb-2 space-y-2', className)} data-testid="knowledge-scope-bar">
      {mode === 'compare' && hasExplicitScope && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/60 px-3 py-2 text-xs text-muted-foreground"
        >
          <BookOpen className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span>对比模式不使用已选资料，切回后保留当前选择</span>
        </div>
      )}

      {mode === 'single' && (hasExplicitScope || skipKnowledgeThisTurn || lastStatusLabel) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/80 px-3 py-1.5 text-xs text-foreground">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="font-medium">{formatScopeSummary(knowledgeScope)}</span>
            {skipKnowledgeThisTurn && (
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                本轮未检索
              </span>
            )}
            {!skipKnowledgeThisTurn && lastStatusLabel && (
              <span className="text-[11px] text-muted-foreground">{lastStatusLabel}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {hasExplicitScope && (
              <Button
                type="button"
                variant={skipKnowledgeThisTurn ? 'secondary' : 'outline'}
                size="sm"
                onClick={onToggleSkip}
                aria-pressed={skipKnowledgeThisTurn}
                className="min-h-[44px] min-w-[44px] rounded-xl px-3 text-xs"
              >
                <EyeOff className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                本轮不查
              </Button>
            )}
            {hasExplicitScope && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onResetAuto}
                className="min-h-[44px] min-w-[44px] rounded-xl px-3 text-xs text-muted-foreground hover:text-foreground"
              >
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                恢复自动
              </Button>
            )}
          </div>
        </div>
      )}

      {pendingConfirmation && (
        <div
          role="region"
          aria-label={pendingConfirmation.title}
          data-testid="scope-confirmation-card"
          className="space-y-3 rounded-2xl border border-border bg-card p-3.5 shadow-sm"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-destructive"
              aria-hidden="true"
            />
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-semibold text-foreground">{pendingConfirmation.title}</p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {pendingConfirmation.message}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {pendingConfirmation.options.map((opt) => (
              <Button
                key={opt.id}
                type="button"
                variant={opt.action === 'confirm' ? 'default' : 'outline'}
                size="sm"
                disabled={confirmationInFlight}
                onClick={() => onRespondConfirmation(opt.id)}
                className="min-h-[44px] min-w-[44px] rounded-xl px-3.5 text-xs"
              >
                {opt.label}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
