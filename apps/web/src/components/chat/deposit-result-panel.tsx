'use client';

/**
 * 保存后核验结果与切库追问面板（工单 25 / ADR-0107）
 *
 * 交互与设计约束：
 * 1. 先展示「已保存，等待验证」与写入耗时，再自动发起一次独立 /verify 核验；
 * 2. 保存与核验本身绝不修改原会话的 knowledgeScope，仅在用户主动点击「切到目标库追问」时切换；
 * 3. 重试核验仅调用 /verify，绝不重复提交保存请求；
 * 4. 核验失败时明确区分原因，存在冲突时并列展示双方依据并保留已保存条目；
 * 5. 撤销调用工单 26 的 /undo 契约，遇 409 DEPOSIT_ASSET_MODIFIED 提示前往知识库处理；
 * 6. 遵循 DESIGN.md 与 .claude/rules/ui.md：语义令牌、热区 >= 44px、不依赖 hover、数字 tabular-nums。
 */

import * as React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  Undo2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { fetchWithAuth } from '@/lib/api/client';
import { useChatStore } from '@/stores/chat-store';
import type { DepositVerificationStatus, RetrievalConflictSummary } from '@repo/shared';
import { buildDepositTargetUrl } from '@/lib/chat/deposit-verification-rules';

/** 单次确认入库后用于核验、深链与撤销的记录结构 */
export interface DepositResultRecord {
  intentId: string;
  knowledgeBaseId: string;
  knowledgeBaseName?: string;
  assetKind: 'faq' | 'artifact';
  title?: string;
  targetFaqId?: string | null;
  targetDocumentId?: string | null;
  targetUrl?: string;
  conversationId?: string | null;
  writeDurationMs?: number;
  initialVerificationStatus?: DepositVerificationStatus;
  initialReason?: string | null;
  initialQueryUsed?: string | null;
  initialVerificationDurationMs?: number;
  initialConflictSummary?: RetrievalConflictSummary;
  initialDiscardedStale?: boolean;
  autoVerify?: boolean;
  status?: 'saved' | 'revoked';
}

export interface DepositResultPanelProps {
  record: DepositResultRecord;
  /** 是否在挂载时自动触发一次核验（默认 true） */
  autoVerify?: boolean;
  /** 状态更新回调（便于弹窗关闭后向消息/产物区同步最新状态，避免重复请求） */
  onRecordChange?: (next: DepositResultRecord) => void;
  className?: string;
}

interface VerifyApiData {
  intentId: string;
  knowledgeBaseId: string;
  assetKind: 'faq' | 'artifact';
  status: 'saved' | 'revoked';
  revoked: boolean;
  verificationStatus: DepositVerificationStatus;
  verificationLabel: string;
  reasonCode: string;
  reason: string;
  queryUsed?: string;
  verificationDurationMs: number;
  discardedStale: boolean;
  targetFaqId: string | null;
  targetDocumentId: string | null;
  targetUrl: string;
  conflictSummary?: RetrievalConflictSummary;
}

