'use client';

import React from 'react';
import { useState, useCallback, useEffect, useMemo, useRef, memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import 'highlight.js/styles/github-dark.css';
import { cn } from '@/lib/utils';
import {
  Square,
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  BookOpen,
  Sparkles,
  Loader2,
  Send,
} from 'lucide-react';
import { CodeBlock } from './code-block';
import { SafeParagraph } from './markdown-utils';
import { MarkdownImage } from '@/components/shared/markdown-image';
import { AgentTrace } from './agent-trace';
import { AgentPlanCard } from './plan/agent-plan-card';
import { ApprovalCard } from './plan/approval-card';
import { AttachmentPreview } from './attachment-preview';
import { ArtifactCard } from './artifacts/artifact-card';
import { DistillFaqDialog } from './distill-faq-dialog';
import {
  DepositResultPanel,
  type DepositResultRecord,
} from './deposit-result-panel';
import { CitationBadge, wrapCitationsInReactNode, injectCitationBadges } from './citation-badge';
import { CitationReferenceCard } from './citation-reference-card';
import { TurnDiagnosticsPanel } from './turn-diagnostics-panel';
import { summarizeCitedDocuments } from '@repo/shared';
import type { Attachment, Message } from '@/stores/chat-store';
import { useChatStore } from '@/stores/chat-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { resolveMessageBrand } from '@/lib/chat/message-brand';
import { ModelBrandIcon } from './model-brand-icon';
import { RelayAction } from '@/components/relay/relay-action';
import { RelayMenu } from '@/components/relay/relay-menu';
import { useRelayLauncher } from '@/components/relay/use-relay-launcher';
import { RELAY_COPY } from '@/lib/relay/copy';
import type { RelayReferenceItem, CitationAnchor } from '@repo/shared';
import { toast } from 'sonner';
import { extractApprovalPreviewText, isFeishuHostClient } from '@/lib/agent/approval-display';
import {
  RESEARCH_FOLLOW_UP_COMPOSING_NOTE,
  collectEvidenceGapStepTitles,
  hasResearchEvidenceGap,
  resolveResearchFollowUpArtifactTarget,
} from '@/lib/agent/research-follow-up';

/** 格式化消息 token 消耗展示文案 */
export function formatUsageText(usage: NonNullable<Message['usage']>): string {
  const prefix = usage.estimated ? '约 ' : '';
  const total = usage.totalTokens.toLocaleString();
  if (usage.inputTokens !== null && usage.outputTokens !== null) {
    return `${prefix}${total} tokens（输入 ${usage.inputTokens.toLocaleString()} · 输出 ${usage.outputTokens.toLocaleString()}）`;
  }
  return `${prefix}${total} tokens`;
}

interface MessageItemProps {
  message: Message;
  onRegenerate?: (messageId: string) => void;
  onOpenCitation?: (anchor: CitationAnchor) => void;
  /** 显式将本条助手成果推送到本人飞书私聊 */
  onPushToFeishu?: (message: Message) => void;
  /** 发起本轮失败知识库分库补查（工单 19） */
  onRetryRetrieval?: (
    messageId: string,
    options?: { retryMode?: 'failed_kbs' | 'chunks_only' }
  ) => void | Promise<unknown>;
  /** 确认新用量弹窗后基于补查记录发起补充回答（工单 19） */
  onSupplementFromRetry?: (messageId: string, retryId: string) => void | Promise<unknown>;
  /** 用户主动请求不引用私库的通用建议（工单 18） */
  onRequestGenericAdvice?: (messageId: string) => void | Promise<unknown>;
}

// 附件列表组件
const AttachmentList = memo(function AttachmentList({
  attachments,
}: {
  attachments?: Attachment[];
}) {
  if (!attachments || attachments.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-2">
      {attachments.map((attachment) => (
        <AttachmentPreview key={attachment.id} attachment={attachment} />
      ))}
    </div>
  );
});

// 流式内容组件 - 呈现纯文本与实时引用徽标 + 雾蓝呼吸光标
const StreamingContent = memo(function StreamingContent({
  content,
  anchorMap,
  onOpenCitation,
}: {
  content: string;
  anchorMap?: Map<number, CitationAnchor>;
  onOpenCitation?: (anchor: CitationAnchor) => void;
}) {
  return (
    <div className="whitespace-pre-wrap text-[14.5px] leading-[1.72] text-slate-800 dark:text-slate-100">
      {injectCitationBadges(content, anchorMap, onOpenCitation)}
      <span className="chat-stream-cursor" aria-hidden="true" />
    </div>
  );
});

// 操作按钮共享样式（全断点常显 + 触屏 44px 热区 + 桌面精细指针 32px）
const ACTION_BTN_CLASS =
  'flex h-11 w-11 items-center justify-center rounded-full border border-transparent text-day-muted select-none transition-[color,background-color,border-color,transform] duration-[150ms] ease-out-expo md:pointer-fine:h-8 md:pointer-fine:w-8 dark:text-slate-400 active:scale-[0.94] [@media(hover:hover)_and_(pointer:fine)]:hover:border-slate-900/[0.08] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-white [@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-900 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:border-white/10 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:bg-slate-800 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-100';

// 操作按钮组件（复制带 blur 切勾动效 + 真实点赞选中态）
const ActionButtons = memo(function ActionButtons({
  onCopy,
  onRegenerate,
  onDistillFaq,
  onPushToFeishu,
  isUser,
  relay,
}: {
  onCopy: () => void;
  onRegenerate?: () => void;
  onDistillFaq?: () => void;
  onPushToFeishu?: () => void;
  isUser?: boolean;
  relay?: {
    disabled: boolean;
    disabledReason?: string;
    onOpen: () => void;
    triggerRef: React.RefObject<HTMLButtonElement | null>;
  };
}) {
  const [copied, setCopied] = useState(false);
  const [liked, setLiked] = useState(false);

  const handleCopy = useCallback(() => {
    onCopy();
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }, [onCopy]);

  return (
    <div
      className={cn(
        'chat-msg-actions mt-1.5 flex items-center gap-1 px-1',
        isUser ? 'flex-row-reverse' : ''
      )}
    >
      {/* 复制按钮（blur-bridged 切勾微动效） */}
      <button
        type="button"
        onClick={handleCopy}
        className={cn(ACTION_BTN_CLASS, copied && 'is-swapped')}
        title="复制"
        aria-label="复制消息内容"
      >
        <span className="icon-swap h-4 w-4">
          <svg className="icon-a h-[15px] w-[15px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <rect x="9" y="9" width="13" height="13" rx="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
          <svg className="icon-b h-[15px] w-[15px] text-[#2f7a59] dark:text-[#6ee7b7]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.4}>
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </span>
      </button>

      {/* 重新生成按钮 - 仅对 AI 消息显示 */}
      {!isUser && onRegenerate && (
        <button
          type="button"
          onClick={onRegenerate}
          className={ACTION_BTN_CLASS}
          title="重新生成"
          aria-label="重新生成回答"
        >
          <svg className="h-[15px] w-[15px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
        </button>
      )}

      {/* 点赞按钮 - 仅对 AI 消息显示，支持真实选中态 */}
      {!isUser && (
        <button
          type="button"
          onClick={() => setLiked((prev) => !prev)}
          aria-pressed={liked}
          className={cn(
            ACTION_BTN_CLASS,
            liked &&
              'border-[#5e84fb]/[0.28] bg-[#5e84fb]/[0.11] text-[#4a72f5] dark:border-[#7d98ff]/[0.34] dark:bg-[#7d98ff]/[0.15] dark:text-[#7d98ff]'
          )}
          title="赞"
          aria-label="点赞"
        >
          <svg className="h-[15px] w-[15px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" />
          </svg>
        </button>
      )}

      {/* 提炼为 FAQ 按钮 (ADR-0034) - 仅对 AI 消息显示 */}
      {!isUser && onDistillFaq && (
        <button
          data-testid="distill-faq-btn"
          onClick={onDistillFaq}
          className={ACTION_BTN_CLASS}
          title="提炼并沉淀为 FAQ"
          aria-label="提炼并沉淀为 FAQ"
        >
          <Sparkles className="w-4 h-4 text-purple-600 hover:text-purple-700 dark:text-purple-400" />
        </button>
      )}

      {/* 显式推到飞书按钮（仅对 AI 成品消息显示，克制不自动触发） */}
      {!isUser && onPushToFeishu && (
        <button
          type="button"
          data-testid="message-push-feishu-btn"
          onClick={onPushToFeishu}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-full border border-transparent px-2.5 text-xs font-medium text-day-muted select-none transition-[color,background-color,border-color,transform] duration-[150ms] ease-out-expo dark:text-slate-400 active:scale-[0.96] [@media(hover:hover)_and_(pointer:fine)]:hover:border-slate-900/[0.08] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-white [@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-900 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:border-white/10 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:bg-slate-800 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-100"
          title="推到飞书"
          aria-label="推到飞书"
        >
          <Send className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">推到飞书</span>
        </button>
      )}

      {/* 接力按钮 - 仅对 AI 消息显示 */}
      {!isUser && relay && (
        <RelayAction
          ref={relay.triggerRef}
          iconOnly
          disabled={relay.disabled}
          disabledReason={relay.disabledReason}
          onClick={relay.onOpen}
          className={ACTION_BTN_CLASS}
        />
      )}
    </div>
  );
});

// 静态 Markdown 内容组件 - 只在非流式时渲染
const MarkdownContent = memo(function MarkdownContent({
  content,
  anchorMap,
  onOpenCitation,
}: {
  content: string;
  anchorMap?: Map<number, CitationAnchor>;
  onOpenCitation?: (anchor: CitationAnchor) => void;
}) {
  // 提取子元素中的纯文本内容，过滤掉复杂对象
  const getTextContent = useCallback((child: any): string => {
    if (typeof child === 'string') return child;
    if (Array.isArray(child)) return child.map(getTextContent).join('');
    if (child && typeof child === 'object' && child.props && child.props.children) {
      return getTextContent(child.props.children);
    }
    return '';
  }, []);

  // 使用 useMemo 缓存 components 配置，避免每次渲染都创建新对象
  const components = useMemo(
    () => ({
      pre({ children }: any) {
        // pre 标签专门包裹代码块（react-markdown v10 保证行内代码绝不走 pre）
        if (React.isValidElement(children)) {
          const codeProps: any = children.props || {};
          const className = codeProps.className || '';
          const match = /language-(\w+)/.exec(className);
          const language = match ? match[1] : 'text';
          const textContent = getTextContent(codeProps.children);
          return (
            <CodeBlock language={language} className={className}>
              {textContent.replace(/\n$/, '')}
            </CodeBlock>
          );
        }
        return <pre>{children}</pre>;
      },
      code({ node, className, children, ...props }: any) {
        // 行内代码（inline code）：渲染优雅的单行徽标样式，杜绝误染为独立多行代码块卡片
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
      // 链接与脚注引用处理：若命中 GFM footnote 引用，转换为可点击交互的 CitationBadge (QA-004)
      a({ href, children, ...props }: any) {
        if (
          props['data-footnote-ref'] ||
          href?.startsWith('#user-content-fn-') ||
          href?.startsWith('#fn-')
        ) {
          const num = parseInt(String(children), 10);
          if (!isNaN(num)) {
            const anchor = anchorMap?.get(num);
            return (
              <CitationBadge
                index={num}
                anchor={anchor}
                onOpenCitation={onOpenCitation}
              />
            );
          }
        }
        return (
          <a href={href} {...props}>
            {children}
          </a>
        );
      },
      // 代码围栏紧跟段落（无空行）时会被解析为段落内元素：SafeParagraph 统一处理为 div，并包装可点击 [^n] 引用
      p({ children, ...props }: any) {
        const wrapped = wrapCitationsInReactNode(children, anchorMap, onOpenCitation);
        return <SafeParagraph {...props}>{wrapped}</SafeParagraph>;
      },
      // 列表项同样支持解析正文内 [^n] 引用
      li({ children, ...props }: any) {
        const wrapped = wrapCitationsInReactNode(children, anchorMap, onOpenCitation);
        return <li {...props}>{wrapped}</li>;
      },
      img: MarkdownImage,
    }),
    [anchorMap, onOpenCitation, getTextContent]
  );

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHighlight]}
      components={components}
    >
      {content}
    </ReactMarkdown>
  );
});

