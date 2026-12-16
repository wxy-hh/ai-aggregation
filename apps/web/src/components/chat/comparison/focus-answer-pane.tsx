'use client';

/**
 * 聚焦答案面板 — 双列聚焦阅读中的单列
 *
 * 每列独立滚动。长文阅读区使用实体高对比背景（DESIGN.md：忌玻璃套玻璃）。
 * 局部状态：排队骨架屏 / 流式光标 / 完成 Markdown / 失败重试 / 已停止续写。
 * 行为栏：复制、重试、停止。
 */

import React, { memo, useMemo, useState, useCallback, useRef, useEffect } from 'react';
import type { UIEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { Copy, Check, RotateCw, Square, Loader2, AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CodeBlock } from '../code-block';
import { SafeParagraph } from '../markdown-utils';
import { MarkdownImage } from '@/components/shared/markdown-image';
import { ModelBrandIcon } from '../model-brand-icon';
import type { ModelRun } from '@/types/comparison';
import { RelayAction } from '@/components/relay/relay-action';
import { RelayMenu } from '@/components/relay/relay-menu';
import { useRelayLauncher } from '@/components/relay/use-relay-launcher';
import { RELAY_COPY } from '@/lib/relay/copy';
import type { RelayReferenceItem } from '@repo/shared';
import { formatUsageText } from '@/components/chat/message-item';
import { isNearBottom } from '@/lib/utils/scroll';

// 流式内容：纯文本 + 光标（不做 Markdown 解析，避免流式抖动）
const StreamingContent = memo(function StreamingContent({ content }: { content: string }) {
  return (
    <div className="whitespace-pre-wrap text-[15px] leading-7 text-slate-700 dark:text-slate-200">
      {content}
      <span className="ml-1 inline-block h-5 w-2 rounded-sm bg-blue-500 align-[-3px] animate-pulse" />
    </div>
  );
});

// 完成态 Markdown 渲染（复用 message-item 的渲染约定与 CodeBlock）
const MarkdownContent = memo(function MarkdownContent({ content }: { content: string }) {
  const getText = (child: any): string => {
    if (typeof child === 'string') return child;
    if (Array.isArray(child)) return child.map(getText).join('');
    if (child?.props?.children) return getText(child.props.children);
    return '';
  };

  const components = useMemo(
    () => ({
      pre({ children }: any) {
        // pre 标签专门包裹代码块（react-markdown v10 保证行内代码绝不走 pre）
        if (React.isValidElement(children)) {
          const codeProps: any = children.props || {};
          const className = codeProps.className || '';
          const match = /language-(\w+)/.exec(className);
          const language = match ? match[1] : 'text';
          const text = getText(codeProps.children);
          return (
            <CodeBlock language={language} className={className}>
              {text.replace(/\n$/, '')}
            </CodeBlock>
          );
        }
        return <pre>{children}</pre>;
      },
      code({ className, children, ...props }: any) {
        // 行内代码（inline code）：渲染单行徽标样式，杜绝误染为独立多行代码块卡片
        return (
          <code
            className={cn(
              'rounded-md bg-[#F3F6FF] px-1.5 py-0.5 font-mono text-sm text-indigo-600 dark:bg-slate-800 dark:text-indigo-300',
              className
            )}
            {...props}
          >
            {children}
          </code>
        );
      },
      // 使用 SafeParagraph 替代 p 作为代码块的父容器，避免 div 在 p 内的 HTML 规范问题
      p: SafeParagraph,
      img: MarkdownImage,
    }),
    []
  );

  return (
    <div className="markdown-body prose max-w-none prose-p:leading-7 prose-p:text-slate-700 prose-headings:font-heading prose-headings:text-slate-900 prose-strong:text-slate-900 prose-pre:rounded-2xl prose-pre:border prose-pre:border-slate-200 prose-pre:p-0 dark:prose-invert dark:prose-p:text-slate-200 dark:prose-headings:text-white dark:prose-strong:text-white dark:prose-pre:border-slate-700">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
});

// 排队骨架屏（光晕呼吸，DESIGN.md §7.3）
const QueuedSkeleton = memo(function QueuedSkeleton() {
  return (
    <div className="space-y-2.5 py-1">
      <div className="h-4 w-full animate-pulse rounded-md bg-slate-200/80 dark:bg-slate-700/80" />
      <div className="h-4 w-[92%] animate-pulse rounded-md bg-slate-200/80 dark:bg-slate-700/80" />
      <div className="h-4 w-[80%] animate-pulse rounded-md bg-slate-200/80 dark:bg-slate-700/80" />
    </div>
  );
});

/**
 * 流式已开始但尚无任何文本时的占位提示。
 * 豆包 Evolving 等推理型模型会先输出大量 reasoning 事件（本适配器忽略，
 * 不转发给前端），首 token 延迟实测可达 13~60s，期间页面完全空白会被
 * 误判为"模型无响应/不可用"，这里给出明确的等待提示。
 */
const ThinkingSkeleton = memo(function ThinkingSkeleton() {
  return (
    <div className="space-y-2.5 py-1">
      <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>模型思考中…（推理型模型首字较慢，请稍候）</span>
      </div>
      <div className="h-4 w-full animate-pulse rounded-md bg-slate-200/80 dark:bg-slate-700/80" />
      <div className="h-4 w-[80%] animate-pulse rounded-md bg-slate-200/80 dark:bg-slate-700/80" />
    </div>
  );
});

function formatDuration(run: ModelRun): string | null {
  if (run.startedAt && run.completedAt) {
    return `${((run.completedAt - run.startedAt) / 1000).toFixed(1)} 秒`;
  }
  return null;
}

const STATUS_LABEL: Record<ModelRun['status'], { text: string; cls: string }> = {
  queued: { text: '等待发送', cls: 'text-slate-400' },
  streaming: { text: '生成中', cls: 'text-blue-600 dark:text-blue-400' },
  completed: { text: '已完成', cls: 'text-emerald-600 dark:text-emerald-400' },
  failed: { text: '失败', cls: 'text-rose-600 dark:text-rose-400' },
  stopped: { text: '已停止', cls: 'text-slate-500' },
};

interface FocusAnswerPaneProps {
  run: ModelRun;
  turnId: string;
  onRetry: (turnId: string, modelKey: string) => void;
  onStop: (modelKey: string) => void;
}

export const FocusAnswerPane = memo(function FocusAnswerPane({
  run,
  turnId,
  onRetry,
  onStop,
}: FocusAnswerPaneProps) {
  const [copied, setCopied] = useState(false);
  const duration = formatDuration(run);
  const status = STATUS_LABEL[run.status];

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(run.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [run.content]);

  // 接力：仅已完成的非空回答可发起（REQ-007/REQ-011）。快照只含本列内容与 modelKey。
  const canRelay = run.status === 'completed' && run.content.trim().length > 0;
  // 回答正文容器 ref：判定选区是否落在本列内（REQ-009 选区优先）
  const contentRef = useRef<HTMLDivElement | null>(null);
  const relay = useRelayLauncher({
    sourceType: 'text',
    selectionRootRef: contentRef,
    disabledReason: !canRelay
      ? run.status === 'streaming' || run.status === 'queued'
        ? RELAY_COPY.disabled.generating
        : RELAY_COPY.disabled.empty
      : undefined,
    buildItem: ({ selectedText }) => {
      if (!canRelay) return null;
      // 选区片段优先；否则回退到本列完整回答
      const snapshot = selectedText ?? run.content;
      const partial: Omit<RelayReferenceItem, 'id' | 'createdAt'> = {
        sourceModule: 'chat',
        sourceType: 'text',
        sourceId: `${turnId}:${run.modelKey}`,
        sourceTitle: snapshot.slice(0, 30) || '对比回答',
        sourceModel: run.modelKey,
        snapshotText: snapshot,
      };
      return partial;
    },
  });

  // 吸底三态（每列独立，ref 存储不触发重渲染）：初始即跟随——列初始 scrollTop=0
  // 但内容将持续增长，必须视为跟随态，否则首条流式就不可见
  const isAtBottomRef = useRef(true);
  // 记录上一次状态，用于识别「进入流式」的边沿
  const prevStatusRef = useRef(run.status);

  // 内容区滚动：距底 <= 80px 视为跟随态，上滚即释放、回底即恢复
  const handleContentScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    isAtBottomRef.current = isNearBottom(e.currentTarget);
  }, []);

  // 进入流式的边沿（新生成/重试/继续追问）：表达要看新输出的意图，强制恢复跟随并立即回底
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = run.status;
    if (prev !== 'streaming' && run.status === 'streaming') {
      isAtBottomRef.current = true;
      const el = contentRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
    }
  }, [run.status]);

  // 跟随吸底：内容增长且处于跟随态时即时回底（对比列一律 auto，不用 smooth）
  useEffect(() => {
    const el = contentRef.current;
    if (!el || !isAtBottomRef.current) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
  }, [run.content, run.status]);

  return (
    <section
      className={cn(
        'flex h-full min-h-0 flex-col rounded-[24px] border',
        'border-white/70 bg-white/85 shadow-[0_10px_26px_rgba(76,95,154,0.08)]',
        'dark:border-slate-700/70 dark:bg-slate-900/80'
      )}
      aria-label={`${run.label} 的回答`}
    >
      {/* 模型头部：左品牌身份，右运行状态 */}
      <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
        <div className="flex min-w-0 items-center gap-2">
          <ModelBrandIcon provider={run.provider} modelName={run.label} size={16} />
          <span className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
            {run.label}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {run.status === 'streaming' && (
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-blue-500 shadow-[0_0_8px_rgba(59,130,246,0.6)]"
            />
          )}
          <span className={cn('text-xs font-medium', status.cls)}>{status.text}</span>
          {duration && <span className="text-[11px] text-slate-400">{duration}</span>}
        </div>
      </header>

      {/* 回答正文（独立滚动）。右键/长按复用同一接力菜单。 */}
      <div
        ref={contentRef}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4 custom-scrollbar"
        onScroll={handleContentScroll}
        onContextMenu={relay.onContextMenu}
        {...relay.longPressProps}
      >
        {run.status === 'queued' && <QueuedSkeleton />}
        {run.status === 'streaming' &&
          (run.content ? <StreamingContent content={run.content} /> : <ThinkingSkeleton />)}
        {(run.status === 'completed' || run.status === 'stopped') && (
          <>
            <MarkdownContent content={run.content} />
            {run.status === 'stopped' && (
              <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-400">
                回答已停止，可重试该模型重新生成。
              </div>
            )}
            {run.truncationWarning && (
              <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
                {run.truncationWarning}
              </div>
            )}
            {run.usage && (
              <div className="mt-2 text-xs tabular-nums text-day-muted dark:text-slate-400">
                {formatUsageText(run.usage)}
              </div>
            )}
          </>
        )}
        {run.status === 'failed' && (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-rose-200/70 bg-rose-50/60 px-4 py-4 dark:border-rose-900/50 dark:bg-rose-950/30">
            <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
              <AlertCircle className="h-4 w-4" />
              <span className="text-sm font-medium">生成失败</span>
            </div>
            <p className="text-sm text-rose-500/90 dark:text-rose-300/90">
              {run.error ?? `${run.label} 暂时不可用，可重试该模型`}
            </p>
          </div>
        )}
      </div>

      {/* 行为栏 */}
      <footer className="flex items-center gap-1 border-t border-slate-100 px-3 py-2 dark:border-slate-800">
        <button
          type="button"
          onClick={handleCopy}
          disabled={!run.content}
          className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          title="复制"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? '已复制' : '复制'}
        </button>

        {run.status === 'streaming' ? (
          <button
            type="button"
            onClick={() => onStop(run.modelKey)}
            className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-rose-500 transition-colors hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="停止该模型"
          >
            <Square className="h-3.5 w-3.5" />
            停止
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onRetry(turnId, run.modelKey)}
            disabled={run.status === 'queued'}
            className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            title="重试该模型"
          >
            {run.status === 'queued' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RotateCw className="h-3.5 w-3.5" />
            )}
            重试
          </button>
        )}

        {/* 接力按钮（REQ-007 对比源：仅本列内容入快照） */}
        <RelayAction
          ref={relay.triggerRef}
          iconOnly
          disabled={relay.disabled}
          disabledReason={relay.disabledReason}
          onClick={relay.openAtTrigger}
          className="ml-auto"
        />
      </footer>

      {/* 接力菜单（显式按钮/右键/长按复用同一菜单） */}
      <RelayMenu
        open={relay.menuOpen}
        onOpenChange={relay.setMenuOpen}
        targets={relay.targets}
        onSelect={relay.onSelect}
        anchorPoint={relay.anchorPoint}
        triggerRef={relay.triggerRef}
      />
    </section>
  );
});
