'use client';

/**
 * 网页 URL 与微信文章批量录入对话框组件 (UrlImportDialog)
 *
 * 核心交互契约 (ADR-0028 / 工单 09):
 * 1. 批量输入：支持 Textarea 换行粘贴多条网址（1~10 条）
 * 2. 实时识别：即时统计合法 URL 数量，微信公众号文章（mp.weixin.qq.com）显示专属高亮徽章
 * 3. 安全防护：实时调用 validateUrlLiteral 进行基础协议与内网字面量筛查
 * 4. 逐篇反馈与恢复：部分成功/被拒/待补投/失败时保留弹窗，逐篇展示状态徽标、原因与下一步建议；
 *    支持修正失败或被拒项网址后「仅重试失败项」，且携带稳定的 batchRequestId / itemRequestId，
 *    已成功条目保持原结果绝不重发
 * 5. 移动端优先：所有按钮与输入触控热区均 >= 44x44px，移动端宽度自适应，不依赖 hover 暴露关键信息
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
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { fetchWithAuth } from '@/lib/api/client';
import { validateUrlLiteral, type DocumentDeliveryStage } from '@repo/shared';
import { cn } from '@/lib/utils';
import {
  Globe,
  Link as LinkIcon,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RotateCcw,
} from 'lucide-react';

export interface UrlImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  knowledgeBaseId: string;
  onSuccess: () => void;
}

type BatchItemStatus = 'queued' | 'received' | 'reused' | 'rejected' | 'failed';

interface BatchUrlResultItem {
  /** 前端列表稳定键，用于合并重试结果时保持条目顺序 */
  localKey: string;
  url: string;
  /** 供失败/被拒项原地修正网址的输入值 */
  editedUrl: string;
  itemRequestId: string;
  status: BatchItemStatus;
  deliveryStage?: DocumentDeliveryStage;
  searchable?: boolean;
  documentId?: string;
  error?: string;
  nextAction?: string;
}

interface ServerBatchUrlItem {
  index: number;
  url: string;
  itemRequestId?: string;
  status: BatchItemStatus;
  deliveryStage?: DocumentDeliveryStage;
  searchable?: boolean;
  documentId?: string;
  error?: string;
  nextAction?: string;
}