// 用户头像：38×38 rounded-[13px] 两级无感降级（QQ 真实头像 → 浅雾蓝柔和双色剪影）
const UserAvatar = memo(function UserAvatar() {
  const user = useAuthStore((s) => s.user);
  const avatarSrc = user?.avatar?.trim() || null;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarSrc]);

  const showPhoto = Boolean(avatarSrc) && !imgFailed;

  return (
    <div
      data-testid="user-avatar"
      data-user-mode={showPhoto ? 'photo' : 'fallback'}
      className={cn(
        'relative flex h-[38px] w-[38px] shrink-0 items-center justify-center overflow-hidden rounded-[13px] border transition-[transform,box-shadow] duration-200 ease-out-expo',
        showPhoto
          ? 'border-transparent bg-white shadow-[0_8px_18px_-10px_rgba(15,23,42,0.24)] dark:bg-[#121826]'
          : 'border-[#4a72f5]/[0.16] bg-[linear-gradient(145deg,#eef4ff_0%,#dce8ff_100%)] text-[#4a72f5] shadow-[0_6px_14px_-8px_rgba(74,114,245,0.18),inset_0_1px_1px_rgba(255,255,255,0.9)] dark:border-[#7d98ff]/[0.22] dark:bg-[linear-gradient(145deg,#1d2842_0%,#141c30_100%)] dark:text-[#8aa4ff] dark:shadow-[inset_0_1px_1px_rgba(255,255,255,0.1)]'
      )}
    >
      {showPhoto ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={avatarSrc!}
            alt={user?.name ? `${user.name}头像` : '用户头像'}
            onError={() => setImgFailed(true)}
            className="block h-full w-full object-cover"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_rgba(15,23,42,0.08)] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14)]"
          />
        </>
      ) : (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="h-[19px] w-[19px]"
        >
          <circle cx="12" cy="8.4" r="3.8" fillOpacity="0.92" />
          <path
            d="M5.2 19.6c1.1-3.5 3.6-5.2 6.8-5.2s5.7 1.7 6.8 5.2a.8.8 0 0 1-.76 1.05H5.96a.8.8 0 0 1-.76-1.05z"
            fillOpacity="0.46"
          />
        </svg>
      )}
    </div>
  );
});

