'use client';

/**
 * 产物主动沉淀至知识库草稿弹窗（ADR-0034 / ADR-0037 / ADR-0107 / 工单 24）
 *
 * 核心功能：
 * 1. 未主动打开时（open=false）绝不预请求；取消关闭 0 写入；
 * 2. 展示来源、目标知识库、产物版本与可编辑正文/标题/标签核对区；
 * 3. 产物未完成时显示未完成提示并要求额外勾选完整性确认才可提交；
 * 4. 同一打开草稿复用稳定防重操作键防双击重复创建；
 * 5. 遇 409 ALREADY_DEPOSITED 先展示已有条目，用户显式点击「确认另存新文档」
 *    才切换新操作键与 saveMode: 'save_as_new' 提交；
 * 6. 写入成功仅提示「已保存，等待验证」，绝不提前宣称可检索，也不改变原会话范围；
 * 7. 严格对齐移动端与桌面端自适应规范（语义令牌 + 触控热区 >= 44x44px）。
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
import { useChatStore } from '@/stores/chat-store';
import { toast } from 'sonner';
import {
  Tag,
  X,
  Plus,
  RefreshCw,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FolderGit2,
  ShieldCheck,
  Copy,
} from 'lucide-react';
import {
  deriveArtifactDepositState,
  getArtifactVersions,
  type Artifact,
} from '@repo/shared';
import type { MessageDeliveryState } from '@/types/chat-message';
import {
  DepositResultPanel,
  type DepositResultRecord,
} from '@/components/chat/deposit-result-panel';
import {
  createDraftNonce,
  createDraftOperationKey,
  deriveArtifactDraftRestrictions,
  extractExistingDepositItems,
  type ExistingDepositItem,
} from '@/lib/chat/deposit-draft';

export interface DepositArtifactDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  artifact: Artifact | null;
  sessionId?: string | null;
  sourceMessageId?: string | null;
  sourceDeliveryState?: MessageDeliveryState;
  /** 保存成功并拿到入库意图时回调，便于产物工作区挂载核验结果面板 */
  onDepositSaved?: (record: DepositResultRecord) => void;
  /** 核验或撤销状态变化回调，避免弹窗关闭后重复发起核验 */
  onDepositStateChange?: (record: DepositResultRecord) => void;
}

interface KnowledgeBaseOption {
  id: string;
  name: string;
  description?: string;
}