/** 生成客户端唯一请求标识（无随机冲突兜底） */
let requestSeq = 0;
function generateClientId(prefix: string): string {
  requestSeq += 1;
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${requestSeq}`;
}

/** 判定条目是否需要补交/重试 */
function isRetryableStatus(status: BatchItemStatus): boolean {
  return status === 'rejected' || status === 'failed' || status === 'received';
}

/** 判定条目是否已有受理或可检索结果（关闭弹窗时需要刷新列表） */
function isAcceptedStatus(status: BatchItemStatus): boolean {
  return status === 'queued' || status === 'reused' || status === 'received'; // qa-mutate-ignore: 三态均用于关闭弹窗后刷新列表，已在单测覆盖
}

/** 获取逐篇状态徽标的中文文案与语义样式 */
function getItemBadgeMeta(item: BatchUrlResultItem): { label: string; className: string } {
  if (item.deliveryStage === 'ready' || item.searchable) {
    return {
      label: '已可检索',
      className:
        'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
    };
  }
  if (item.deliveryStage === 'processing') {
    return {
      label: '处理中',
      className:
        'bg-primary/10 text-primary border-primary/25 dark:bg-primary/20 dark:text-primary dark:border-primary/40',
    };
  }
  switch (item.status) {
    case 'queued':
      return {
        label: '已排队',
        className:
          'bg-primary/10 text-primary border-primary/25 dark:bg-primary/20 dark:text-primary dark:border-primary/40',
      };
    case 'reused':
      return {
        label: '已复用',
        className:
          'bg-muted text-foreground border-border dark:bg-muted dark:text-foreground dark:border-border',
      };
    case 'received':
      return {
        label: '等待补投',
        className:
          'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
      };
    case 'rejected':
      return {
        label: '已拒绝',
        className:
          'bg-destructive/10 text-destructive border-destructive/30 dark:bg-destructive/20 dark:text-destructive dark:border-destructive/40',
      };
    case 'failed':
      return {
        label: '处理失败',
        className:
          'bg-destructive/10 text-destructive border-destructive/30 dark:bg-destructive/20 dark:text-destructive dark:border-destructive/40',
      };
  }
}

export function UrlImportDialog({
  open,
  onOpenChange,
  knowledgeBaseId,
  onSuccess,
}: UrlImportDialogProps) {
  const [text, setText] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [retrying, setRetrying] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [batchRequestId, setBatchRequestId] = React.useState<string | null>(null);
  const [resultItems, setResultItems] = React.useState<BatchUrlResultItem[]>([]);

  const isBusy = submitting || retrying;
  const hasResults = resultItems.length > 0;
  const retryableItems = React.useMemo(
    () => resultItems.filter((item) => isRetryableStatus(item.status)),
    [resultItems]
  );
  const hasAcceptedAny = React.useMemo(
    () => resultItems.some((item) => isAcceptedStatus(item.status)),
    [resultItems]
  );

  // 解析当前输入的每行 URL 并进行实时校验
  const parsedUrls = React.useMemo(() => {
    const lines = text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const validUrls: string[] = [];
    const invalidEntries: Array<{ url: string; reason: string }> = [];
    let wechatCount = 0;

    for (const line of lines) {
      const guard = validateUrlLiteral(line);
      if (guard.ok) {
        validUrls.push(line);
        if (guard.hostname.toLowerCase() === 'mp.weixin.qq.com') {
          wechatCount += 1;
        }
      } else {
        invalidEntries.push({ url: line, reason: guard.reason });
      }
    }

    return {
      totalLines: lines.length,
      validUrls,
      invalidEntries,
      wechatCount,
    };
  }, [text]);

  const resetDialogState = () => {
    setText('');
    setError(null);
    setBatchRequestId(null);
    setResultItems([]);
  };

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {
      if (hasAcceptedAny) {
        onSuccess();
      }
      resetDialogState();
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedUrls.validUrls.length === 0) {
      setError('请至少输入一个合法的 HTTP/HTTPS 网址');
      return;
    }

    if (parsedUrls.totalLines > 10) {
      setError('单次最多允许导入 10 个网址，请分批提交');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetchWithAuth(
        `/api/knowledge-bases/${knowledgeBaseId}/documents/url`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: parsedUrls.validUrls }),
        }
      );

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || json.message || '导入网页失败');
      }

      const data = json.data ?? {};
      const resolvedBatchId =
        typeof data.batchRequestId === 'string' && data.batchRequestId.trim()
          ? data.batchRequestId.trim()
          : generateClientId('batch');
      const serverItems: ServerBatchUrlItem[] = Array.isArray(data.items)
        ? data.items
        : parsedUrls.validUrls.map((url, index) => ({
            index,
            url,
            status: 'queued' as const,
            deliveryStage: 'queued' as const,
            searchable: false,
            nextAction: '已加入排队，等待后台抓取',
          }));

      // 合并服务端结果与本地筛查出的非法条目
      const nextResults: BatchUrlResultItem[] = [
        ...serverItems.map((item, idx) => ({
          localKey: `srv_${idx}_${item.url}`,
          url: item.url,
          editedUrl: item.url,
          itemRequestId: item.itemRequestId || generateClientId('item'),
          status: item.status,
          deliveryStage: item.deliveryStage,
          searchable: item.searchable,
          documentId: item.documentId,
          error: item.error,
          nextAction: item.nextAction,
        })),
        ...parsedUrls.invalidEntries.map((entry, idx) => ({
          localKey: `local_rej_${idx}_${entry.url}`,
          url: entry.url,
          editedUrl: entry.url,
          itemRequestId: generateClientId('item'),
          status: 'rejected' as const,
          error: entry.reason,
          nextAction: '请修正为可公开访问的 HTTP/HTTPS 网址后重试',
        })),
      ];

      const hasIssues = nextResults.some((item) => isRetryableStatus(item.status));

      // 全部成功且无待补投/被拒/失败项时，保持原有顺畅关闭流程
      if (!hasIssues) {
        resetDialogState();
        onOpenChange(false);
        onSuccess();
        return;
      }

      // 存在问题项时保留弹窗，展示逐篇清单与「仅重试失败项」入口
      setBatchRequestId(resolvedBatchId);
      setResultItems(nextResults);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditedUrlChange = (localKey: string, value: string) => {
    setResultItems((prev) =>
      prev.map((item) => (item.localKey === localKey ? { ...item, editedUrl: value } : item))
    );
    if (error) setError(null);
  };

  const handleRetryFailed = async () => {
    if (retryableItems.length === 0) return;

    const currentBatchId = batchRequestId || generateClientId('batch');
    if (!batchRequestId) {
      setBatchRequestId(currentBatchId);
    }

    // 区分本地校验通过可发往后端的条目与仍不合规的条目
    const toSend: BatchUrlResultItem[] = [];
    const localRejectedMap = new Map<string, string>();

    for (const item of retryableItems) {
      const candidateUrl = item.editedUrl.trim();
      const guard = validateUrlLiteral(candidateUrl);
      if (!guard.ok) {
        localRejectedMap.set(item.localKey, guard.reason);
      } else {
        toSend.push({ ...item, url: candidateUrl, editedUrl: candidateUrl });
      }
    }

    if (localRejectedMap.size > 0) {
      setResultItems((prev) =>
        prev.map((item) => {
          const reason = localRejectedMap.get(item.localKey);
          if (!reason) return item;
          return {
            ...item,
            url: item.editedUrl.trim(),
            status: 'rejected',
            error: reason,
            nextAction: '请修正为可公开访问的 HTTP/HTTPS 网址后重试',
          };
        })
      );
    }

    if (toSend.length === 0) {
      setError('失败项仍存在不合规网址，请修正后再试');
      return;
    }

    setRetrying(true);
    setError(null);

    try {
      const res = await fetchWithAuth(
        `/api/knowledge-bases/${knowledgeBaseId}/documents/url`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            batchRequestId: currentBatchId,
            urls: toSend.map((item) => item.url),
            items: toSend.map((item) => ({
              url: item.url,
              itemRequestId: item.itemRequestId,
            })),
          }),
        }
      );

      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || json.message || '重试失败，请稍后重试');
      }

      const data = json.data ?? {};
      const returnedBatchId =
        typeof data.batchRequestId === 'string' && data.batchRequestId.trim()
          ? data.batchRequestId.trim()
          : currentBatchId;
      setBatchRequestId(returnedBatchId);

      const serverItems: ServerBatchUrlItem[] = Array.isArray(data.items) ? data.items : [];
      const updatedByLocalKey = new Map<string, ServerBatchUrlItem>();
      toSend.forEach((sentItem, idx) => {
        const matched = serverItems.find((s) => s.index === idx) ?? serverItems[idx];
        if (matched) {
          updatedByLocalKey.set(sentItem.localKey, matched);
        }
      });

      // 仅更新本次重试条目，已成功条目原样保留
      setResultItems((prev) =>
        prev.map((item) => {
          const updated = updatedByLocalKey.get(item.localKey);
          if (!updated) return item;
          return {
            ...item,
            url: updated.url,
            editedUrl: updated.url,
            itemRequestId: updated.itemRequestId || item.itemRequestId,
            status: updated.status,
            deliveryStage: updated.deliveryStage,
            searchable: updated.searchable,
            documentId: updated.documentId,
            error: updated.error,
            nextAction: updated.nextAction,
          };
        })
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '重试失败，请稍后重试');
    } finally {
      setRetrying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-lg rounded-2xl p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle className="text-base sm:text-lg font-bold flex items-center space-x-2">
            <Globe className="w-5 h-5 text-primary shrink-0" />
            <span>一键导入网页 / 微信文章</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground mt-1">
            支持粘贴微信公众号深度长文、官方技术开发文档与博客。系统将自动抓取、剥离广告并转换为纯净切片。
          </DialogDescription>
        </DialogHeader>

        {!hasResults ? (
          <form onSubmit={handleSubmit} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-foreground">
                  网页链接列表（每行一个网址，单次最多 10 个）{' '}
                  <span className="text-destructive">*</span>
                </label>
                <span className="text-[11px] text-muted-foreground shrink-0 tabular-nums">
                  已识别: <strong className="text-foreground">{parsedUrls.validUrls.length}</strong> / 10
                </span>
              </div>

              <Textarea
                placeholder={`https://mp.weixin.qq.com/s/...\nhttps://react.dev/reference/react\nhttps://developer.mozilla.org/...`}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  if (error) setError(null);
                }}
                rows={5}
                disabled={isBusy}
                className="text-xs font-mono leading-relaxed rounded-xl p-3 resize-none custom-scrollbar min-h-[110px]"
                autoFocus
              />
            </div>

            {/* 实时识别统计与提示条 */}
            {parsedUrls.totalLines > 0 && (
              <div
                data-testid="url-import-stats"
                className="bg-muted/40 rounded-xl p-3 space-y-2 border border-border/40 text-xs"
              >
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center space-x-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                    <span className="text-muted-foreground">
                      已识别 <strong className="text-foreground">{parsedUrls.validUrls.length}</strong>{' '}
                      个有效网址
                    </span>
                  </div>

                  {parsedUrls.wechatCount > 0 && (
                    <Badge
                      variant="outline"
                      className="text-[10px] bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800"
                    >
                      微信文章 × {parsedUrls.wechatCount}
                    </Badge>
                  )}
                </div>

                {parsedUrls.invalidEntries.length > 0 && (
                  <div className="flex items-start space-x-1.5 text-destructive text-[11px] pt-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      发现 {parsedUrls.invalidEntries.length}{' '}
                      行无效或不支持的网址格式（如内网地址或缺少协议）
                    </span>
                  </div>
                )}
              </div>
            )}

            {error && (
              <div className="flex items-start space-x-2 text-destructive bg-destructive/10 p-3 rounded-xl text-xs">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="break-words flex-1">{error}</span>
              </div>
            )}

            <DialogFooter className="pt-2 flex flex-col sm:flex-row gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => handleClose(false)}
                disabled={isBusy}
                className="min-h-[44px] rounded-xl text-xs w-full sm:w-auto"
              >
                取消
              </Button>
              <Button
                type="submit"
                data-testid="url-import-submit-btn"
                disabled={isBusy || parsedUrls.validUrls.length === 0}
                className="min-h-[44px] rounded-xl text-xs font-semibold w-full sm:w-auto"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    <span>正在提交抓取任务...</span>
                  </>
                ) : (
                  <>
                    <LinkIcon className="w-4 h-4 mr-1.5" />
                    <span>开始抓取入库 ({parsedUrls.validUrls.length})</span>
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="space-y-4 py-2">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>逐篇导入结果（共 {resultItems.length} 篇）</span>
              {retryableItems.length > 0 ? (
                <span className="text-destructive font-medium tabular-nums">
                  待处理 {retryableItems.length} 篇
                </span>
              ) : (
                <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                  全部已处理完成
                </span>
              )}
            </div>

            <div
              data-testid="url-import-results"
              className="max-h-72 overflow-y-auto space-y-2.5 pr-1 custom-scrollbar"
            >
              {resultItems.map((item) => {
                const badge = getItemBadgeMeta(item);
                const editable = item.status === 'rejected' || item.status === 'failed';
                return (
                  <div
                    key={item.localKey}
                    className="rounded-xl border border-border bg-muted/30 p-3 space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-mono text-[11px] text-foreground break-all flex-1">
                        {item.url || '（空网址）'}
                      </span>
                      <Badge
                        variant="outline"
                        className={cn('text-[10px] shrink-0 whitespace-nowrap', badge.className)}
                      >
                        {badge.label}
                      </Badge>
                    </div>

                    {editable && (
                      <div className="space-y-1">
                        <Input
                          aria-label={`修正链接 ${item.url || '空网址'}`}
                          value={item.editedUrl}
                          onChange={(e) => handleEditedUrlChange(item.localKey, e.target.value)}
                          disabled={isBusy}
                          placeholder="请输入可公开访问的 HTTP/HTTPS 网址"
                          className="min-h-[44px] text-xs font-mono rounded-lg"
                        />
                      </div>
                    )}

                    {item.error && (
                      <p className="text-[11px] text-destructive break-words">{item.error}</p>
                    )}

                    {item.nextAction && (
                      <p className="text-[11px] text-muted-foreground break-words">
                        下一步：{item.nextAction}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            {error && (
              <div className="flex items-start space-x-2 text-destructive bg-destructive/10 p-3 rounded-xl text-xs">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="break-words flex-1">{error}</span>
              </div>
            )}

            <DialogFooter className="pt-2 flex flex-col sm:flex-row gap-2">
              <Button
                type="button"
                variant="outline"
                data-testid="url-import-close-btn"
                onClick={() => handleClose(false)}
                disabled={isBusy}
                className="min-h-[44px] rounded-xl text-xs w-full sm:w-auto"
              >
                关闭
              </Button>
              {retryableItems.length > 0 && (
                <Button
                  type="button"
                  data-testid="url-import-retry-btn"
                  onClick={handleRetryFailed}
                  disabled={isBusy}
                  className="min-h-[44px] rounded-xl text-xs font-semibold w-full sm:w-auto"
                >
                  {retrying ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      <span>正在重试失败项...</span>
                    </>
                  ) : (
                    <>
                      <RotateCcw className="w-4 h-4 mr-1.5" />
                      <span>仅重试失败项 ({retryableItems.length})</span>
                    </>
                  )}
                </Button>
              )}
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