// AI 头像：38×38 rounded-[13px] 瓷白微拟态圆角框 + Lobe Icons + 两阶段思考/流式动效
const AIAvatar = memo(function AIAvatar({
  phase,
  provider,
  modelName,
  label,
}: {
  phase: 'idle' | 'thinking' | 'streaming';
  provider?: string | null;
  modelName?: string | null;
  label: string;
}) {
  return (
    <div
      data-testid="ai-avatar"
      aria-label={label}
      className={cn(
        'ai-avatar-shell',
        phase !== 'idle' && 'is-busy',
        phase === 'thinking' && 'is-thinking',
        phase === 'streaming' && 'is-streaming'
      )}
    >
      <span className="ai-core-halo" aria-hidden="true" />
      <span className="ai-think-ring" aria-hidden="true" />
      <ModelBrandIcon
        provider={provider}
        modelName={modelName}
        size={22}
        className="ai-lobe-icon"
      />
    </div>
  );
});

// 首字节等待骨架屏：雾蓝扫光文案 + 计时（tabular-nums）+ 3 行雾蓝扫光骨架屏
const FIRST_BYTE_HINT_SLOW_MS = 10_000;
const FIRST_BYTE_HINT_STUCK_MS = 45_000;

const ThinkingIndicator = memo(function ThinkingIndicator({ modelLabel }: { modelLabel: string }) {
  const [elapsedMs, setElapsedMs] = useState(0);
  useEffect(() => {
    const startedAt = Date.now();
    const timer = setInterval(() => setElapsedMs(Date.now() - startedAt), 100);
    return () => clearInterval(timer);
  }, []);
  const elapsedSec = (elapsedMs / 1000).toFixed(1);
  const hint =
    elapsedMs >= FIRST_BYTE_HINT_STUCK_MS
      ? '响应时间较长，可停止后换个模型重试'
      : elapsedMs >= FIRST_BYTE_HINT_SLOW_MS
        ? '模型响应较慢，请稍候'
        : null;

  return (
    <div data-testid="thought-skeleton" className="w-full max-w-[380px] space-y-2.5 py-0.5">
      <div className="inline-flex items-center gap-2 text-[12.5px] font-semibold tabular-nums">
        <span className="ai-live-dot" aria-hidden="true" />
        <span className="ai-live-status-text">
          {modelLabel} 正在思考… {elapsedSec}s
        </span>
      </div>
      {hint && <p className="text-xs text-day-muted dark:text-slate-400">{hint}</p>}
      <div className="flex w-[min(360px,72vw)] max-w-full flex-col gap-[9px] pt-0.5">
        <div className="chat-skeleton-line w-[92%]" />
        <div className="chat-skeleton-line w-[78%]" />
        <div className="chat-skeleton-line w-[60%]" />
      </div>
    </div>
  );
});

// 思考过程块：双向可打断 CSS Grid 手风琴（grid-template-rows: 0fr ↔ 1fr，240ms var(--ease-out)）
const ThinkingBlock = memo(function ThinkingBlock({
  reasoning,
  durationMs,
  defaultExpanded,
  isStreaming,
}: {
  reasoning: string;
  durationMs?: number;
  defaultExpanded: boolean;
  isStreaming: boolean;
}) {
  const [userOverride, setUserOverride] = useState<boolean | null>(null);
  const expanded = userOverride ?? defaultExpanded;

  const mountTsRef = useRef(Date.now());
  const [elapsedMs, setElapsedMs] = useState(0);
  const ticking = isStreaming && durationMs === undefined;
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setElapsedMs(Date.now() - mountTsRef.current), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  const shownSeconds =
    durationMs !== undefined ? Math.round(durationMs / 1000) : Math.round(elapsedMs / 1000);

  return (
    <div
      data-testid="thinking-block"
      className="mb-3 border-l-2 border-[#5e84fb]/[0.28] pl-3 dark:border-[#7d98ff]/[0.34]"
    >
      <button
        type="button"
        onClick={() => setUserOverride(!expanded)}
        aria-expanded={expanded}
        aria-label={expanded ? '收起思考过程' : '展开思考过程'}
        className="flex min-h-[44px] w-full items-center gap-1.5 text-xs font-semibold text-day-muted transition-colors duration-[160ms] ease-out-expo hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 md:min-h-[30px]"
      >
        <ChevronRight
          className={cn(
            'h-3.5 w-3.5 transition-transform duration-[160ms] ease-out-expo',
            expanded && 'rotate-90'
          )}
        />
        <span className="tabular-nums">
          {ticking
            ? `思考中… ${shownSeconds} 秒`
            : shownSeconds > 0
              ? `已思考 ${shownSeconds} 秒`
              : '已思考'}
        </span>
      </button>
      {/* 可打断 CSS Grid 折叠：不卸载节点，展开/收起随时平滑可逆 */}
      <div
        className={cn(
          'thinking-accordion-content',
          expanded && 'is-open'
        )}
        aria-hidden={!expanded}
      >
        <div className="thinking-accordion-inner">
          <div className="whitespace-pre-wrap pt-1 pb-2 text-[12.5px] leading-[1.65] text-day-muted dark:text-slate-400">
            {reasoning}
            {isStreaming && expanded && <span className="chat-stream-cursor" aria-hidden="true" />}
          </div>
        </div>
      </div>
    </div>
  );
});

