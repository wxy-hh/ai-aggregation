'use client';

/**
 * 对话主动提炼 FAQ 草稿弹窗（ADR-0034 / ADR-0107 / 工单 24）
 *
 * 核心约束：
 * 1. 未主动打开时（open=false）绝不预请求提炼或知识库接口；取消关闭 0 写入；
 * 2. 展示来源与目标核对区，明确提示「修改草稿不解除来源约束」；
 * 3. 中断、部分交付或主动停止回答须额外勾选完整性确认才可提交，且不改变原消息状态；
 * 4. 部分有据时标准问、答案与全部相似问须同步收窄，双限并存时两项规则同时阻断；
 * 5. 提炼失败/超时时原文仅供对照且相似问留空，严禁编造模板相似问；
 * 6. 同一打开草稿复用稳定防重操作键；遇 409 ALREADY_DEPOSITED 先展示已有条目，
 *    用户显式点击「另存为独立副本」才切换新操作键与 saveMode: 'save_as_new' 提交；
 * 7. 成功仅提示「已保存，等待验证」，绝不提前宣称已可检索或已生效；
 * 8. 全部使用语义令牌与标准 Button 变体，交互热区 >= 44x44px。
 */

import * as React from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { fetchWithAuth } from '@/lib/api/client';
import { toast } from 'sonner';
import {
  Sparkles,
  Plus,
  X,
  RefreshCw,
  AlertCircle,
  AlertTriangle,
  ShieldCheck,
  Copy,
} from 'lucide-react';
import type { Message } from '@/types/chat-message';
import {
  DepositResultPanel,
  type DepositResultRecord,
} from '@/components/chat/deposit-result-panel';
import {
  createDraftNonce,
  createDraftOperationKey,
  deriveMessageDraftRestrictions,
  extractExistingDepositItems,
  validateDepositDraftBeforeConfirm,
  type ExistingDepositItem,
} from '@/lib/chat/deposit-draft';

export interface DistillFaqDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userQuery: string;
  aiResponse: string;
  sessionId?: string | null;
  sourceMessage?: Message | null;
  /** 保存成功并拿到入库意图时回调，便于原消息挂载核验结果面板 */
  onDepositSaved?: (record: DepositResultRecord) => void;
  /** 核验或撤销状态变化回调，避免弹窗关闭后重复发起核验 */
  onDepositStateChange?: (record: DepositResultRecord) => void;
}

interface KnowledgeBaseOption {
  id: string;
  name: string;
  description?: string;
}

/** 将交付终态映射为可读中文标签 */
function formatDeliveryStateLabel(state: string): string {
  switch (state) {
    case 'incomplete':
      return '未完成';
    case 'stop_requested':
      return '已请求停止';
    case 'stopped':
      return '已主动停止';
    default:
      return '已完成';
  }
}

