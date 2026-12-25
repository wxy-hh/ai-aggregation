'use client';

/**
 * 写操作审批卡片（AGENT-HITL-ACTION / ADR-0041 / ADR-0092）
 *
 * 职责：
 * 1. 待确认态：展示工具友好名、目标域名、10 分钟倒计时、完整可读正文预览；
 *    对飞书纯文本工具开放「编辑内容」就地微调与实时 20 KB UTF-8 字节计数；
 * 2. 单步终态流转（A1）：确认后在原卡就地流转 executing → succeeded / failed，
 *    展示人话回执、发送时间与耗时，将原始摘要与技术参数收纳至默认折叠的「技术详情」；
 * 3. 已送达/失败后补发（B1）：飞书工具支持卡内直接带原文「修改并再发一条」（0 模型直发）
 *    并保留「让 AI 重新改写」回到对话输入框，所有二次外发均带显式不覆盖提示（ADR-0083）。
 */

import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Pencil,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  FEISHU_DRAFT_MAX_BYTES,
  extractApprovalPreviewText,
  isFeishuEditableApproval,
  measureFeishuDraftPayloadBytes,
  resolveApprovalStatus,
  type MessageApproval,
} from '@/lib/agent/approval-display';
import { canonicalizeApprovalParams } from '@/lib/agent/approval-display';
import { formatSingleDuration } from '@/components/chat/agent-trace-summary';
import { MCP_MAX_APPROVAL_PARAM_CHARS } from '@/lib/agent/mcp/contracts';

export interface ApprovalCardProps {
  approval: MessageApproval;
  /** 用户点击「确认执行」，入参为被暂停的调用 ID 与可选就地编辑正文；返回 'skipped' 时解除锁定 */
  onConfirm: (callId: string, options?: { editedText?: string }) => unknown;
  /** 用户点击「拒绝」，入参为被暂停的调用 ID；返回 'skipped' 时解除锁定 */
  onReject: (callId: string) => unknown;
  /** 飞书已送达或失败后的直发补发（0 模型调用，经 /api/chat/feishu-resend） */
  onResendFeishu?: (editedText: string) => Promise<{ ok: boolean; summary: string }>;
  /** 点击将引导文本写入底部输入框（通用 Webhook 重发，或飞书面板内「让 AI 重新改写」） */
  onEditResend?: () => void;
}

/** Webhook URL 凭证段脱敏：把 path 中的长凭证段打码（如 .../hook/1a47****） */
export function redactWebhookToken(url: string): string {
  return url.replace(/\/([0-9a-fA-F-]{8,})(?=\/|$)/g, (_, token: string) => `/${token.slice(0, 4)}****`);
}

/** 参数值展示：字符串原样，其余转 JSON 文本；疑似 URL 的值走凭证脱敏 */
function formatParamValue(value: unknown): string {
  const raw = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  return /^https?:\/\//i.test(raw) ? redactWebhookToken(raw) : raw;
}