// 主消息组件
export const MessageItem = memo(function MessageItem({
  message,
  onRegenerate,
  onOpenCitation,
  onPushToFeishu,
  onRetryRetrieval,
  onSupplementFromRetry,
  onRequestGenericAdvice,
}: MessageItemProps) {
  const isUser = message.role === 'user';
  const isStreaming = message.isStreaming ?? false;
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const [distillDialogOpen, setDistillDialogOpen] = useState(false);
  const [regenerateConfirmOpen, setRegenerateConfirmOpen] = useState(false);
  const [depositResults, setDepositResults] = useState<DepositResultRecord[]>([]);

  const handleDepositSaved = useCallback((record: DepositResultRecord) => {
    setDepositResults((prev) => {
      if (prev.some((item) => item.intentId === record.intentId)) {
        return prev.map((item) => (item.intentId === record.intentId ? record : item));
      }
      return [...prev, record];
    });
  }, []);

  const handleDepositStateChange = useCallback((next: DepositResultRecord) => {
    setDepositResults((prev) =>
      prev.map((item) => (item.intentId === next.intentId ? next : item))
    );
  }, []);

  const handleRequestRegenerate = useCallback(() => {
    if (!onRegenerate) return;
    setRegenerateConfirmOpen(true);
  }, [onRegenerate]);

  const handleConfirmRegenerate = useCallback(() => {
    setRegenerateConfirmOpen(false);
    onRegenerate?.(message.id);
  }, [onRegenerate, message.id]);

  // 获取上一条用户提问内容 (作为 FAQ 标准问上下文)
  const previousUserQuery = useMemo(() => {
    if (isUser) return '';
    const allMessages = useChatStore.getState().messages;
    const currentIndex = allMessages.findIndex((m) => m.id === message.id);
    if (currentIndex > 0) {
      for (let i = currentIndex - 1; i >= 0; i--) {
        if (allMessages[i].role === 'user') {
          return allMessages[i].content;
        }
      }
    }
    return '';
  }, [isUser, message.id]);

  // 构造 1-based 物理切片锚点索引表 (ADR-0025)
  const anchorMap = useMemo(() => {
    if (!message.citations) return undefined;
    const map = new Map<number, CitationAnchor>();
    for (const [key, anchor] of Object.entries(message.citations)) {
      const idx = Number(key);
      if (!isNaN(idx) && anchor) {
        map.set(idx, anchor);
      }
    }
    return map;
  }, [message.citations]);
  // 过滤掉已被审批卡承载的挂起工具调用记录，消除暂停前占位条的重复噪声（ADR-0092）
  const visibleToolCalls = useMemo(() => {
    const calls = message.toolCalls || [];
    if (!message.approval) return calls;
    return calls.filter((c) => c.id !== message.approval!.callId);
  }, [message.toolCalls, message.approval]);
  // 是否持有 agent 过程记录（工具调用或过程旁白；决定过程卡片是否渲染；非 agent 轮次自然为 0）
  const hasAgentTrace =
    !isUser && Boolean(visibleToolCalls.length || message.agentNotes?.length);
  // 交付撰写阶段推导（ADR-0103 / ADR-0104）：
  // 正文已开始输出，或收到补查固定撰写旁白，或末步 running 且前序步骤均已完成/跳过；
  // AgentTrace 仅在流式运行态且无运行中工具时消费该标记
  const isComposingReport = useMemo(() => {
    if (message.content.trim().length > 0) return true;
    if (message.agentNotes?.some((n) => n.text === RESEARCH_FOLLOW_UP_COMPOSING_NOTE)) {
      return true;
    }
    const steps = message.plan?.steps;
    if (!steps?.length) return false;
    const lastStep = steps[steps.length - 1];
    if (lastStep.status !== 'running') return false;
    return steps.slice(0, -1).every((s) => s.status === 'completed' || s.status === 'skipped');
  }, [message.content, message.plan, message.agentNotes]);

  // 首字节等待态：AI 消息 + 流式中 + 推理/正文/工具记录均未到达（骨架屏展示条件）
  // 工具记录也算「已有产出」：决策步只产 tool_call 时不挂骨架屏，视觉由过程卡片接管
  const isAwaitingFirstByte =
    !isUser && isStreaming && !message.content && !message.reasoningContent && !hasAgentTrace;
  // 是否持有真实推理内容（决定思考块整棵子树是否渲染；无推理的模型/轮次自然退化）
  const hasReasoning = !isUser && !!message.reasoningContent;
  // 附件：用户消息为用户上传件，AI 消息为 agent 工具产出件（如生成的图片）
  const hasAttachments = message.attachments && message.attachments.length > 0;

  // 是否包含知识库检索来源（修复既有缺陷：不再将 memory_search 计入知识库来源）
  const retrievalToolCalls = useMemo(() => {
    return (message.toolCalls ?? []).filter(
      (tc) => tc.name === 'knowledge_search' && tc.status === 'success'
    );
  }, [message.toolCalls]);
  const citedDocumentsStats = useMemo(() => {
    return summarizeCitedDocuments(message.citations, message.content);
  }, [message.citations, message.content]);
  const retrievalResult = !isUser ? message.retrievalResult : undefined;
  const isGenericAdviceOnly = Boolean(retrievalResult?.genericAdviceOnly);
  const suppressPrivateDocCitations =
    isGenericAdviceOnly ||
    retrievalResult?.faqVerificationStatus === 'verification_incomplete' ||
    retrievalResult?.faqVerificationStatus === 'no_doc_corroboration';
  const effectiveAnchorMap = suppressPrivateDocCitations ? undefined : anchorMap;
  const hasRetrievalSource =
    !isUser &&
    !isGenericAdviceOnly &&
    (retrievalToolCalls.length > 0 ||
      (Boolean(message.retrievalResult) && citedDocumentsStats.documentCount > 0));
  const effectiveRetrievalUsage =
    !isUser ? (message.retrievalUsage ?? message.retrievalResult?.retrievalUsage) : undefined;

  // 接力：仅非流式、非空的 AI 助手回答可发起（REQ-007）
  const currentModel = useChatStore((s) => s.model);
  const currentProvider = useChatStore((s) => s.provider);
  const agentModeEnabled = useSettingsStore((s) => s.agentModeEnabled);
  // 增量补查入口判定（ADR-0104）：响应式订阅末条 assistant id 与全局 isLoading，保证其他气泡开始时按钮即时消失
  const lastAssistantMessageId = useChatStore((s) => {
    for (const m of [...s.messages].reverse()) {
      if (m.role === 'assistant') return m.id;
    }
    return null;
  });
  const globalIsLoading = useChatStore((s) => s.isLoading);
  const activeCapabilityPackKey = useChatStore((s) => s.activeCapabilityPackKey);
  const allArtifacts = useChatStore((s) => s.artifacts);
  const followUpProps = useMemo(() => {
    const canFollowUpResearch = hasResearchEvidenceGap(message, {
      isAgentMode: agentModeEnabled || activeCapabilityPackKey === 'deep-research',
      isLastAssistant: lastAssistantMessageId === message.id,
      isStreaming,
      isLoading: globalIsLoading,
    });
    if (!canFollowUpResearch) return { canFollowUpResearch: false as const };
    const gapTitles = message.plan ? collectEvidenceGapStepTitles(message.plan) : [];
    const target = resolveResearchFollowUpArtifactTarget(message, allArtifacts);
    return {
      canFollowUpResearch: true as const,
      followUpGapTitles: gapTitles,
      followUpTargetNotice: target.canPatchInPlace
        ? '将更新右侧工作台原报告'
        : '将生成一份整合补充后的新版报告',
    };
  }, [
    message,
    agentModeEnabled,
    activeCapabilityPackKey,
    lastAssistantMessageId,
    isStreaming,
    globalIsLoading,
    allArtifacts,
  ]);
  const handleFollowUpResearch = useCallback((id: string) => {
    void useChatStore.getState().startResearchFollowUp(id);
  }, []);
  const {
    provider: resolvedProvider,
    modelName: resolvedModel,
    displayLabel: resolvedModelLabel,
    sourceModel: resolvedSourceModel,
  } = resolveMessageBrand(message, {
    agentModeEnabled,
    currentProvider,
    currentModel,
  });
  const canRelay = !isUser && !isStreaming && !isAwaitingFirstByte && message.content.trim().length > 0;
  // 气泡容器 ref：用于判定用户是否在气泡内选中了片段（REQ-009 选区优先）
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const relay = useRelayLauncher({
    sourceType: 'text',
    selectionRootRef: bubbleRef,
    disabledReason: !canRelay
      ? isStreaming || isAwaitingFirstByte
        ? RELAY_COPY.disabled.generating
        : RELAY_COPY.disabled.empty
      : undefined,
    buildItem: ({ selectedText }) => {
      if (!canRelay) return null;
      // 选区片段优先；否则回退到完整回答
      const snapshot = selectedText ?? message.content;
      const partial: Omit<RelayReferenceItem, 'id' | 'createdAt'> = {
        sourceModule: 'chat',
        sourceType: 'text',
        sourceId: message.id,
        sourceTitle: snapshot.slice(0, 30) || '对话回答',
        sourceModel: resolvedSourceModel,
        snapshotText: snapshot,
      };
      return partial;
    },
  });

  const handleCopy = useCallback(() => {
    const textToCopy =
      message.content ||
      (message.approval
        ? (message.approval.execution?.sentText ??
          extractApprovalPreviewText(message.approval.params, message.approval.host) ??
          '')
        : '');
    navigator.clipboard.writeText(textToCopy);
  }, [message.content, message.approval]);

  return (
    <div
      className={cn(
        'flex w-full mb-6 animate-in fade-in-0 slide-in-from-bottom-2 duration-fast ease-out-expo',
        isUser ? 'justify-end' : 'justify-start'
      )}
    >
      <div
        className={cn(
          'flex w-full flex-col gap-2 md:gap-4',
          isUser ? 'items-end md:items-start md:flex-row-reverse' : 'items-start md:flex-row'
        )}
      >
        {/* 头像 */}
        {isUser ? (
          <UserAvatar />
        ) : (
          <AIAvatar
            phase={
              isAwaitingFirstByte || (isStreaming && !message.content)
                ? 'thinking'
                : isStreaming
                  ? 'streaming'
                  : 'idle'
            }
            provider={resolvedProvider}
            modelName={resolvedModel}
            label={resolvedModelLabel}
          />
        )}

        {/* 内容 */}
        <div
          className={cn(
            'relative group flex flex-col min-w-0',
            isUser ? 'items-end w-full md:max-w-[80%]' : 'w-full flex-1 max-w-full'
          )}
        >
          {/* 用户名/角色 */}
          <div
            className={cn(
              'flex items-center gap-2 mb-1.5 px-1 text-xs text-slate-400 dark:text-slate-500',
              isUser ? 'self-end md:flex-row-reverse' : 'self-start'
            )}
          >
            <span className={cn('font-medium', isAwaitingFirstByte ? 'text-[#4a72f5] dark:text-[#7d98ff]' : '')}>
              {isUser ? '用户' : isAwaitingFirstByte ? 'AI 思考中...' : 'AI 助手'}
            </span>
          </div>

          {/* 消息气泡 */}
          <div
            ref={bubbleRef}
            onContextMenu={!isUser ? relay.onContextMenu : undefined}
            {...(!isUser ? relay.longPressProps : {})}
            className={cn(
              'max-w-full min-w-0 break-words rounded-[22px] px-[18px] py-[14px] text-[14.5px] leading-[1.72]',
              isUser
                ? 'w-full rounded-tr-[8px] bg-[linear-gradient(135deg,#4a72f5_0%,#5d84fb_56%,#64c7ea_100%)] text-white shadow-[0_12px_26px_-12px_rgba(74,114,245,0.45)] md:w-fit'
                : 'rounded-tl-[8px] border border-slate-900/[0.08] bg-white text-slate-900 shadow-[0_10px_26px_-14px_rgba(15,23,42,0.08)] dark:border-white/[0.09] dark:bg-[#121826] dark:text-slate-100',
              isAwaitingFirstByte ? 'w-full max-w-[460px]' : ''
            )}
          >
            {isUser ? (
              <>
                {/* 用户消息：先显示附件，再显示文本 */}
                {hasAttachments && <AttachmentList attachments={message.attachments} />}
                {message.content && <div className="whitespace-pre-wrap">{message.content}</div>}
              </>
            ) : (
              <div className="markdown-body prose max-w-none prose-p:leading-7 prose-p:text-slate-700 prose-headings:font-heading prose-headings:text-slate-900 prose-strong:text-slate-900 prose-pre:rounded-2xl prose-pre:border prose-pre:border-slate-200 prose-pre:p-0 dark:prose-invert dark:prose-p:text-slate-200 dark:prose-headings:text-white dark:prose-strong:text-white dark:prose-pre:border-slate-700">
                {/* 智能体执行计划与阶段检查点 (AGENT-PLAN-DAG / ADR-0038) */}
                {message.plan && (
                  <AgentPlanCard
                    messageId={message.id}
                    plan={message.plan}
                    isStreaming={isStreaming}
                    canFollowUpResearch={followUpProps.canFollowUpResearch}
                    followUpGapTitles={followUpProps.followUpGapTitles}
                    followUpTargetNotice={followUpProps.followUpTargetNotice}
                    onFollowUpResearch={handleFollowUpResearch}
                  />
                )}
                {/* 写操作审批卡片 (AGENT-HITL-ACTION / ADR-0041 / ADR-0092)：确认在原卡就地闭环，拒绝为纯前端终止 */}
                {message.approval && (
                  <ApprovalCard
                    approval={message.approval}
                    onConfirm={(_callId, options) =>
                      useChatStore.getState().confirmApproval(message.id, options)
                    }
                    onReject={() => useChatStore.getState().rejectApproval(message.id)}
                    onResendFeishu={(editedText) =>
                      useChatStore.getState().resendFeishuApproval(message.id, editedText)
                    }
                    onEditResend={() => {
                      const approval = message.approval!;
                      const isFeishu = isFeishuHostClient(approval.host);
                      const toolLabel = approval.toolDisplayName?.trim() || approval.toolName;
                      const draftPrompt = isFeishu
                        ? '请根据我的要求重新整理并向飞书群发送一条新消息（不会覆盖已送达的那条）：'
                        : `请调整后重新调用工具「${toolLabel}」执行一次新请求：`;
                      useChatStore.getState().requestInputDraft(draftPrompt);
                      toast.info('已将改写提示填入下方输入框');
                    }}
                  />
                )}
                {/* 思考块位于气泡内、正文上方；无推理内容时整棵子树不渲染（讯飞模型/无推理轮次自然退化） */}
                {hasReasoning && (
                  <ThinkingBlock
                    reasoning={message.reasoningContent ?? ''}
                    durationMs={message.reasoningDurationMs}
                    defaultExpanded={isStreaming && !message.content}
                    isStreaming={isStreaming}
                  />
                )}
                {/* agent 过程卡片：位于气泡内、正文上方；复用思考块同一套折叠时序。
                    非 agent 轮次无 toolCalls/agentNotes，整棵子树不渲染（降级无感知） */}
                {hasAgentTrace && (
                  <AgentTrace
                    toolCalls={visibleToolCalls}
                    agentNotes={message.agentNotes}
                    isStreaming={isStreaming}
                    isComposingReport={isComposingReport}
                  />
                )}
                {/* 工具产出附件（当前仅生成图片）：按时间序位于过程卡片之后、正文之前 */}
                {hasAttachments && <AttachmentList attachments={message.attachments} />}
                {/* 重连提示必须在流式期间也可见（ADR-0061 / 工单 04） */}
                {message.reconnectingAttempt ? (
                  <div className="mt-2 flex items-center gap-1.5 text-xs text-day-muted dark:text-slate-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>正在重新连接（第 {message.reconnectingAttempt} 次）…</span>
                  </div>
                ) : null}
                {isAwaitingFirstByte ? (
                  <ThinkingIndicator modelLabel={resolvedModelLabel} />
                ) : isStreaming ? (
                  // 推理阶段（无正文）此处渲染为空，流式光标由思考块内部承担
                  message.content ? (
                    <StreamingContent
                      content={message.content}
                      anchorMap={effectiveAnchorMap}
                      onOpenCitation={onOpenCitation}
                    />
                  ) : null
                ) : (
                  <>
                    <MarkdownContent
                      content={message.content}
                      anchorMap={effectiveAnchorMap}
                      onOpenCitation={onOpenCitation}
                    />
                    {message.truncationWarning && (
                      <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
                        {message.truncationWarning}
                      </div>
                    )}
                    {message.runReconnectFailed && message.runId && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-amber-600 dark:text-amber-400">
                        <AlertCircle className="h-3 w-3" />
                        <span>连接中断，任务可能仍在后台执行</span>
                        <button
                          type="button"
                          onClick={() =>
                            void useChatStore
                              .getState()
                              .attachAgentRun(message.runId!, message.id)
                          }
                          className="inline-flex min-h-[44px] items-center px-1 underline underline-offset-2"
                        >
                          重新连接
                        </button>
                        <button
                          type="button"
                          onClick={() => useChatStore.getState().stop()}
                          className="inline-flex min-h-[44px] items-center px-1 underline underline-offset-2"
                        >
                          停止
                        </button>
                      </div>
                    )}
                    {message.runUnavailable && (
                      <div
                        data-testid="run-unrecoverable-notice"
                        className="mt-2 flex flex-wrap items-center gap-2 text-xs text-amber-600 dark:text-amber-400"
                      >
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>原任务不可恢复</span>
                        <span aria-hidden="true">·</span>
                        <span>回答未完成</span>
                        {onRegenerate && (
                          <button
                            type="button"
                            onClick={handleRequestRegenerate}
                            className="inline-flex min-h-[44px] items-center px-1 underline underline-offset-2"
                          >
                            重新生成
                          </button>
                        )}
                      </div>
                    )}
                    {!isUser && message.evidenceGap?.partial && (
                      <div
                        data-testid="evidence-gap-notice"
                        className="mt-2 flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-200"
                      >
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="break-words">
                          部分缺证
                          {message.evidenceGap.missingSummary
                            ? ` · ${message.evidenceGap.missingSummary}`
                            : ''}
                        </span>
                      </div>
                    )}
                    {(() => {
                      const effectiveState =
                        message.deliveryState ??
                        (message.stopped && !message.runUnavailable
                          ? message.stopUnconfirmed
                            ? 'stop_requested'
                            : 'stopped'
                          : message.failed && !message.runReconnectFailed
                            ? 'incomplete'
                            : undefined);

                      if (effectiveState === 'stop_requested' && !message.runUnavailable) {
                        return (
                          <div className="mt-2 flex items-center gap-1.5 text-xs text-day-muted dark:text-slate-400">
                            <Square className="h-3 w-3 shrink-0" />
                            <span>已请求停止 · 后台可能仍在继续，费用以实际用量为准</span>
                          </div>
                        );
                      }

                      if (effectiveState === 'stopped' && !message.runUnavailable) {
                        return (
                          <div className="mt-2 flex items-center gap-1.5 text-xs text-day-muted dark:text-slate-400">
                            <Square className="h-3 w-3 shrink-0" />
                            <span>{message.content ? '已停止' : '已停止 · 未生成内容'}</span>
                          </div>
                        );
                      }

                      if (effectiveState === 'incomplete' && !message.runReconnectFailed && !message.runUnavailable) {
                        return (
                          <div className="mt-2 flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400">
                            <AlertCircle className="h-3 w-3 shrink-0" />
                            <span>回答未完成</span>
                          </div>
                        );
                      }

                      return null;
                    })()}
                    {message.usage && (
                      <div className="mt-2 text-xs text-muted-foreground">
                        {formatUsageText(message.usage)}
                      </div>
                    )}
                    {/* 独立检索用量行（工单 17：与模型生成用量分开呈现，免生成直出明确标示） */}
                    {effectiveRetrievalUsage && (
                      <div
                        data-testid="retrieval-usage-meta"
                        className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums"
                      >
                        <span>
                          检索用量：查 {effectiveRetrievalUsage.queriedKnowledgeBaseCount} 个库
                          {effectiveRetrievalUsage.embeddingCalls > 0
                            ? ` · 向量 ${effectiveRetrievalUsage.embeddingCalls} 次`
                            : ''}
                          {effectiveRetrievalUsage.rerankCalls > 0
                            ? ` · 精排 ${effectiveRetrievalUsage.rerankCalls} 次`
                            : ''}
                          {` · ${effectiveRetrievalUsage.durationMs} ms`}
                        </span>
                        {!effectiveRetrievalUsage.generationBilled && (
                          <span className="font-medium text-foreground">
                            免生成直出 · 未计模型生成费
                          </span>
                        )}
                      </div>
                    )}
                    {/* 首层检索状态条（工单 17：与回答完成状态物理分离，移动端自然换行） */}
                    {retrievalResult && (
                      <div
                        data-testid="retrieval-result-summary"
                        data-status={retrievalResult.overallStatus}
                        className={cn(
                          'mt-2 flex flex-col gap-1 rounded-xl border px-3 py-2 text-xs break-words',
                          retrievalResult.overallStatus === 'all_failed' ||
                            retrievalResult.overallStatus === 'scope_invalid'
                            ? 'border-destructive/30 bg-destructive/10 text-destructive'
                            : retrievalResult.overallStatus === 'partial_failed'
                              ? 'border-border bg-muted/60 text-foreground'
                              : 'border-border bg-muted/40 text-muted-foreground'
                        )}
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-medium text-foreground">
                            检索状态：{retrievalResult.statusLabel}
                          </span>
                          <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
                            {retrievalResult.scopeMode === 'skipped'
                              ? '跳过检索'
                              : retrievalResult.scopeMode === 'auto'
                                ? '自动范围'
                                : '指定范围'}
                          </span>
                        </div>
                        {retrievalResult.actualKnowledgeBases.length > 0 && (
                          <div className="text-muted-foreground">
                            实际查询：{retrievalResult.actualKnowledgeBases.map((kb) => kb.name ?? kb.id).join('、')}
                          </div>
                        )}
                        {retrievalResult.adoptedFaqs && retrievalResult.adoptedFaqs.length > 0 && (
                          <div className="text-foreground">
                            标准问答（不计入引用文档数）：
                            {retrievalResult.adoptedFaqs
                              .map((f) => `「${f.question}」${f.adopted ? '（已采用）' : '（候选）'}`)
                              .join('、')}
                          </div>
                        )}
                        {retrievalResult.hasCompetingFaqs && (
                          <div className="font-medium text-destructive">
                            检测到存在答案差异的标准问答候选，已交由模型并列说明。
                          </div>
                        )}
                        {retrievalResult.perKnowledgeBase
                          .filter(
                            (kb) =>
                              kb.status === 'all_failed' ||
                              kb.status === 'partial_failed' ||
                              kb.status === 'scope_invalid'
                          )
                          .map((kb) => (
                            <div key={kb.knowledgeBaseId} className="text-destructive">
                              未完成核实：{kb.knowledgeBaseName ?? kb.knowledgeBaseId}
                              {kb.errorReason ? `（${kb.errorReason}）` : ''}
                            </div>
                          ))}
                        {retrievalResult.relaxationNotices?.map((notice, idx) => (
                          <div key={`relax-${idx}`} className="text-foreground">
                            条件调整：{notice}
                          </div>
                        ))}
                        {retrievalResult.cannotComplyNotice && (
                          <div className="font-medium text-destructive">
                            {retrievalResult.cannotComplyNotice}
                          </div>
                        )}
                        {retrievalResult.faqVerificationStatus === 'verification_incomplete' && (
                          <div className="font-medium text-destructive">
                            核验未完成
                            {retrievalResult.faqVerificationReason
                              ? `：${retrievalResult.faqVerificationReason}`
                              : ''}
                          </div>
                        )}
                        {retrievalResult.faqVerificationStatus === 'no_doc_corroboration' && (
                          <div className="font-medium text-foreground">
                            本轮未找到文档正文佐证
                          </div>
                        )}
                        {retrievalResult.faqFailureReason && (
                          <div className="text-destructive">
                            标准问答通道故障：{retrievalResult.faqFailureReason}
                          </div>
                        )}
                        {retrievalResult.genericAdviceOnly && (
                          <div className="font-medium text-foreground">
                            通用建议（未引用私有知识库）
                          </div>
                        )}
                      </div>
                    )}
                    {/* 未决依据冲突首层提示（工单 18） */}
                    {retrievalResult?.conflictSummary?.status === 'unresolved' && (
                      <div
                        data-testid="retrieval-conflict-notice"
                        className="mt-2 flex flex-col gap-1.5 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive break-words"
                      >
                        <div className="font-semibold">
                          检测到未决依据冲突：{retrievalResult.conflictSummary.reason}
                        </div>
                        <div className="flex flex-col gap-1">
                          {retrievalResult.conflictSummary.candidates.map((candidate, idx) => (
                            <div key={`conflict-cand-${idx}`} className="text-foreground">
                              [{candidate.sourceType === 'faq' ? '标准问答' : '文档正文'}] {candidate.label}：
                              {candidate.summary}
                            </div>
                          ))}
                        </div>
                        {retrievalResult.conflictSummary.followUpQuestions.length > 0 && (
                          <div className="text-foreground">
                            建议确认：
                            {retrievalResult.conflictSummary.followUpQuestions.join('；')}
                          </div>
                        )}
                        <div className="text-muted-foreground">
                          已暂停本问题自动直出，未修改或停用任何标准问答条目
                        </div>
                      </div>
                    )}
                    {/* 知识库检索来源元信息行（QA-004 / 工单 10） */}
                    {hasRetrievalSource && (
                      <div
                        data-testid="retrieval-source-meta"
                        className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-primary font-medium"
                      >
                        <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          已参考知识库来源
                          {citedDocumentsStats.documentCount > 0
                            ? ` · 实际引用 ${citedDocumentsStats.documentCount} 篇文档（${citedDocumentsStats.citationCount} 处引用）`
                            : ''}
                        </span>
                      </div>
                    )}
                    {/* 消息来源核验状态提示（工单 06 / ADR-0106）：保留旧回答正文，不误报未核验为删除 */}
                    {!isUser && message.provenanceStatus === 'unverifiable' && (
                      <div
                        data-testid="provenance-unverifiable-notice"
                        className="mt-2 flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-200"
                      >
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>来源无法核验</span>
                      </div>
                    )}
                    {!isUser && message.provenanceStatus === 'invalidated' && (
                      <div
                        data-testid="provenance-invalidated-notice"
                        className="mt-2 flex items-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
                      >
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>引用来源已删除或失效</span>
                      </div>
                    )}
                    {/* 知识库引用来源折叠卡片 (ADR-0025 / 工单 10 / 工单 22) */}
                    {!isUser &&
                      !suppressPrivateDocCitations &&
                      ((message.citations && Object.keys(message.citations).length > 0) ||
                        Boolean(message.claimGrounding)) && (
                        <CitationReferenceCard
                          citations={message.citations ?? {}}
                          answerText={message.content}
                          claimGrounding={message.claimGrounding}
                          onSelectCitation={onOpenCitation}
                        />
                      )}
                    {/* 不可变当轮诊断与单列分库补查面板（工单 18 / 工单 19） */}
                    {retrievalResult && (
                      <TurnDiagnosticsPanel
                        messageId={message.id}
                        retrievalResult={retrievalResult}
                        retrievalRetries={message.retrievalRetries}
                        hasEvidenceGap={Boolean(message.evidenceGap?.partial)}
                        onRetryRetrieval={onRetryRetrieval}
                        onSupplementFromRetry={onSupplementFromRetry}
                        onRequestGenericAdvice={onRequestGenericAdvice}
                        onOpenCitation={onOpenCitation}
                      />
                    )}
                  </>
                )}
                {/* 关联产物卡片清单（ADR-0015） */}
                {message.artifactIds && message.artifactIds.length > 0 && (
                  <div className="mt-3 flex flex-col gap-2">
                    {message.artifactIds.map((artId) => (
                      <ArtifactCard key={artId} artifactId={artId} />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 本条消息多次独立入库的核验与切库追问结果列表（工单 25 / ADR-0107） */}
          {!isUser && depositResults.length > 0 && (
            <div data-testid="message-deposit-results" className="mt-2 flex flex-col gap-2">
              {depositResults.map((record) => (
                <DepositResultPanel
                  key={record.intentId}
                  record={record}
                  autoVerify={!distillDialogOpen}
                  onRecordChange={handleDepositStateChange}
                />
              ))}
            </div>
          )}

          {/* 操作按钮 - 同时显示给用户和 AI，但在流式传输期间不显示 */}
          {!isStreaming && !isAwaitingFirstByte && (
            <ActionButtons
              onCopy={handleCopy}
              onRegenerate={onRegenerate ? handleRequestRegenerate : undefined}
              onDistillFaq={!isUser && message.content.trim().length > 0 ? () => setDistillDialogOpen(true) : undefined}
              onPushToFeishu={
                !isUser && onPushToFeishu && message.content.trim().length > 0
                  ? () => onPushToFeishu(message)
                  : undefined
              }
              isUser={isUser}
              relay={
                !isUser
                  ? {
                      disabled: relay.disabled,
                      disabledReason: relay.disabledReason,
                      onOpen: relay.openAtTrigger,
                      triggerRef: relay.triggerRef,
                    }
                  : undefined
              }
            />
          )}
        </div>
      </div>

      {/* 提炼为知识库 FAQ 弹窗 (ADR-0034 / ADR-0107 / 工单 24) */}
      {!isUser && (
        <DistillFaqDialog
          open={distillDialogOpen}
          onOpenChange={setDistillDialogOpen}
          userQuery={previousUserQuery || message.content}
          aiResponse={message.content}
          sessionId={activeConversationId}
          sourceMessage={message}
          onDepositSaved={handleDepositSaved}
          onDepositStateChange={handleDepositStateChange}
        />
      )}

      {/* 重新生成新用量确认弹窗（工单 02） */}
      {!isUser && onRegenerate && (
        <Dialog open={regenerateConfirmOpen} onOpenChange={setRegenerateConfirmOpen}>
          <DialogContent className="max-w-sm rounded-2xl">
            <DialogHeader>
              <DialogTitle>重新生成回答</DialogTitle>
              <DialogDescription>
                重新生成将发起新请求，并可能产生新的用量费用。是否继续？
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setRegenerateConfirmOpen(false)}
                className="min-h-[44px] min-w-[44px] rounded-xl"
              >
                取消
              </Button>
              <Button
                type="button"
                onClick={handleConfirmRegenerate}
                className="min-h-[44px] min-w-[44px] rounded-xl"
              >
                确认重新生成
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* 接力菜单（显式按钮/右键/长按复用同一菜单） */}
      {!isUser && (
        <RelayMenu
          open={relay.menuOpen}
          onOpenChange={relay.setMenuOpen}
          targets={relay.targets}
          onSelect={relay.onSelect}
          anchorPoint={relay.anchorPoint}
          triggerRef={relay.triggerRef}
        />
      )}
    </div>
  );
});