export function DistillFaqDialog({
  open,
  onOpenChange,
  userQuery,
  aiResponse,
  sessionId,
  sourceMessage,
  onDepositSaved,
  onDepositStateChange,
}: DistillFaqDialogProps) {
  const restrictions = React.useMemo(
    () => deriveMessageDraftRestrictions(sourceMessage),
    [sourceMessage]
  );

  const [distilling, setDistilling] = React.useState(false);
  const [knowledgeBases, setKnowledgeBases] = React.useState<KnowledgeBaseOption[]>([]);
  const [loadingKbs, setLoadingKbs] = React.useState(false);
  const [selectedKbId, setSelectedKbId] = React.useState<string>('');

  const [question, setQuestion] = React.useState('');
  const [answer, setAnswer] = React.useState('');
  const [similarQuestions, setSimilarQuestions] = React.useState<string[]>([]);
  const [similarInput, setSimilarInput] = React.useState('');
  const [removedSimilarQuestions, setRemovedSimilarQuestions] = React.useState<string[]>([]);

  const [isFallback, setIsFallback] = React.useState(false); // qa-mutate-ignore: 弹窗打开时 useEffect 会强制重置为 false，初始值无外部可观测差异
  const [fallbackReferenceOnly, setFallbackReferenceOnly] = React.useState(false); // qa-mutate-ignore: 弹窗打开时 useEffect 会强制重置为 false，初始值无外部可观测差异
  const [referenceOriginalQuery, setReferenceOriginalQuery] = React.useState('');
  const [referenceOriginalAnswer, setReferenceOriginalAnswer] = React.useState('');

  const [completenessConfirmed, setCompletenessConfirmed] = React.useState(false); // qa-mutate-ignore: 弹窗打开时 useEffect 会强制重置为 false，初始值无外部可观测差异
  const [operationKey, setOperationKey] = React.useState('');
  const [existingItems, setExistingItems] = React.useState<ExistingDepositItem[]>([]);
  const [conflictMessage, setConflictMessage] = React.useState<string | null>(null);

  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [validationErrors, setValidationErrors] = React.useState<string[]>([]);
  const [savedRecord, setSavedRecord] = React.useState<DepositResultRecord | null>(null);

  const submitInFlightRef = React.useRef(false);

  // 加载用户可用知识库列表
  const loadKnowledgeBases = React.useCallback(async () => {
    setLoadingKbs(true);
    try {
      const res = await fetchWithAuth('/api/knowledge-bases');
      const json = await res.json();
      const list = Array.isArray(json.data) ? json.data : json.data?.knowledgeBases || [];
      if (res.ok && json.success) {
        setKnowledgeBases(list);
        if (list.length > 0) {
          setSelectedKbId((prev) => prev || list[0].id);
        }
      }
    } catch (err) {
      console.error('[DistillFaqDialog] 获取知识库列表失败:', err);
    } finally {
      setLoadingKbs(false);
    }
  }, []);

  // 执行模型智能语义提炼
  const runDistill = React.useCallback(async () => {
    if (!userQuery || !aiResponse) return;

    setDistilling(true);
    setError(null);
    setValidationErrors([]);
    setRemovedSimilarQuestions([]);

    try {
      const res = await fetchWithAuth('/api/chat/distill-faq', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userQuery,
          aiResponse,
          sourceDeliveryState: restrictions.sourceDeliveryState,
          ...(restrictions.hasEvidenceGap
            ? {
                evidenceGap: {
                  partial: true,
                  ...(restrictions.missingSummary
                    ? { missingSummary: restrictions.missingSummary }
                    : {}),
                },
                ...(restrictions.missingTopics.length > 0
                  ? { missingTopics: restrictions.missingTopics }
                  : {}),
              }
            : {}),
        }),
      });

      const json = await res.json();
      if (res.ok && json.success && json.data) {
        const fallback = Boolean(json.data.isFallback);
        const refOnly = Boolean(json.data.fallbackReferenceOnly) || fallback;
        setQuestion(json.data.question || userQuery.slice(0, 200));
        setAnswer(json.data.answer || aiResponse.slice(0, 3000));
        setSimilarQuestions(refOnly ? [] : json.data.similarQuestions || []);
        setRemovedSimilarQuestions(
          Array.isArray(json.data.removedSimilarQuestions)
            ? json.data.removedSimilarQuestions
            : []
        );
        setIsFallback(fallback);
        setFallbackReferenceOnly(refOnly);
        setReferenceOriginalQuery(json.data.referenceOriginalQuery || userQuery);
        setReferenceOriginalAnswer(json.data.referenceOriginalAnswer || aiResponse);
      } else {
        setQuestion(userQuery.slice(0, 200));
        setAnswer(aiResponse.slice(0, 3000));
        setSimilarQuestions([]);
        setIsFallback(true);
        setFallbackReferenceOnly(true);
        setReferenceOriginalQuery(userQuery);
        setReferenceOriginalAnswer(aiResponse);
      }
    } catch (err) {
      console.warn('[DistillFaqDialog] 提炼异常，降级为原文对照:', err);
      setQuestion(userQuery.slice(0, 200));
      setAnswer(aiResponse.slice(0, 3000));
      setSimilarQuestions([]);
      setIsFallback(true);
      setFallbackReferenceOnly(true);
      setReferenceOriginalQuery(userQuery);
      setReferenceOriginalAnswer(aiResponse);
    } finally {
      setDistilling(false);
    }
  }, [
    userQuery,
    aiResponse,
    restrictions.sourceDeliveryState,
    restrictions.hasEvidenceGap,
    restrictions.missingSummary,
    restrictions.missingTopics,
  ]);

  // 仅在弹窗由关变开时初始化草稿与稳定防重操作键，防止交互途中覆盖编辑
  const prevOpenRef = React.useRef(false);
  React.useEffect(() => {
    if (open && !prevOpenRef.current) {
      setError(null);
      setValidationErrors([]);
      setSimilarInput('');
      setCompletenessConfirmed(false);
      setExistingItems([]);
      setConflictMessage(null);
      setRemovedSimilarQuestions([]);
      setIsFallback(false);
      setFallbackReferenceOnly(false);
      setReferenceOriginalQuery(userQuery);
      setReferenceOriginalAnswer(aiResponse);
      setSavedRecord(null);
      setOperationKey(
        createDraftOperationKey('faq', sourceMessage?.id || sessionId || 'chat', createDraftNonce())
      );
      loadKnowledgeBases();
      runDistill();
    }
    prevOpenRef.current = open;
  }, [open, userQuery, aiResponse, sourceMessage?.id, sessionId, loadKnowledgeBases, runDistill]);

  // 添加相似问
  const handleAddSimilar = () => {
    const trimmed = similarInput.trim();
    if (!trimmed) return;
    if (similarQuestions.includes(trimmed)) {
      setError(`相似问“${trimmed}”已存在`);
      return;
    }
    if (similarQuestions.length >= 5) {
      setError('最多添加 5 条相似问');
      return;
    }
    setSimilarQuestions([...similarQuestions, trimmed]);
    setSimilarInput('');
    setError(null);
    setValidationErrors([]);
  };

  const handleSimilarKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddSimilar();
    }
  };

  const handleRemoveSimilar = (qToRemove: string) => {
    setSimilarQuestions(similarQuestions.filter((q) => q !== qToRemove));
    setValidationErrors([]);
  };

  // 提交写入知识库 FAQ（支持幂等重试与显式另存独立副本）
  const submitFaq = async (options?: { saveMode: 'default' | 'save_as_new'; opKey: string }) => {
    if (submitInFlightRef.current) return;

    const validation = validateDepositDraftBeforeConfirm({
      targetKbId: selectedKbId,
      question,
      answer,
      similarQuestions,
      isIncomplete: restrictions.isIncomplete,
      completenessConfirmed,
      hasEvidenceGap: restrictions.hasEvidenceGap,
      missingTopics: restrictions.missingTopics,
    });

    if (!validation.valid) {
      setValidationErrors(validation.errors);
      setError(validation.errors[0] || '请核对草稿内容后再提交');
      return;
    }

    const saveMode = options?.saveMode ?? 'default';
    const effectiveOpKey =
      options?.opKey ||
      operationKey ||
      createDraftOperationKey('faq', sourceMessage?.id || sessionId || 'chat', createDraftNonce());
    if (!operationKey) {
      setOperationKey(effectiveOpKey);
    }

    submitInFlightRef.current = true;
    setSubmitting(true);
    setError(null);
    setValidationErrors([]);

    try {
      // 按 depositProvenanceSchema 契约映射最小来源定位字段
      const primarySource = restrictions.provenance.sources.find(
        (s) => s.knowledgeBaseId || s.documentId || s.documentVersion
      );
      const provenancePayload = primarySource
        ? {
            ...(primarySource.knowledgeBaseId
              ? { sourceKnowledgeBaseId: primarySource.knowledgeBaseId }
              : {}),
            ...(primarySource.documentId
              ? { sourceDocumentId: primarySource.documentId }
              : {}),
            ...(primarySource.documentVersion && primarySource.documentVersion >= 1
              ? { sourceDocumentVersion: primarySource.documentVersion }
              : {}),
          }
        : undefined;

      const payload = {
        question: question.trim(),
        answer: answer.trim(),
        similarQuestions,
        enabled: true,
        operationKey: effectiveOpKey,
        saveMode,
        sourceSessionId: sessionId || undefined,
        sourceMessageId: sourceMessage?.id || undefined,
        sourceDeliveryState: restrictions.sourceDeliveryState,
        completenessConfirmed: restrictions.isIncomplete ? completenessConfirmed : undefined,
        provenance:
          provenancePayload && Object.keys(provenancePayload).length > 0
            ? provenancePayload
            : undefined,
      };

      const writeStart = performance.now();
      const res = await fetchWithAuth(`/api/knowledge-bases/${selectedKbId}/faqs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      const writeDurationMs = Math.max(0, Math.round(performance.now() - writeStart));

      if (res.status === 409) {
        const items = extractExistingDepositItems(json);
        if (
          json.code === 'ALREADY_DEPOSITED' ||
          json.errorCode === 'ALREADY_DEPOSITED' ||
          items.length > 0
        ) {
          setExistingItems(items);
          setConflictMessage(
            json.error || json.message || '目标知识库中已存在同一来源的入库条目，请先核对。'
          );
          return;
        }
        throw new Error(json.error || json.message || '保存冲突，请刷新后重试');
      }

      if (res.status === 202) {
        toast.info('正在保存处理中，请稍候查看');
        return;
      }

      if (!res.ok || !json.success) {
        throw new Error(json.error || json.message || '保存 FAQ 失败');
      }

      if (json.data?.depositIntent?.revoked === true) {
        toast.info('该入库记录已撤销，未重新启用');
        onOpenChange(false);
        return;
      }

      toast.success('已保存，等待验证');
      const intent = json.data?.depositIntent;
      if (intent?.id) {
        const targetKb = knowledgeBases.find((kb) => kb.id === (intent.knowledgeBaseId || selectedKbId));
        const record: DepositResultRecord = {
          intentId: intent.id,
          knowledgeBaseId: intent.knowledgeBaseId || selectedKbId,
          knowledgeBaseName: targetKb?.name || selectedKb?.name,
          assetKind: 'faq',
          title: question.trim(),
          targetFaqId: intent.targetFaqId ?? json.data?.faq?.id ?? json.data?.id ?? null,
          conversationId: sessionId ?? null,
          writeDurationMs,
          initialVerificationStatus: intent.verificationStatus ?? 'pending_verification',
          status: 'saved',
        };
        setSavedRecord(record);
        onDepositSaved?.(record);
      } else {
        onOpenChange(false);
      }
    } catch (err: unknown) {
      console.error('[DistillFaqDialog] 提交异常:', err);
      setError(err instanceof Error ? err.message : '保存问答对异常，请重试');
    } finally {
      submitInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  // 用户显式选择另存为独立副本时切换新操作键
  const handleSaveAsNew = () => {
    const newOpKey = createDraftOperationKey(
      'faq',
      sourceMessage?.id || sessionId || 'chat',
      createDraftNonce()
    );
    setOperationKey(newOpKey);
    void submitFaq({ saveMode: 'save_as_new', opKey: newOpKey });
  };

  const selectedKb = knowledgeBases.find((kb) => kb.id === selectedKbId);
  const confirmDisabled =
    submitting ||
    distilling ||
    knowledgeBases.length === 0 ||
    (restrictions.isIncomplete && !completenessConfirmed);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="distill-faq-dialog"
        className="sm:max-w-[560px] p-5 sm:p-6 rounded-2xl gap-4 max-h-[90vh] overflow-y-auto border-border bg-card text-foreground"
      >
        <DialogHeader className="space-y-1.5">
          <div className="flex items-start gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 space-y-1">
              <DialogTitle className="text-base sm:text-lg font-bold text-foreground break-words">
                提炼并沉淀为 FAQ 问答对
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground leading-relaxed">
                请核对来源、目标知识库与内容范围；保存后进入等待验证状态，不改变原会话范围。
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* 保存成功后切换为先写后验结果面板 */}
        {savedRecord ? (
          <div className="space-y-4">
            <DepositResultPanel
              key={savedRecord.intentId}
              record={savedRecord}
              onRecordChange={(next) => {
                setSavedRecord(next);
                onDepositStateChange?.(next);
              }}
            />
            <DialogFooter className="flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-3 border-t border-border">
              <Button
                type="button"
                onClick={() => onOpenChange(false)}
                className="min-h-[44px] px-5 rounded-xl text-xs"
              >
                完成
              </Button>
            </DialogFooter>
          </div>
        ) : (
        <>
        {/* 提炼加载骨架屏 */}
        {distilling ? (
          <div data-testid="distill-loading-skeleton" className="space-y-4 py-4 animate-pulse">
            <div className="flex items-center gap-2 text-xs text-primary font-medium">
              <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
              <span>正在对对话进行智能语义去噪与范围收窄...</span>
            </div>
            <div className="space-y-2">
              <div className="h-4 bg-muted rounded w-1/4" />
              <div className="h-11 bg-muted rounded-xl w-full" />
            </div>
            <div className="space-y-2">
              <div className="h-4 bg-muted rounded w-1/4" />
              <div className="h-24 bg-muted rounded-xl w-full" />
            </div>
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            {/* 来源与目标核对区 */}
            <div
              data-testid="draft-review-summary"
              className="rounded-xl border border-border bg-muted/50 p-3 space-y-2"
            >
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <ShieldCheck className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                <span>来源与目标核对</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-muted-foreground">
                <p className="break-words">
                  目标库：<span className="text-foreground font-medium">{selectedKb?.name || '待选择'}</span>
                </p>
                <p className="break-words">
                  原消息状态：
                  <span className="text-foreground font-medium">
                    {formatDeliveryStateLabel(restrictions.sourceDeliveryState)}
                  </span>
                </p>
                {sourceMessage?.id && (
                  <p className="break-all sm:col-span-2">
                    来源消息：<span className="text-foreground">{sourceMessage.id}</span>
                  </p>
                )}
              </div>
              {restrictions.provenance.sources.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {restrictions.provenance.sources.map((src, idx) => (
                    <Badge
                      key={`${src.documentId || src.faqId || idx}`}
                      variant="secondary"
                      className="rounded-lg text-[11px] font-normal break-all"
                    >
                      {src.documentName || src.documentId || src.faqId}
                      {src.documentVersion ? ` (v${src.documentVersion})` : ''}
                    </Badge>
                  ))}
                </div>
              ) : (
                <p className="text-muted-foreground">当前回答未绑定可核验文档来源。</p>
              )}
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                修改草稿不解除来源约束，保存后仍保留原有来源定位与审核标记。
              </p>
            </div>

            {/* 未完成/中断/主动停止提示与完整性确认门禁 */}
            {restrictions.isIncomplete && (
              <div
                data-testid="draft-incomplete-warning"
                className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2.5 text-amber-800 dark:text-amber-200"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-semibold">
                      原回答未完成（{formatDeliveryStateLabel(restrictions.sourceDeliveryState)}）
                    </p>
                    <p className="leading-relaxed break-words">
                      保存此草稿不会改变原回答状态。请人工核对正文是否已补全，并勾选下方确认后方可提交。
                    </p>
                  </div>
                </div>
                <label className="flex items-start gap-2.5 min-h-[44px] py-1.5 px-2 rounded-lg bg-background/80 border border-border text-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-testid="completeness-confirm-checkbox"
                    checked={completenessConfirmed}
                    onChange={(e) => {
                      setCompletenessConfirmed(e.target.checked);
                      setValidationErrors([]);
                    }}
                    className="relative mt-0.5 h-5 w-5 shrink-0 accent-primary after:content-[''] after:absolute after:-inset-3"
                  />
                  <span className="leading-relaxed break-words">
                    我已核对并确认：最终答案已完整回答草稿中的标准问题
                  </span>
                </label>
              </div>
            )}

            {/* 部分有据 / 证据缺口提示 */}
            {restrictions.hasEvidenceGap && (
              <div
                data-testid="draft-partial-evidence-warning"
                className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-1.5 text-amber-800 dark:text-amber-200"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1 min-w-0">
                    <p className="font-semibold">原回答仅部分有据，请同步收窄问答范围</p>
                    {restrictions.missingSummary && (
                      <p className="break-words">缺口说明：{restrictions.missingSummary}</p>
                    )}
                    <p className="leading-relaxed break-words">
                      标准问题、答案与全部相似问均不得包含未查到或缺失的子主题，也不能把“未查到”写成业务结论。
                    </p>
                    {restrictions.missingTopics.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {restrictions.missingTopics.map((topic) => (
                          <Badge
                            key={topic}
                            variant="outline"
                            className="border-amber-500/40 text-amber-800 dark:text-amber-200 text-[11px] font-normal"
                          >
                            需排除：{topic}
                          </Badge>
                        ))}
                      </div>
                    )}
                    {removedSimilarQuestions.length > 0 && (
                      <p className="text-[11px] pt-0.5 break-words">
                        已自动移除包含缺失主题的相似问：{removedSimilarQuestions.join('；')}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* 提炼失败/超时：原文仅供对照 */}
            {(isFallback || fallbackReferenceOnly) && (
              <div
                data-testid="distill-fallback-reference"
                className="rounded-xl border border-border bg-muted p-3 space-y-2 text-foreground"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-primary" aria-hidden="true" />
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-semibold">提炼失败或超时，以下原文仅供对照</p>
                    <p className="text-muted-foreground leading-relaxed">
                      系统未自动将原文包装为完整问答，相似问已留空，请核对并手工改写后再保存。
                    </p>
                  </div>
                </div>
                <div className="rounded-lg bg-background border border-border p-2.5 space-y-1.5 text-muted-foreground">
                  <p className="break-words whitespace-pre-wrap">
                    <span className="font-medium text-foreground">原提问：</span>
                    {referenceOriginalQuery || userQuery}
                  </p>
                  <p className="break-words whitespace-pre-wrap max-h-28 overflow-y-auto">
                    <span className="font-medium text-foreground">原回答：</span>
                    {referenceOriginalAnswer || aiResponse}
                  </p>
                </div>
              </div>
            )}

            {/* 409 已存在入库条目冲突面板 */}
            {existingItems.length > 0 && (
              <div
                data-testid="existing-deposit-items"
                className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 space-y-2.5 text-foreground"
              >
                <div className="flex items-start gap-2 text-destructive">
                  <Copy className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <p className="font-medium break-words">
                    {conflictMessage || '已存在相同来源的入库条目'}
                  </p>
                </div>
                <ul className="space-y-1.5">
                  {existingItems.map((item, index) => (
                    <li
                      key={item.id || `existing_${index}`}
                      className="rounded-lg border border-border bg-background p-2.5 space-y-0.5"
                    >
                      <p className="font-medium text-foreground break-words">
                        {item.question || item.title || item.id || '已有 FAQ 条目'}
                      </p>
                      <p className="text-[11px] text-muted-foreground break-words">
                        {item.knowledgeBaseName ? `知识库：${item.knowledgeBaseName}` : ''}
                        {item.status ? ` · 状态：${item.status}` : ''}
                        {item.id ? ` · ID：${item.id}` : ''}
                      </p>
                    </li>
                  ))}
                </ul>
                <Button
                  type="button"
                  variant="outline"
                  data-testid="save-as-new-btn"
                  disabled={submitting || (restrictions.isIncomplete && !completenessConfirmed)}
                  onClick={handleSaveAsNew}
                  className="min-h-[44px] w-full sm:w-auto rounded-xl text-xs"
                >
                  另存为独立副本
                </Button>
              </div>
            )}

            {/* 目标知识库 */}
            <div className="space-y-1.5">
              <label
                htmlFor="distill-faq-kb-select"
                className="font-medium text-foreground flex items-center justify-between gap-2"
              >
                <span>目标知识库</span>
                {loadingKbs && (
                  <span className="text-[11px] text-muted-foreground animate-pulse">加载中...</span>
                )}
              </label>
              {knowledgeBases.length > 0 ? (
                <select
                  id="distill-faq-kb-select"
                  data-testid="faq-kb-select"
                  value={selectedKbId}
                  onChange={(e) => setSelectedKbId(e.target.value)}
                  className="w-full min-h-[44px] h-11 px-3 rounded-xl border border-border bg-background text-foreground text-xs focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
                >
                  {knowledgeBases.map((kb) => (
                    <option key={kb.id} value={kb.id}>
                      {kb.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="p-3 rounded-xl border border-dashed border-border text-center text-muted-foreground">
                  {loadingKbs ? '正在获取知识库列表...' : '未找到可用知识库，请先前往“知识库”创建'}
                </div>
              )}
            </div>

            {/* 标准问题 */}
            <div className="space-y-1.5">
              <label htmlFor="distill-faq-question-input" className="font-medium text-foreground">
                标准问题
              </label>
              <Input
                id="distill-faq-question-input"
                data-testid="faq-question-input"
                value={question}
                onChange={(e) => {
                  setQuestion(e.target.value);
                  setValidationErrors([]);
                }}
                placeholder="请输入脱敏且范围准确的标准业务问题"
                maxLength={200}
                className="min-h-[44px] h-11 rounded-xl text-xs"
              />
            </div>

            {/* 标准答案 */}
            <div className="space-y-1.5">
              <label htmlFor="distill-faq-answer-input" className="font-medium text-foreground">
                标准答案
              </label>
              <textarea
                id="distill-faq-answer-input"
                data-testid="faq-answer-input"
                value={answer}
                onChange={(e) => {
                  setAnswer(e.target.value);
                  setValidationErrors([]);
                }}
                placeholder="请输入已核对且完整有据的标准答案"
                rows={4}
                className="w-full p-3 rounded-xl border border-border bg-background text-foreground text-xs focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all resize-y min-h-[96px]"
              />
            </div>

            {/* 相似扩展问法 */}
            <div className="space-y-1.5">
              <label
                htmlFor="distill-faq-similar-input"
                className="font-medium text-foreground flex items-center justify-between gap-2"
              >
                <span>相似扩展问法</span>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  ({similarQuestions.length}/5)
                </span>
              </label>

              {similarQuestions.length > 0 && (
                <div className="flex flex-wrap gap-2 p-2 rounded-xl bg-muted/50 border border-border">
                  {similarQuestions.map((q) => (
                    <Badge
                      key={q}
                      variant="secondary"
                      data-testid="similar-question-badge"
                      className="min-h-[44px] pl-3 pr-1 rounded-xl text-xs font-normal gap-1 flex items-center bg-background border border-border"
                    >
                      <span className="max-w-[220px] break-words">{q}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveSimilar(q)}
                        aria-label={`移除相似问 ${q}`}
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-muted-foreground hover:text-destructive transition-colors"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </Badge>
                  ))}
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <Input
                  id="distill-faq-similar-input"
                  data-testid="faq-similar-input"
                  value={similarInput}
                  onChange={(e) => {
                    setSimilarInput(e.target.value);
                    if (error) setError(null);
                  }}
                  onKeyDown={handleSimilarKeyDown}
                  placeholder="输入同义问法，按回车添加"
                  className="min-h-[44px] h-11 rounded-xl text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleAddSimilar}
                  className="min-h-[44px] px-4 rounded-xl shrink-0 text-xs flex items-center justify-center gap-1"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>添加</span>
                </Button>
              </div>
            </div>

            {/* 联合校验与错误提示 */}
            {(validationErrors.length > 0 || error) && (
              <div
                data-testid="draft-validation-error"
                className="p-3 rounded-xl bg-destructive/10 border border-destructive/30 text-destructive text-xs space-y-1"
              >
                {(validationErrors.length > 0 ? validationErrors : error ? [error] : []).map(
                  (msg, idx) => (
                    <div key={`${msg}_${idx}`} className="flex items-start gap-1.5">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span className="break-words">{msg}</span>
                    </div>
                  )
                )}
              </div>
            )}
          </div>
        )}

        <DialogFooter className="flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-3 border-t border-border">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
            className="min-h-[44px] px-4 rounded-xl text-xs"
          >
            取消
          </Button>
          <Button
            type="button"
            data-testid="confirm-distill-faq-btn"
            onClick={() => void submitFaq()}
            disabled={confirmDisabled}
            className="min-h-[44px] px-5 rounded-xl text-xs flex items-center justify-center gap-1.5"
          >
            {submitting ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                <span>正在保存 FAQ...</span>
              </>
            ) : (
              <span>确认沉淀为 FAQ</span>
            )}
          </Button>
        </DialogFooter>
        </>
        )}
      </DialogContent>
    </Dialog>
  );
}