/** 格式化剩余倒计时为 MM:SS（tabular-nums 展示） */
function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** 格式化发送时刻为 HH:mm */
function formatTimeHHMM(timestamp?: number): string | null {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 格式化 UTF-8 字节大小，便于直观感知 20 KB 上限 */
function formatBytesDisplay(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function ApprovalCard({
  approval,
  onConfirm,
  onReject,
  onResendFeishu,
  onEditResend,
}: ApprovalCardProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const status = resolveApprovalStatus(approval, nowMs);
  // 点击后立即锁定：快速连点或重复触发只放行第一次（服务端另有一次性凭证兜底）
  const [submitted, setSubmitted] = useState(false);
  const lockRef = useRef(false);

  const initialPreviewText = extractApprovalPreviewText(approval.params, approval.host);
  const canInlineFeishu = isFeishuEditableApproval(approval);
  const displayToolName = approval.toolDisplayName?.trim() || approval.toolName;

  // 发前就地微调状态（仅飞书纯文本可用；默认只读展示，点击「编辑内容」后激活）
  const [isEditingBeforeSend, setIsEditingBeforeSend] = useState(false);
  const [draftText, setDraftText] = useState(initialPreviewText || '');
  const prevCallIdRef = useRef(approval.callId);

  // 已确认单卡折叠区控制：发送正文与技术细节默认收起，保持气泡清爽
  const [contentExpanded, setContentExpanded] = useState(false);
  const [techExpanded, setTechExpanded] = useState(false);

  // 已送达/失败后补发编辑面板状态
  const [resendPanelOpen, setResendPanelOpen] = useState(false);
  const [resendDraft, setResendDraft] = useState('');
  const [resending, setResending] = useState(false);
  const [resendFeedback, setResendFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [expandedResendIds, setExpandedResendIds] = useState<Record<string, boolean>>({});

  // 待确认状态下每秒刷新一次倒计时，到达过期时间后自动切换为已失效态
  useEffect(() => {
    if (status !== 'pending') return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [status, approval.expiresAt]);

  // 状态离开待确认后解锁并收起发前编辑态；若回退为待确认可继续操作
  useEffect(() => {
    if (status !== 'pending') {
      lockRef.current = false;
      setSubmitted(false);
      setIsEditingBeforeSend(false);
    }
  }, [status]);

  // 仅当审批卡切换为新 callId 时复位发前草稿
  useEffect(() => {
    if (prevCallIdRef.current === approval.callId) return;
    prevCallIdRef.current = approval.callId;
    setDraftText(extractApprovalPreviewText(approval.params, approval.host) || '');
    setIsEditingBeforeSend(false);
  }, [approval.callId, approval.params, approval.host]);

  const handleReject = () => {
    if (lockRef.current) return;
    lockRef.current = true;
    setSubmitted(true);
    void Promise.resolve(onReject(approval.callId)).then((result) => {
      if (result === 'skipped') {
        lockRef.current = false;
        setSubmitted(false);
      }
    });
  };

  const handleConfirm = () => {
    if (lockRef.current) return;
    lockRef.current = true;
    setSubmitted(true);
    const hasEdited =
      canInlineFeishu &&
      initialPreviewText !== null &&
      draftText !== initialPreviewText &&
      draftText.trim().length > 0;
    const actionPromise = hasEdited
      ? Promise.resolve(onConfirm(approval.callId, { editedText: draftText }))
      : Promise.resolve(onConfirm(approval.callId));

    void actionPromise.then((result) => {
      if (result === 'skipped') {
        lockRef.current = false;
        setSubmitted(false);
      }
    });
  };

  const entries = Object.entries(approval.params);
  const remainingMs = Math.max(0, approval.expiresAt - nowMs);
  const exceedsParamLimit =
    Boolean(approval.serverName) &&
    canonicalizeApprovalParams(approval.params).length > MCP_MAX_APPROVAL_PARAM_CHARS;

  // 发前编辑字节测算与阻断条件
  const draftBytes =
    canInlineFeishu && initialPreviewText !== null
      ? measureFeishuDraftPayloadBytes(approval.params, draftText)
      : 0;
  const draftEmpty =
    canInlineFeishu && initialPreviewText !== null && draftText.trim().length === 0;
  const draftTooLarge = canInlineFeishu && draftBytes > FEISHU_DRAFT_MAX_BYTES;
  const hasDraftModification =
    canInlineFeishu && initialPreviewText !== null && draftText !== initialPreviewText;

  // 已确认态展示的实际正文：优先最新一次成功补发/主回执文本，回退当前预览文本
  const lastSuccessfulResend = [...(approval.resends ?? [])]
    .reverse()
    .find((r) => r.status === 'succeeded');
  const latestSentText =
    lastSuccessfulResend?.text ??
    approval.execution?.sentText ??
    approval.resends?.[approval.resends.length - 1]?.text ??
    initialPreviewText ??
    '';

  const resendBytes =
    canInlineFeishu && resendPanelOpen
      ? measureFeishuDraftPayloadBytes(approval.params, resendDraft)
      : 0;
  const resendEmpty = resendDraft.trim().length === 0;
  const resendTooLarge = resendBytes > FEISHU_DRAFT_MAX_BYTES;

  const openResendPanel = () => {
    setResendDraft(latestSentText);
    setResendFeedback(null);
    setResendPanelOpen(true);
  };

  const handleResendSubmit = async () => {
    if (!onResendFeishu || resending || resendEmpty || resendTooLarge) return;
    setResending(true);
    setResendFeedback(null);
    try {
      const result = await onResendFeishu(resendDraft);
      if (result.ok) {
        setResendPanelOpen(false);
        setResendFeedback(null);
      } else {
        setResendFeedback({ ok: false, message: result.summary || '发送失败，请调整后重试' });
      }
    } finally {
      setResending(false);
    }
  };

  const execution = approval.execution;
  const executionState = execution?.state;
  const isExecuting = status === 'confirmed' && executionState === 'executing';
  const isFailed = status === 'confirmed' && executionState === 'failed';
  const durationLabel = formatSingleDuration(execution?.durationMs);
  const completedTimeLabel = formatTimeHHMM(execution?.completedAt);

  return (
    <div
      data-testid="approval-card"
      data-status={status}
      className="not-prose my-2 w-full max-w-full rounded-2xl border border-border bg-white p-4 dark:bg-slate-800"
    >
      {/* 卡片头部：随终态切换，待确认态保留安全确认提示，确认后收敛为人话状态 */}
      {status === 'pending' && (
        <div className="flex items-start gap-2">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="text-sm font-semibold text-foreground">需要你确认的操作</p>
                {approval.serverName && (
                  <span className="shrink-0 whitespace-nowrap rounded bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                    [MCP: {approval.serverName}]
                  </span>
                )}
              </div>
              <span
                data-testid="approval-countdown"
                className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
              >
                <Clock className="h-3 w-3" aria-hidden="true" />
                <span>剩余 {formatCountdown(remainingMs)}</span>
              </span>
            </div>
            <p className="mt-0.5 text-xs text-day-muted dark:text-slate-400">
              智能体想调用下面的工具，确认前不会向外部发送任何请求（审批 10 分钟内有效）。
            </p>
          </div>
        </div>
      )}

      {/* 待确认 / 已拒绝 / 已失效 展示工具目标信息与参数预览 */}
      {status !== 'confirmed' && (
        <>
          <dl className="mt-3 space-y-1.5 text-sm">
            {approval.serverName && (
              <div className="flex flex-wrap gap-x-2">
                <dt className="text-day-muted dark:text-slate-400">MCP 服务</dt>
                <dd className="min-w-0 break-all font-medium text-foreground">{approval.serverName}</dd>
              </div>
            )}
            <div className="flex flex-wrap gap-x-2">
              <dt className="text-day-muted dark:text-slate-400">工具</dt>
              <dd className="min-w-0 break-all font-medium text-foreground">{displayToolName}</dd>
            </div>
            <div className="flex flex-wrap gap-x-2">
              <dt className="text-day-muted dark:text-slate-400">目标域名</dt>
              <dd className="min-w-0 break-all font-medium text-foreground">{approval.host}</dd>
            </div>
          </dl>

          {initialPreviewText !== null ? (
            <div
              data-testid="approval-preview-text"
              className="mt-3 rounded-xl border border-border/60 bg-muted/50 p-3"
            >
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-day-muted dark:text-slate-400">
                    收件人将看到
                  </span>
                  {hasDraftModification && (
                    <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                      已修改
                    </span>
                  )}
                </div>
                {status === 'pending' && canInlineFeishu && (
                  <div className="flex items-center gap-1.5">
                    {hasDraftModification && (
                      <button
                        type="button"
                        data-testid="approval-edit-reset"
                        onClick={() => setDraftText(initialPreviewText)}
                        className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-xs text-day-muted transition-colors hover:bg-background/80 hover:text-foreground dark:text-slate-400"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>恢复默认</span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="approval-edit-inline"
                      onClick={() => setIsEditingBeforeSend((prev) => !prev)}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-xs font-medium text-primary transition-colors hover:bg-background/80"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{isEditingBeforeSend ? '完成编辑' : '编辑内容'}</span>
                    </button>
                  </div>
                )}
              </div>

              {isEditingBeforeSend && status === 'pending' && canInlineFeishu ? (
                <div className="space-y-2">
                  <Textarea
                    data-testid="approval-edit-textarea"
                    aria-label="编辑将发送到飞书的正文"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    rows={8}
                    className={cn(
                      'custom-scrollbar min-h-[160px] max-h-80 resize-y bg-white/90 text-sm leading-relaxed dark:bg-slate-900/90',
                      (draftTooLarge || draftEmpty) && 'border-destructive/60 focus-visible:ring-destructive/40'
                    )}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span
                      className={cn(
                        draftEmpty || draftTooLarge
                          ? 'text-destructive font-medium'
                          : 'text-day-muted dark:text-slate-400'
                      )}
                    >
                      {draftEmpty
                        ? '发送内容不能为空'
                        : draftTooLarge
                          ? '已超过飞书 20 KB 上限，请精简后再确认'
                          : '修改仅作用于本次待发送正文，确认后直接按改后内容发出'}
                    </span>
                    <span
                      data-testid="approval-edit-bytes"
                      className={cn(
                        'tabular-nums font-medium',
                        draftTooLarge ? 'text-destructive' : 'text-day-muted dark:text-slate-400'
                      )}
                    >
                      {formatBytesDisplay(draftBytes)} / 20 KB
                    </span>
                  </div>
                </div>
              ) : (
                <div className="custom-scrollbar max-h-80 overflow-y-auto sm:max-h-96">
                  {draftEmpty ? (
                    <p
                      data-testid="approval-edit-empty-warning"
                      className="text-xs font-medium text-destructive"
                    >
                      发送内容不能为空，请点击「编辑内容」补充或「恢复默认」
                    </p>
                  ) : (
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                      {hasDraftModification ? draftText : initialPreviewText}
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            entries.length > 0 && (
              <div className="custom-scrollbar mt-3 max-h-80 overflow-y-auto rounded-xl bg-muted/50 p-3">
                <p className="mb-1.5 text-xs text-day-muted dark:text-slate-400">参数</p>
                <dl className="space-y-1.5 text-sm">
                  {entries.map(([name, value]) => (
                    <div key={name} className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
                      <dt className="shrink-0 text-day-muted dark:text-slate-400">{name}</dt>
                      <dd className="min-w-0 whitespace-pre-wrap break-all text-foreground">
                        {formatParamValue(value)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            )
          )}
        </>
      )}

      {exceedsParamLimit && (
        <p
          data-testid="approval-param-limit-error"
          className="mt-3 rounded-xl border border-amber-200/80 bg-amber-50/80 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300"
        >
          审批参数规范化序列化超过 {MCP_MAX_APPROVAL_PARAM_CHARS.toLocaleString('en-US')} 字符上限，拒绝确认执行，请精简参数后重新发起。
        </p>
      )}

      {status === 'pending' && (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            data-testid="approval-reject"
            className="min-h-[44px] min-w-[44px] sm:min-w-[96px]"
            disabled={submitted}
            onClick={handleReject}
          >
            <X className="mr-1 h-4 w-4" aria-hidden="true" />
            拒绝
          </Button>
          {!exceedsParamLimit && (
            <Button
              type="button"
              data-testid="approval-confirm"
              className="min-h-[44px] min-w-[44px] sm:min-w-[96px]"
              disabled={submitted || draftEmpty || draftTooLarge}
              onClick={handleConfirm}
            >
              <Check className="mr-1 h-4 w-4" aria-hidden="true" />
              确认执行
            </Button>
          )}
        </div>
      )}

      {/* 已确认态（A1 单卡就地闭环：执行中 / 已发送人话回执 / 失败人话回执） */}
      {status === 'confirmed' && (
        <div className="space-y-3">
          {isExecuting ? (
            <div
              data-testid="approval-receipt"
              className="flex items-center gap-2 text-sm font-medium text-foreground"
            >
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
              <span>正在发送到「{displayToolName}」…</span>
            </div>
          ) : isFailed ? (
            <div
              data-testid="approval-receipt"
              className="rounded-xl border border-amber-200/80 bg-amber-50/70 p-3 dark:border-amber-900/50 dark:bg-amber-950/30"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">
                    发送到「{displayToolName}」失败
                  </p>
                  <p className="text-xs leading-relaxed text-amber-800/90 dark:text-amber-300">
                    {execution?.summary || '目标服务返回失败，消息可能未送达。'}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-2 text-[11px] tabular-nums text-amber-700/80 dark:text-amber-400/80">
                    {completedTimeLabel && <span>{completedTimeLabel}</span>}
                    {durationLabel && <span>耗时 {durationLabel}</span>}
                    <span>{approval.host}</span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div data-testid="approval-receipt" className="space-y-1">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {execution
                    ? approval.toolName === 'feishu_create_doc'
                      ? execution.summary?.trim() || `已创建「${displayToolName}」`
                      : `已发送到「${displayToolName}」`
                    : `已确认 · 已执行「${displayToolName}」`}
                </span>
              </p>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs tabular-nums text-day-muted dark:text-slate-400">
                {completedTimeLabel && <span>{completedTimeLabel}</span>}
                {durationLabel && <span>耗时 {durationLabel}</span>}
                <span>{approval.host}</span>
              </div>
            </div>
          )}

          {/* 折叠查看已发送正文与技术细节（默认收起，保持主界面整洁） */}
          {!isExecuting && (
            <div className="flex flex-wrap items-center gap-2">
              {latestSentText && (
                <button
                  type="button"
                  data-testid="approval-toggle-content"
                  onClick={() => setContentExpanded((prev) => !prev)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-border/70 bg-muted/40 px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted/70"
                >
                  {contentExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 text-day-muted" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-day-muted" aria-hidden="true" />
                  )}
                  <span>{isFailed ? '查看待发送内容' : '查看已发送内容'}</span>
                </button>
              )}
              <button
                type="button"
                data-testid="approval-toggle-tech"
                onClick={() => setTechExpanded((prev) => !prev)}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2.5 text-xs text-day-muted transition-colors hover:bg-muted/50 hover:text-foreground dark:text-slate-400"
              >
                {techExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>技术详情</span>
              </button>
            </div>
          )}

          {contentExpanded && latestSentText && (
            <div
              data-testid="approval-sent-content"
              className="custom-scrollbar max-h-80 overflow-y-auto rounded-xl border border-border/60 bg-muted/50 p-3"
            >
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                {execution?.sentText ?? initialPreviewText}
              </p>
            </div>
          )}

          {techExpanded && (
            <div
              data-testid="approval-tech-details"
              className="rounded-xl border border-border/60 bg-muted/40 p-3 text-xs text-day-muted dark:text-slate-400"
            >
              <dl className="space-y-1">
                <div className="flex flex-wrap gap-x-2">
                  <dt>工具标识：</dt>
                  <dd className="font-mono text-foreground">{approval.toolName}</dd>
                </div>
                <div className="flex flex-wrap gap-x-2">
                  <dt>目标域名：</dt>
                  <dd className="text-foreground">{approval.host}</dd>
                </div>
                {execution?.summary && (
                  <div className="flex flex-wrap gap-x-2">
                    <dt>执行摘要：</dt>
                    <dd className="text-foreground">{execution.summary}</dd>
                  </div>
                )}
                {durationLabel && (
                  <div className="flex flex-wrap gap-x-2">
                    <dt>请求耗时：</dt>
                    <dd className="tabular-nums text-foreground">{durationLabel}</dd>
                  </div>
                )}
              </dl>
            </div>
          )}

          {/* 补发记录历史列表（如果有） */}
          {approval.resends && approval.resends.length > 0 && (
            <div data-testid="approval-resend-history" className="space-y-1.5 border-t border-border/60 pt-2.5">
              {approval.resends.map((record, idx) => {
                const recTime = formatTimeHHMM(record.sentAt);
                const recDur = formatSingleDuration(record.durationMs);
                const isRecOpen = Boolean(expandedResendIds[record.id]);
                return (
                  <div
                    key={record.id}
                    data-testid="approval-resend-record"
                    className="rounded-xl border border-border/60 bg-muted/30 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {record.status === 'executing' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" aria-hidden="true" />
                        ) : record.status === 'succeeded' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        ) : (
                          <AlertCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                        )}
                        <span className="font-medium text-foreground">
                          第 {idx + 1} 次补发
                          {record.status === 'executing'
                            ? '发送中…'
                            : record.status === 'succeeded'
                              ? '已发送'
                              : `失败：${record.summary || '未知错误'}`}
                        </span>
                        <span className="tabular-nums text-day-muted dark:text-slate-400">
                          {[recTime, recDur ? `耗时 ${recDur}` : null].filter(Boolean).join(' · ')}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedResendIds((prev) => ({ ...prev, [record.id]: !prev[record.id] }))
                        }
                        className="inline-flex min-h-[44px] items-center px-2 text-xs text-primary hover:underline"
                      >
                        {isRecOpen ? '收起' : '查看内容'}
                      </button>
                    </div>
                    {isRecOpen && (
                      <p className="mt-1.5 whitespace-pre-wrap break-words border-t border-border/50 pt-1.5 text-foreground">
                        {record.text}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* 终态补发与重写入口（ADR-0083 显式语义 + ADR-0092 带原文直发补发） */}
          {!isExecuting && (
            <>
              {canInlineFeishu && onResendFeishu ? (
                resendPanelOpen ? (
                  <div
                    data-testid="approval-resend-panel"
                    className="space-y-2.5 rounded-xl border border-border bg-muted/30 p-3"
                  >
                    <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                      {isFailed
                        ? `修改下方内容后将直接重新发送到「${displayToolName}」`
                        : `将向「${displayToolName}」再发一条新消息，不会覆盖已送达的那条`}
                    </p>
                    <Textarea
                      data-testid="approval-resend-textarea"
                      aria-label="修改要重新发送到飞书的正文"
                      value={resendDraft}
                      onChange={(e) => setResendDraft(e.target.value)}
                      rows={6}
                      disabled={resending}
                      className={cn(
                        'custom-scrollbar min-h-[132px] max-h-72 resize-y bg-white/90 text-sm leading-relaxed dark:bg-slate-900/90',
                        (resendEmpty || resendTooLarge) && 'border-destructive/60 focus-visible:ring-destructive/40'
                      )}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span
                        className={cn(
                          resendEmpty || resendTooLarge
                            ? 'text-destructive font-medium'
                            : 'text-day-muted dark:text-slate-400'
                        )}
                      >
                        {resendEmpty
                          ? '发送内容不能为空'
                          : resendTooLarge
                            ? '已超过飞书 20 KB 上限，请精简后再发'
                            : '修改后直接直发补发，无需重新等待大模型'}
                      </span>
                      <span
                        data-testid="approval-resend-bytes"
                        className={cn(
                          'tabular-nums font-medium',
                          resendTooLarge ? 'text-destructive' : 'text-day-muted dark:text-slate-400'
                        )}
                      >
                        {formatBytesDisplay(resendBytes)} / 20 KB
                      </span>
                    </div>
                    {resendFeedback && !resendFeedback.ok && (
                      <p
                        data-testid="approval-resend-error"
                        className="rounded-lg border border-amber-200/80 bg-amber-50/80 px-2.5 py-1.5 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300"
                      >
                        {resendFeedback.message}
                      </p>
                    )}
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          data-testid="approval-resend-submit"
                          disabled={resending || resendEmpty || resendTooLarge}
                          onClick={handleResendSubmit}
                          className="min-h-[44px]"
                        >
                          {resending ? (
                            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
                          ) : (
                            <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
                          )}
                          <span>
                            {resending ? '发送中…' : isFailed ? '确认重新发送' : '确认再发一条'}
                          </span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={resending}
                          onClick={() => setResendPanelOpen(false)}
                          className="min-h-[44px]"
                        >
                          取消
                        </Button>
                      </div>
                      {onEditResend && (
                        <button
                          type="button"
                          data-testid="approval-ask-ai-rewrite"
                          disabled={resending}
                          onClick={onEditResend}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-xs text-day-muted transition-colors hover:bg-background/80 hover:text-foreground dark:text-slate-400"
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>让 AI 重新改写</span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <Button
                      type="button"
                      variant="outline"
                      data-testid="approval-edit-resend"
                      onClick={openResendPanel}
                      className="min-h-[44px] text-xs"
                    >
                      <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                      <span>{isFailed ? '修改并重新发送' : '修改并再发一条'}</span>
                    </Button>
                    {onEditResend && (
                      <button
                        type="button"
                        data-testid="approval-ask-ai-rewrite"
                        onClick={onEditResend}
                        className="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2.5 text-xs text-day-muted transition-colors hover:bg-muted/60 hover:text-foreground dark:text-slate-400"
                      >
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>让 AI 重新改写</span>
                      </button>
                    )}
                  </div>
                )
              ) : (
                onEditResend && approval.toolName !== 'feishu_create_doc' && (
                  <Button
                    type="button"
                    variant="outline"
                    data-testid="approval-edit-resend"
                    onClick={onEditResend}
                    className="min-h-[44px] text-xs"
                  >
                    <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                    <span>编辑并重发一条（将向目标群再发一条新消息）</span>
                  </Button>
                )
              )}
            </>
          )}
        </div>
      )}

      {status === 'rejected' && (
        <p className="mt-4 flex items-center gap-1.5 text-sm text-day-muted dark:text-slate-400">
          <X className="h-4 w-4" aria-hidden="true" />
          <span>已拒绝</span>
        </p>
      )}

      {status === 'expired' && (
        <div className="mt-4 space-y-1 text-sm text-day-muted dark:text-slate-400">
          <p className="flex items-center gap-1.5">
            <Clock className="h-4 w-4" aria-hidden="true" />
            <span>已失效</span>
          </p>
          <p className="text-xs">该确认已超时或对话已继续，请重新提出需求，让智能体重新发起。</p>
        </div>
      )}
    </div>
  );
}