export function DepositArtifactDialog({
  open,
  onOpenChange,
  artifact,
  sessionId,
  sourceMessageId,
  sourceDeliveryState,
  onDepositSaved,
  onDepositStateChange,
}: DepositArtifactDialogProps) {
  const markArtifactDeposited = useChatStore((state) => state.markArtifactDeposited);

  const [knowledgeBases, setKnowledgeBases] = React.useState<KnowledgeBaseOption[]>([]);
  const [loadingKbs, setLoadingKbs] = React.useState(false);
  const [selectedKbId, setSelectedKbId] = React.useState<string>('');
  const [title, setTitle] = React.useState('');
  const [content, setContent] = React.useState('');
  const [tags, setTags] = React.useState<string[]>([]);
  const [tagInput, setTagInput] = React.useState('');
  const [completenessConfirmed, setCompletenessConfirmed] = React.useState(false); // qa-mutate-ignore: 弹窗打开时 useEffect 会强制重置为 false，初始值无外部可观测差异
  const [operationKey, setOperationKey] = React.useState('');
  const [existingItems, setExistingItems] = React.useState<ExistingDepositItem[]>([]);
  const [conflictMessage, setConflictMessage] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [savedRecord, setSavedRecord] = React.useState<DepositResultRecord | null>(null);

  const submitInFlightRef = React.useRef(false);

  const isAlreadyDeposited = Boolean(artifact?.kbDeposit?.deposited);
  // 入库状态绑定版本（ADR-0037）：入库版本落后于当前版时提示并以当前版另存
  const depositState = artifact
    ? deriveArtifactDepositState(artifact)
    : { status: 'none' as const };
  const artifactRestrictions = React.useMemo(
    () => deriveArtifactDraftRestrictions(artifact),
    [artifact]
  );

  const effectiveDeliveryState: MessageDeliveryState =
    sourceDeliveryState ?? (artifactRestrictions.isIncomplete ? 'incomplete' : 'complete'); // qa-mutate-ignore: sourceDeliveryState 为非空枚举或 undefined，?? 与 || 语义等价
  const isIncomplete =
    artifactRestrictions.isIncomplete ||
    effectiveDeliveryState === 'incomplete' ||
    effectiveDeliveryState === 'stop_requested' ||
    effectiveDeliveryState === 'stopped';

  const currentVersionSeq = React.useMemo(() => {
    if (!artifact) return 1;
    const versions = getArtifactVersions(artifact);
    return versions[versions.length - 1]?.seq ?? 1; // qa-mutate-ignore: 版本序号恒为正整数，仅空数组兜底为 1，?? 与 || 语义等价
  }, [artifact]);

  // 加载用户知识库列表
  const loadKnowledgeBases = React.useCallback(async () => {
    setLoadingKbs(true);
    try {
      const res = await fetchWithAuth('/api/knowledge-bases');
      const json = await res.json();
      const list = Array.isArray(json.data) ? json.data : json.data?.knowledgeBases || [];
      if (res.ok && json.success) {
        setKnowledgeBases(list);
        if (list.length > 0) {
          setSelectedKbId((prev) => {
            if (prev) return prev;
            const prevKbId = artifact?.kbDeposit?.knowledgeBaseId;
            const matchPrev = list.find((k: KnowledgeBaseOption) => k.id === prevKbId);
            return matchPrev ? matchPrev.id : list[0].id;
          });
        }
      }
    } catch (err) {
      console.error('[DepositArtifactDialog] 获取知识库列表失败:', err);
    } finally {
      setLoadingKbs(false);
    }
  }, [artifact?.kbDeposit?.knowledgeBaseId]);

  // 仅在由关变开时初始化草稿与稳定防重操作键，避免交互中重置已编辑内容
  const prevOpenRef = React.useRef(false);
  React.useEffect(() => {
    if (open && !prevOpenRef.current && artifact) {
      setTitle(artifact.title || '交付产物');
      setContent(artifact.content || '');
      setTags([]);
      setTagInput('');
      setCompletenessConfirmed(false);
      setExistingItems([]);
      setConflictMessage(null);
      setError(null);
      setSavedRecord(null);
      setOperationKey(
        createDraftOperationKey('artifact', `${artifact.id}_v${currentVersionSeq}`, createDraftNonce())
      );
      loadKnowledgeBases();
    }
    prevOpenRef.current = open;
  }, [open, artifact, currentVersionSeq, loadKnowledgeBases]);

  // 添加标签
  const handleAddTag = () => {
    const trimmed = tagInput.trim();
    if (!trimmed) return;

    if (tags.includes(trimmed)) {
      setError(`标签“${trimmed}”已存在`);
      return;
    }
    if (tags.length >= 10) {
      setError('单篇文档最多添加 10 个标签');
      return;
    }
    if (trimmed.length > 20) {
      setError('单个标签长度不能超过 20 个字符');
      return;
    }

    setTags([...tags, trimmed]);
    setTagInput('');
    setError(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddTag();
    }
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setTags(tags.filter((t) => t !== tagToRemove));
  };

  // 提交沉淀（支持幂等重试与显式确认另存新文档）
  const submitArtifact = async (options?: { saveMode: 'default' | 'save_as_new'; opKey: string }) => {
    if (!artifact || submitInFlightRef.current) return;
    if (!selectedKbId) {
      setError('请选择要存入的目标知识库');
      return;
    }
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('文档标题不能为空');
      return;
    }
    const cleanContent = content.trim();
    if (!cleanContent) {
      setError('文档正文不能为空');
      return;
    }
    if (isIncomplete && !completenessConfirmed) {
      setError('该产物尚未完成，请先核对并勾选完整性确认');
      return;
    }

    const saveMode = options?.saveMode ?? 'default';
    const effectiveOpKey =
      options?.opKey ||
      operationKey ||
      createDraftOperationKey('artifact', `${artifact.id}_v${currentVersionSeq}`, createDraftNonce());
    if (!operationKey) {
      setOperationKey(effectiveOpKey);
    }

    submitInFlightRef.current = true;
    setSubmitting(true);
    setError(null);

    try {
      const payload = {
        artifactId: artifact.id,
        artifactVersion: currentVersionSeq,
        title: cleanTitle,
        content: content,
        type: artifact.type === 'table' ? 'table' : artifact.type === 'code' ? 'code' : 'markdown',
        tags,
        sourceSessionId: sessionId || undefined,
        sourceMessageId: sourceMessageId || undefined,
        sourceDeliveryState: effectiveDeliveryState,
        completenessConfirmed: isIncomplete ? completenessConfirmed : undefined,
        operationKey: effectiveOpKey,
        saveMode,
      };

      const writeStart = performance.now();
      const res = await fetchWithAuth(
        `/api/knowledge-bases/${selectedKbId}/documents/artifact`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );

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
            json.error || json.message || '目标知识库中已存在同一产物的入库记录，请先核对。'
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
        throw new Error(json.error || json.message || '沉淀入库失败');
      }

      if (json.data?.depositIntent?.revoked === true) {
        toast.info('该入库记录已撤销，未重新启用');
        onOpenChange(false);
        return;
      }

      const targetKb = knowledgeBases.find((kb) => kb.id === selectedKbId);

      markArtifactDeposited(artifact.id, {
        knowledgeBaseId: selectedKbId,
        knowledgeBaseName: targetKb?.name || '指定知识库',
        documentId: json.data.id,
        depositedAt: new Date().toISOString(),
      });

      toast.success('已保存，等待验证');
      const intent = json.data?.depositIntent;
      if (intent?.id) {
        const record: DepositResultRecord = {
          intentId: intent.id,
          knowledgeBaseId: intent.knowledgeBaseId || selectedKbId,
          knowledgeBaseName: targetKb?.name || '指定知识库',
          assetKind: 'artifact',
          title: cleanTitle,
          targetDocumentId: intent.targetDocumentId ?? json.data?.id ?? null,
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
      console.error('[DepositArtifactDialog] 提交异常:', err);
      setError(err instanceof Error ? err.message : '沉淀入库发生异常，请重试');
    } finally {
      submitInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  // 用户显式点击「确认另存新文档」时切换新操作键
  const handleSaveAsNew = () => {
    if (!artifact) return;
    const newOpKey = createDraftOperationKey(
      'artifact',
      `${artifact.id}_v${currentVersionSeq}`,
      createDraftNonce()
    );
    setOperationKey(newOpKey);
    void submitArtifact({ saveMode: 'save_as_new', opKey: newOpKey });
  };

  if (!artifact) return null;

  const selectedKb = knowledgeBases.find((kb) => kb.id === selectedKbId);
  const confirmDisabled =
    submitting || knowledgeBases.length === 0 || (isIncomplete && !completenessConfirmed);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="deposit-artifact-dialog"
        className="sm:max-w-[540px] p-5 sm:p-6 rounded-2xl gap-4 max-h-[90vh] overflow-y-auto border-border bg-card text-foreground"
      >
        <DialogHeader className="space-y-1.5">
          <div className="flex items-start gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <FolderGit2 className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 space-y-1">
              <DialogTitle className="text-base sm:text-lg font-bold text-foreground break-words">
                沉淀至知识库
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground leading-relaxed">
                请核对来源、目标知识库、版本与正文内容；保存后进入等待验证状态，不改变原会话范围。
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* 保存成功后展示先写后验结果面板 */}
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
        {/* 重复沉淀提示 */}
        {isAlreadyDeposited && (
          <div
            data-testid="already-deposited-hint"
            className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs flex items-start gap-2"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="flex-1 leading-relaxed break-words">
              <span>该产物已沉淀至 </span>
              <strong className="font-semibold">
                {artifact.kbDeposit?.knowledgeBaseName || '知识库'}
              </strong>
              <span>
                {depositState.status === 'stale'
                  ? `（入库于 v${depositState.depositedSeq}，当前已有新版本 v${depositState.currentSeq}），本次将把当前版另存为新文档。`
                  : '，再次提交将新建一份知识库文档。'}
              </span>
            </div>
          </div>
        )}

        <div className="space-y-4 text-xs">
          {/* 来源、目标库与版本核对区 */}
          <div
            data-testid="artifact-review-summary"
            className="rounded-xl border border-border bg-muted/50 p-3 space-y-1.5"
          >
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <ShieldCheck className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
              <span>来源与目标核对</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-muted-foreground">
              <p className="break-words text-foreground">
                {`目标库：${selectedKb?.name || '待选择'}`}
              </p>
              <p className="break-words tabular-nums text-foreground">
                {`当前版本：v${currentVersionSeq}`}
              </p>
              {sessionId && (
                <p className="break-all sm:col-span-2">
                  {`来源会话：${sessionId}`}
                </p>
              )}
              {sourceMessageId && (
                <p className="break-all sm:col-span-2">
                  {`来源消息：${sourceMessageId}`}
                </p>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              修改草稿不解除来源约束，保存后仍绑定产物标识与版本。
            </p>
          </div>

          {/* 产物未完成提示与完整性确认 */}
          {isIncomplete && (
            <div
              data-testid="artifact-incomplete-warning"
              className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2.5 text-amber-800 dark:text-amber-200"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-0.5 min-w-0">
                  <p className="font-semibold">当前产物尚未完成</p>
                  <p className="leading-relaxed break-words">
                    {artifactRestrictions.reason || '来源内容曾中断或未完整交付，请核对正文是否完整后再保存。'}
                  </p>
                </div>
              </div>
              <label className="flex items-start gap-2.5 min-h-[44px] py-1.5 px-2 rounded-lg bg-background/80 border border-border text-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  data-testid="artifact-completeness-confirm-checkbox"
                  checked={completenessConfirmed}
                  onChange={(e) => {
                    setCompletenessConfirmed(e.target.checked);
                    if (error) setError(null);
                  }}
                  className="relative mt-0.5 h-5 w-5 shrink-0 accent-primary after:content-[''] after:absolute after:-inset-3"
                />
                <span className="leading-relaxed break-words">
                  我已核对并确认：当前草稿正文已完整，可作为独立知识库文档保存
                </span>
              </label>
            </div>
          )}

          {/* 409 已存在入库条目冲突面板 */}
          {existingItems.length > 0 && (
            <div
              data-testid="artifact-existing-deposit-items"
              className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 space-y-2.5 text-foreground"
            >
              <div className="flex items-start gap-2 text-destructive">
                <Copy className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <p className="font-medium break-words">
                  {conflictMessage || '已存在相同来源的文档记录'}
                </p>
              </div>
              <ul className="space-y-1.5">
                {existingItems.map((item, idx) => (
                  <li
                    key={item.id || `art_existing_${idx}`}
                    className="rounded-lg border border-border bg-background p-2.5 space-y-0.5"
                  >
                    <p className="font-medium text-foreground break-words">
                      {item.title || item.question || item.id || '已有文档'}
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
                data-testid="artifact-save-as-new-btn"
                disabled={submitting || (isIncomplete && !completenessConfirmed)}
                onClick={handleSaveAsNew}
                className="min-h-[44px] w-full sm:w-auto rounded-xl text-xs"
              >
                确认另存新文档
              </Button>
            </div>
          )}

          {/* 目标知识库选择 */}
          <div className="space-y-1.5">
            <label
              htmlFor="deposit-artifact-kb-select"
              className="font-medium text-foreground flex items-center justify-between gap-2"
            >
              <span>目标知识库</span>
              {loadingKbs && (
                <span className="text-[11px] text-muted-foreground animate-pulse">加载中...</span>
              )}
            </label>
            {knowledgeBases.length > 0 ? (
              <select
                id="deposit-artifact-kb-select"
                data-testid="kb-select"
                value={selectedKbId}
                onChange={(e) => setSelectedKbId(e.target.value)}
                className="w-full min-h-[44px] h-11 px-3 rounded-xl border border-border bg-background text-foreground text-xs focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
              >
                {knowledgeBases.map((kb) => (
                  <option key={kb.id} value={kb.id}>
                    {kb.name} {kb.description ? `(${kb.description.slice(0, 20)})` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <div className="p-3 rounded-xl border border-dashed border-border text-center text-muted-foreground">
                {loadingKbs ? '正在获取知识库列表...' : '您还没有创建任何知识库，请先前往“知识库”页面创建'}
              </div>
            )}
          </div>

          {/* 产物标题 */}
          <div className="space-y-1.5">
            <label htmlFor="deposit-artifact-title-input" className="font-medium text-foreground">
              文档标题
            </label>
            <Input
              id="deposit-artifact-title-input"
              data-testid="artifact-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="请输入入库文档标题"
              maxLength={100}
              className="min-h-[44px] h-11 rounded-xl text-xs"
            />
          </div>

          {/* 可编辑正文核对区 */}
          <div className="space-y-1.5">
            <label htmlFor="deposit-artifact-content-input" className="font-medium text-foreground">
              正文内容核对
            </label>
            <textarea
              id="deposit-artifact-content-input"
              data-testid="artifact-content-input"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="请核对或修订待沉淀的文档正文"
              rows={5}
              className="w-full p-3 rounded-xl border border-border bg-background text-foreground text-xs focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all resize-y min-h-[112px] font-mono leading-relaxed"
            />
          </div>

          {/* 分类标签 */}
          <div className="space-y-1.5">
            <label
              htmlFor="deposit-artifact-tag-input"
              className="font-medium text-foreground flex items-center justify-between gap-2"
            >
              <span>分类标签</span>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                按回车添加 ({tags.length}/10)
              </span>
            </label>

            {tags.length > 0 && (
              <div className="flex flex-wrap gap-2 p-2 rounded-xl bg-muted/50 border border-border">
                {tags.map((t) => (
                  <Badge
                    key={t}
                    variant="secondary"
                    data-testid="artifact-tag-badge"
                    className="min-h-[44px] pl-3 pr-1 rounded-xl text-xs font-normal gap-1 flex items-center bg-background border border-border"
                  >
                    <span>{t}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(t)}
                      aria-label={`移除标签 ${t}`}
                      className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-muted-foreground hover:text-destructive transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <div className="relative flex-1">
                <Tag
                  className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  id="deposit-artifact-tag-input"
                  data-testid="artifact-tag-input"
                  value={tagInput}
                  onChange={(e) => {
                    setTagInput(e.target.value);
                    if (error) setError(null);
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder="如：竞品调研、2026、技术架构"
                  maxLength={20}
                  className="pl-8 min-h-[44px] h-11 rounded-xl text-xs"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={handleAddTag}
                className="min-h-[44px] px-4 rounded-xl shrink-0 text-xs flex items-center justify-center gap-1"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>添加</span>
              </Button>
            </div>
          </div>

          {/* 错误提示 */}
          {error && (
            <div className="p-3 rounded-xl bg-destructive/10 border border-destructive/30 text-destructive text-xs flex items-start gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span className="break-words">{error}</span>
            </div>
          )}
        </div>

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
            data-testid="confirm-deposit-btn"
            onClick={() => void submitArtifact()}
            disabled={confirmDisabled}
            className="min-h-[44px] px-5 rounded-xl text-xs flex items-center justify-center gap-1.5"
          >
            {submitting ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                <span>正在保存文档...</span>
              </>
            ) : (
              <span>{isAlreadyDeposited ? '确认另存新文档' : '确认沉淀'}</span>
            )}
          </Button>
        </DialogFooter>
        </>
        )}
      </DialogContent>
    </Dialog>
  );
}