export function DepositResultPanel({
  record,
  autoVerify = true,
  onRecordChange,
  className,
}: DepositResultPanelProps) {
  const [verificationStatus, setVerificationStatus] = React.useState<DepositVerificationStatus>(
    record.initialVerificationStatus ?? 'pending_verification' // qa-mutate-ignore: 非空枚举或 undefined，?? 与 || 语义等价
  );
  const [intentStatus, setIntentStatus] = React.useState<'saved' | 'revoked'>(
    record.status ?? 'saved' // qa-mutate-ignore: 非空枚举或 undefined，?? 与 || 语义等价
  );
  const [reason, setReason] = React.useState<string | null>(record.initialReason ?? null); // qa-mutate-ignore: 空串或 null 均不展示理由，语义等价
  const [queryUsed, setQueryUsed] = React.useState<string | null>(record.initialQueryUsed ?? null); // qa-mutate-ignore: 空串或 null 均不展示核验问题，语义等价
  const [verifyDurationMs, setVerifyDurationMs] = React.useState<number | null>(
    record.initialVerificationDurationMs ?? null
  );
  const [conflictSummary, setConflictSummary] = React.useState<RetrievalConflictSummary | undefined>(
    record.initialConflictSummary
  );
  const [discardedStale, setDiscardedStale] = React.useState<boolean>(
    Boolean(record.initialDiscardedStale)
  );
  const [targetUrl, setTargetUrl] = React.useState<string>(
    () =>
      record.targetUrl ||
      buildDepositTargetUrl({
        assetKind: record.assetKind,
        knowledgeBaseId: record.knowledgeBaseId,
        targetFaqId: record.targetFaqId,
        targetDocumentId: record.targetDocumentId,
        conversationId: record.conversationId,
      })
  );

  const [verifying, setVerifying] = React.useState(false);
  const [customQuery, setCustomQuery] = React.useState('');
  const [undoing, setUndoing] = React.useState(false);
  const [undoError, setUndoError] = React.useState<string | null>(null);
  const [undoManageUrl, setUndoManageUrl] = React.useState<string | null>(null);

  const autoVerifiedIntentRef = React.useRef<string | null>(null);
  const verifyInFlightRef = React.useRef(false);

  const runVerify = React.useCallback(
    async (overrideQuery?: string) => {
      if (!record.intentId || intentStatus === 'revoked' || verifyInFlightRef.current) return; // qa-mutate-ignore: 外层 JSX 与 useEffect 已前置拦截 revoked，此处为防御性复核

      verifyInFlightRef.current = true; // qa-mutate-ignore: 与 disabled={verifying} 互为双保险防连点
      setVerifying(true); // qa-mutate-ignore: 与 verifyInFlightRef 互为双保险防连点
      setUndoError(null);
      setUndoManageUrl(null);

      try {
        const bodyPayload: { customQuery?: string } = {};
        if (overrideQuery !== undefined && overrideQuery.trim().length > 0) {
          bodyPayload.customQuery = overrideQuery.trim();
        }

        const res = await fetchWithAuth(
          `/api/knowledge-bases/${record.knowledgeBaseId}/deposits/${record.intentId}/verify`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyPayload),
          }
        );

        const json = await res.json();
        if (!res.ok || !json.success || !json.data) {
          const message = json.error || json.message || '核验请求失败，请稍后重试。';
          setVerificationStatus('verification_failed');
          setReason(`${message}已保存条目仍保留。`);
          setConflictSummary(undefined);
          return;
        }

        const data = json.data as VerifyApiData;
        const nextStatus: 'saved' | 'revoked' = data.revoked ? 'revoked' : data.status;
        setIntentStatus(nextStatus);
        setVerificationStatus(data.verificationStatus);
        setReason(data.reason);
        setQueryUsed(data.queryUsed ?? null);
        setVerifyDurationMs(
          typeof data.verificationDurationMs === 'number' ? data.verificationDurationMs : null
        );
        setConflictSummary(data.conflictSummary);
        setDiscardedStale(Boolean(data.discardedStale));
        if (data.targetUrl) {
          setTargetUrl(data.targetUrl);
        }

        onRecordChange?.({
          ...record,
          status: nextStatus,
          targetUrl: data.targetUrl || targetUrl,
          initialVerificationStatus: data.verificationStatus,
          initialReason: data.reason,
          initialQueryUsed: data.queryUsed ?? null,
          initialVerificationDurationMs:
            typeof data.verificationDurationMs === 'number' ? data.verificationDurationMs : undefined,
          initialConflictSummary: data.conflictSummary,
          initialDiscardedStale: Boolean(data.discardedStale),
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '网络异常';
        setVerificationStatus('verification_failed');
        setReason(`核验查询失败（${msg}），已保存条目仍保留，请稍后重试核验。`);
        setConflictSummary(undefined);
      } finally {
        verifyInFlightRef.current = false;
        setVerifying(false);
      }
    },
    [intentStatus, onRecordChange, record, targetUrl]
  );

  // 每个入库意图仅在允许自动核验且尚处于待验证态时自动发起一次核验
  React.useEffect(() => {
    const shouldAuto =
      autoVerify &&
      record.autoVerify !== false &&
      intentStatus === 'saved' &&
      !record.initialVerificationStatus;
    if (!shouldAuto && !(autoVerify && record.autoVerify !== false && intentStatus === 'saved' && record.initialVerificationStatus === 'pending_verification')) {
      return;
    }
    if (autoVerifiedIntentRef.current === record.intentId) return;
    autoVerifiedIntentRef.current = record.intentId;
    void runVerify();
  }, [autoVerify, intentStatus, record.autoVerify, record.initialVerificationStatus, record.intentId, runVerify]);

  // 仅用户主动点击时切换原会话知识库范围
  const handleSwitchScope = () => {
    useChatStore.getState().setKnowledgeScope({
      mode: 'explicit',
      knowledgeBaseIds: [record.knowledgeBaseId],
    });
    toast.success(`已切换追问范围至「${record.knowledgeBaseName || '目标知识库'}」`);
  };

  // 调用工单 26 撤销契约
  const handleUndo = async () => {
    if (undoing || intentStatus === 'revoked') return;
    setUndoing(true);
    setUndoError(null);
    setUndoManageUrl(null);

    try {
      const res = await fetchWithAuth(
        `/api/knowledge-bases/${record.knowledgeBaseId}/deposits/${record.intentId}/undo`,
        { method: 'POST' }
      );
      const json = await res.json();

      if (res.status === 409 && (json.code === 'DEPOSIT_ASSET_MODIFIED' || json.errorCode === 'DEPOSIT_ASSET_MODIFIED')) {
        const manageUrl =
          (typeof json.details?.manageUrl === 'string' && json.details.manageUrl) || targetUrl;
        setUndoError(
          json.error || '该条目在保存后已被编辑或换版，禁止直接撤销，请前往知识库处理。'
        );
        setUndoManageUrl(manageUrl);
        return;
      }

      if (!res.ok || !json.success) {
        setUndoError(json.error || json.message || '撤销本次保存失败，请稍后重试。');
        return;
      }

      setIntentStatus('revoked');
      setConflictSummary(undefined);
      setReason('已撤销本次保存，原对话与原产物已保留。');
      toast.success('已撤销本次保存');
      onRecordChange?.({
        ...record,
        status: 'revoked',
        initialReason: '已撤销本次保存，原对话与原产物已保留。',
      });
    } catch (err: unknown) {
      setUndoError(err instanceof Error ? err.message : '撤销请求异常，请稍后重试。');
    } finally {
      setUndoing(false);
    }
  };

  const badgeLabel =
    intentStatus === 'revoked'
      ? '已撤销'
      : discardedStale
        ? '结果已过期'
        : verificationStatus === 'verified'
          ? '已可检索'
          : verificationStatus === 'verification_failed'
            ? '核验失败'
            : '已保存，等待验证';

  const badgeClass =
    intentStatus === 'revoked'
      ? 'border-border bg-muted text-muted-foreground'
      : verificationStatus === 'verified' && !discardedStale
        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
        : verificationStatus === 'verification_failed'
          ? 'border-destructive/30 bg-destructive/10 text-destructive'
          : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200';

  const StatusIcon =
    intentStatus === 'revoked'
      ? Undo2
      : verificationStatus === 'verified' && !discardedStale
        ? CheckCircle2
        : verificationStatus === 'verification_failed'
          ? AlertCircle
          : verifying
            ? RefreshCw
            : Clock;

  return (
    <div
      data-testid="deposit-result-panel"
      className={cn(
        'rounded-xl border border-border bg-card p-3 sm:p-4 text-xs text-foreground space-y-3',
        className
      )}
    >
      {/* 头部状态与独立耗时 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Badge
            variant="outline"
            data-testid="deposit-status-badge"
            className={cn('rounded-lg px-2.5 py-1 text-xs font-medium gap-1.5', badgeClass)}
          >
            <StatusIcon
              className={cn('h-3.5 w-3.5 shrink-0', verifying && intentStatus === 'saved' && verificationStatus === 'pending_verification' && 'animate-spin')}
              aria-hidden="true"
            />
            <span>{badgeLabel}</span>
          </Badge>
          {record.title && (
            <span className="font-medium text-foreground truncate max-w-[260px]">
              {record.title}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {typeof record.writeDurationMs === 'number' && (
            <span data-testid="deposit-write-duration" className="tabular-nums">
              {`写入耗时 ${record.writeDurationMs} ms`}
            </span>
          )}
          {verifyDurationMs !== null && (
            <span data-testid="deposit-verify-duration" className="tabular-nums">
              {`核验耗时 ${verifyDurationMs} ms`}
            </span>
          )}
        </div>
      </div>

      {/* 目标库与核验问题 */}
      <div className="space-y-1 text-muted-foreground">
        <p className="break-words">
          {`目标知识库：${record.knowledgeBaseName || record.knowledgeBaseId} · 类型：${record.assetKind === 'faq' ? '标准问答' : '产物文档'}`}
        </p>
        {verifying && (
          <p className="text-primary flex items-center gap-1.5">
            <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
            <span>正在核验可检索性...</span>
          </p>
        )}
        {queryUsed && (
          <p className="break-words">
            {`核验提问：${queryUsed}`}
          </p>
        )}
        {reason && (
          <p
            data-testid="deposit-verify-reason"
            className={cn(
              'leading-relaxed break-words',
              verificationStatus === 'verification_failed' && intentStatus === 'saved'
                ? 'text-destructive'
                : 'text-foreground'
            )}
          >
            {reason}
          </p>
        )}
        {intentStatus === 'saved' && verificationStatus === 'verification_failed' && !reason?.includes('保留') && (
          <p className="text-[11px] text-muted-foreground">已保存条目仍保留在目标知识库中。</p>
        )}
      </div>

      {/* 未决冲突双方依据并列展示 */}
      {conflictSummary && conflictSummary.candidates.length > 0 && intentStatus === 'saved' && (
        <div
          data-testid="deposit-conflict-candidates"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-2 text-amber-900 dark:text-amber-100"
        >
          <div className="flex items-start gap-1.5 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>冲突双方依据（暂停自动直出）</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {conflictSummary.candidates.map((cand, idx) => (
              <div
                key={`${cand.faqId || cand.documentId || idx}`}
                className="rounded-lg border border-border bg-background p-2 text-foreground space-y-0.5"
              >
                <p className="font-medium break-words">{cand.label}</p>
                <p className="text-[11px] text-muted-foreground break-words">{cand.summary}</p>
              </div>
            ))}
          </div>
          {conflictSummary.followUpQuestions.length > 0 && (
            <p className="text-[11px] break-words">
              {`建议确认：${conflictSummary.followUpQuestions.join('；')}`}
            </p>
          )}
        </div>
      )}

      {/* 撤销受阻或错误提示 */}
      {undoError && (
        <div
          data-testid="deposit-undo-error"
          className="rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 space-y-2 text-destructive"
        >
          <div className="flex items-start gap-1.5">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="leading-relaxed break-words">{undoError}</span>
          </div>
          {undoManageUrl && (
            <a
              href={undoManageUrl}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-muted transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>前往知识库处理</span>
            </a>
          )}
        </div>
      )}

      {/* 补充核验问题与重试核验（仅调用 /verify，0 次重复保存） */}
      {intentStatus === 'saved' && (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
          <Input
            data-testid="deposit-custom-query-input"
            value={customQuery}
            onChange={(e) => setCustomQuery(e.target.value)}
            placeholder="补充核验问题（勿含预期答案）"
            className="min-h-[44px] h-11 rounded-xl text-xs flex-1"
            disabled={verifying}
          />
          <Button
            type="button"
            variant="outline"
            data-testid="deposit-retry-verify-btn"
            disabled={verifying}
            onClick={() => void runVerify(customQuery)}
            className="min-h-[44px] px-4 rounded-xl text-xs shrink-0 gap-1.5"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', verifying && 'animate-spin')} aria-hidden="true" />
            <span>重试核验</span>
          </Button>
        </div>
      )}

      {/* 底部动作区：打开条目 / 主动切库追问 / 撤销本次保存 */}
      <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2 pt-2 border-t border-border">
        {intentStatus === 'saved' && (
          <>
            <a
              href={targetUrl}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-muted transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>打开本次保存的条目</span>
            </a>
            <Button
              type="button"
              variant="outline"
              onClick={handleSwitchScope}
              className="min-h-[44px] px-3 rounded-xl text-xs gap-1.5"
            >
              <ArrowRightLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>切到目标库追问</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={undoing}
              onClick={() => void handleUndo()}
              className="min-h-[44px] px-3 rounded-xl text-xs text-destructive hover:text-destructive gap-1.5 sm:ml-auto"
            >
              <Undo2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{undoing ? '撤销中...' : '撤销本次保存'}</span>
            </Button>
          </>
        )}
        {intentStatus === 'revoked' && (
          <p className="text-xs text-muted-foreground">
            本次保存已撤销，原对话与原产物已保留。
          </p>
        )}
      </div>
    </div>
  );
}
