'use client';

/**
 * Artifact 一键发送到外部工具弹窗（T4 / ADR-0100 决策 5）
 *
 * 设计与安全纪律：
 * - 弹窗确认即显式人审，直发不经过大模型（0 Token）；
 * - 仅从纯浏览器安全模块 `@/lib/artifacts/dispatch-preview` 导入映射与裁剪逻辑；
 * - 实时以 tabular-nums 显示 UTF-8 字节数与平台上限，超限硬禁用发送按钮；
 * - 遵循 DESIGN.md §8.4 与移动端红线（触控热区 ≥44px、无横向溢出）。
 */

import * as React from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  ExternalLink,
  Loader2,
  Send,
  Webhook,
} from 'lucide-react';
import { toast } from 'sonner';
import type { Artifact } from '@repo/shared';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { fetchAgentTools, type SanitizedAgentTool } from '@/lib/api/agent-tools';
import { fetchConnectors, type FeishuDocsConnectorDto } from '@/lib/api/connectors';
import { MAX_ARTIFACT_DISPATCH_CONTENT_BYTES } from '@/schemas/artifact-dispatch.schema';
import { dispatchArtifactToTool } from '@/lib/api/artifact-dispatch';
import {
  buildDeterministicArtifactPreview,
  getWebhookArtifactMaxBytes,
  measureUtf8Bytes,
  resolveWebhookArtifactMapping,
} from '@/lib/artifacts/dispatch-preview';
import type { DispatchableArtifactType } from '@/schemas/artifact-dispatch.schema';

export interface ArtifactSendToolDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  artifact: Artifact | null;
}

function toDispatchableType(type: Artifact['type']): DispatchableArtifactType {
  if (type === 'table') return 'table';
  if (type === 'code') return 'code';
  return 'markdown';
}

export function ArtifactSendToolDialog({
  open,
  onOpenChange,
  artifact,
}: ArtifactSendToolDialogProps) {
  const [tools, setTools] = React.useState<SanitizedAgentTool[]>([]);
  const [connectors, setConnectors] = React.useState<FeishuDocsConnectorDto[]>([]);
  const [resultUrl, setResultUrl] = React.useState<string | null>(null);
  const [loadingTools, setLoadingTools] = React.useState(false); // qa-mutate-ignore: 初始未加载，打开弹窗即置 true
  const [selectedToolId, setSelectedToolId] = React.useState('');
  const [title, setTitle] = React.useState('');
  const [body, setBody] = React.useState('');
  const [truncatedNotice, setTruncatedNotice] = React.useState(false); // qa-mutate-ignore: 初始未截断，打开弹窗按目标重算
  const [submitting, setSubmitting] = React.useState(false); // qa-mutate-ignore: 初始未提交，点击确认置 true
  const [error, setError] = React.useState<string | null>(null);

  const selectedTool = React.useMemo(
    () => tools.find((item) => item.id === selectedToolId) ?? null, // qa-mutate-ignore: find 仅返回对象或 undefined，?? 与 || 等价
    [tools, selectedToolId]
  );

  const applyPreviewForTool = React.useCallback(
    (targetTool: SanitizedAgentTool | null, currentArtifact: Artifact, isConnector: boolean) => {
      setResultUrl(null);
      if (isConnector) {
        // 文档类连接器投递完整正文，不按群消息字节上限裁剪
        setTitle(currentArtifact.title || '未命名产物');
        setBody(currentArtifact.content);
        setTruncatedNotice(false);
        return;
      }
      const maxBytes = targetTool ? getWebhookArtifactMaxBytes(targetTool.url) : 15 * 1024;
      const preview = buildDeterministicArtifactPreview({
        title: currentArtifact.title || '未命名产物',
        content: currentArtifact.content,
        type: toDispatchableType(currentArtifact.type),
        maxBytes,
      });
      setTitle(preview.title);
      setBody(preview.body);
      setTruncatedNotice(preview.truncated);
    },
    []
  );

  const loadTools = React.useCallback(async () => {
    setLoadingTools(true);
    setError(null);
    try {
      const [list, connectorList] = await Promise.all([
        fetchAgentTools(),
        fetchConnectors().catch(() => [] as FeishuDocsConnectorDto[]),
      ]);
      setTools(list);
      setConnectors(connectorList);
      const enabledFeishu = connectorList.find((c) => c.provider === 'feishu_docs' && c.enabled);
      const firstSupported = list.find(
        (tool) => tool.enabled && resolveWebhookArtifactMapping(tool).supported
      );
      if (enabledFeishu) {
        setSelectedToolId('connector:feishu_docs');
        if (artifact) applyPreviewForTool(null, artifact, true);
      } else {
        setSelectedToolId(firstSupported?.id ?? ''); // qa-mutate-ignore: 工具 id 永不为空串，?? 与 || 等价
        if (artifact) {
          applyPreviewForTool(firstSupported ?? null, artifact, false); // qa-mutate-ignore: firstSupported 为对象或 undefined，?? 与 || 等价
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取工具列表失败');
    } finally {
      setLoadingTools(false);
    }
  }, [applyPreviewForTool, artifact]);

  const prevOpenRef = React.useRef(false);
  React.useEffect(() => {
    if (open && !prevOpenRef.current && artifact && artifact.type !== 'image') {
      void loadTools();
    }
    prevOpenRef.current = open;
  }, [open, artifact, loadTools]);

  if (!artifact || artifact.type === 'image') return null;

  const isConnectorSelected = selectedToolId.startsWith('connector:');
  const maxBytes = isConnectorSelected
    ? MAX_ARTIFACT_DISPATCH_CONTENT_BYTES
    : selectedTool
      ? getWebhookArtifactMaxBytes(selectedTool.url)
      : 15 * 1024;
  const currentBytes = measureUtf8Bytes(body);
  const isOverLimit = currentBytes > maxBytes;
  const requiredKeyword = isConnectorSelected ? '' : (selectedTool?.requiredKeyword?.trim() || '');
  const isKeywordMissing =
    Boolean(requiredKeyword) && !`${title}\n${body}`.includes(requiredKeyword);

  const enabledFeishuConnector = connectors.find(
    (c) => c.provider === 'feishu_docs' && c.enabled
  );
  const supportedEnabledCount =
    (enabledFeishuConnector ? 1 : 0) +
    tools.filter((tool) => tool.enabled && resolveWebhookArtifactMapping(tool).supported).length;

  const handleSelectTool = (nextId: string) => {
    setSelectedToolId(nextId);
    setError(null);
    if (nextId.startsWith('connector:')) {
      applyPreviewForTool(null, artifact, true);
      return;
    }
    const nextTool = tools.find((item) => item.id === nextId) ?? null;
    applyPreviewForTool(nextTool, artifact, false);
  };

  const handleSubmit = async () => {
    if (!selectedTool && !isConnectorSelected) {
      setError('请选择要发送的目标工具');
      return;
    }
    if (!title.trim()) {
      setError('发送标题不能为空');
      return;
    }
    if (!body.trim()) {
      setError('发送正文不能为空');
      return;
    }
    if (isOverLimit) {
      setError(`发送正文超出目标平台上限（${currentBytes} / ${maxBytes} 字节），请精简后再试`);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await dispatchArtifactToTool({
        artifactId: artifact.id,
        title: artifact.title || '未命名产物',
        content: artifact.content,
        type: toDispatchableType(artifact.type),
        targetKind: isConnectorSelected ? 'connector' : 'webhook',
        targetId: isConnectorSelected ? 'feishu_docs' : selectedTool!.id,
        overrides: {
          title: title.trim(),
          body,
        },
      });
      if (res.url) {
        toast.success(`已发送至「${res.targetName}」`, {
          action: {
            label: '打开文档',
            onClick: () => window.open(res.url, '_blank', 'noopener,noreferrer'),
          },
        });
      } else {
        toast.success(`已发送至「${res.targetName}」`);
      }
      if (res.url) setResultUrl(res.url);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送产物失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="artifact-send-tool-dialog"
        className="max-h-[88vh] overflow-y-auto rounded-2xl p-5 sm:max-w-[520px] sm:p-6 gap-4"
      >
        <DialogHeader className="space-y-1.5 text-left">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Send className="h-4 w-4" />
            </div>
            <div>
              <DialogTitle className="text-base font-bold text-foreground sm:text-lg">
                发送到我的工具
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                确定性直发（0 模型 Token），预览确认后将立即发送至所选目标
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          {/* 目标工具选择 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="dispatch-target-tool" className="font-medium text-foreground">
                目标工具
              </label>
              {loadingTools && (
                <span className="text-[11px] text-muted-foreground">正在加载工具…</span>
              )}
            </div>

            {tools.length === 0 && !enabledFeishuConnector && !loadingTools ? (
              <div className="rounded-xl border border-dashed border-border p-4 text-center text-muted-foreground">
                <p>尚未配置可用的工具（可在「我的工具 → 官方连接器」启用飞书云文档，或添加 Webhook）</p>
                <Link
                  href="/tools#webhook"
                  onClick={() => onOpenChange(false)}
                  className="mt-2 inline-flex min-h-[44px] items-center gap-1 font-medium text-primary hover:underline"
                >
                  前往我的工具添加
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
              </div>
            ) : (
              <div className="space-y-2">
                <select
                  id="dispatch-target-tool"
                  data-testid="dispatch-tool-select"
                  value={selectedToolId}
                  onChange={(e) => handleSelectTool(e.target.value)}
                  className="h-11 w-full rounded-xl border border-border/80 bg-background px-3 text-xs text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                >
                  {enabledFeishuConnector && (
                    <option value="connector:feishu_docs">飞书云文档（官方连接器 · 归档全文）</option>
                  )}
                  {supportedEnabledCount === 0 && (
                    <option value="">暂无支持一键直发的已启用工具</option>
                  )}
                  {tools.map((tool) => {
                    const mapping = resolveWebhookArtifactMapping(tool);
                    const disabled = !tool.enabled || !mapping.supported;
                    const suffix = !tool.enabled
                      ? '（已停用）'
                      : !mapping.supported
                        ? `（不支持：${mapping.reason}）`
                        : '';
                    return (
                      <option key={tool.id} value={tool.id} disabled={disabled}>
                        {tool.name}
                        {suffix}
                      </option>
                    );
                  })}
                </select>
                {isConnectorSelected && (
                  <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                    <Send className="h-3.5 w-3.5 shrink-0" />
                    <span>将创建一篇飞书云文档，所有权归你本人</span>
                  </div>
                )}
                {resultUrl && (
                  <a
                    href={resultUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center font-medium text-primary underline"
                  >
                    打开刚创建的飞书文档
                  </a>
                )}
                {!isConnectorSelected && selectedTool && (
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Webhook className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{selectedTool.description || selectedTool.url}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 标题微调 */}
          <div className="space-y-1.5">
            <label htmlFor="dispatch-title-input" className="font-medium text-foreground">
              发送标题
            </label>
            <Input
              id="dispatch-title-input"
              data-testid="dispatch-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={160}
              placeholder="请输入发送标题"
              className="h-11 rounded-xl text-xs"
            />
          </div>

          {/* 确定性裁剪正文预览与编辑 */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="dispatch-body-input" className="font-medium text-foreground">
                发送正文预览（可编辑）
              </label>
              <span
                data-testid="dispatch-byte-counter"
                className={cn(
                  'tabular-nums text-[11px] font-medium',
                  isOverLimit ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'
                )}
              >
                {isConnectorSelected ? `完整归档（${currentBytes.toLocaleString()} 字节）` : `${currentBytes} / ${maxBytes} 字节`}
              </span>
            </div>
            <textarea
              id="dispatch-body-input"
              data-testid="dispatch-body-input"
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                if (error) setError(null);
              }}
              rows={8}
              className={cn(
                'w-full rounded-xl border bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground outline-none focus:ring-2',
                isOverLimit
                  ? 'border-rose-500/70 focus:border-rose-500 focus:ring-rose-500/20'
                  : 'border-border/80 focus:border-primary focus:ring-primary/20'
              )}
            />
            {truncatedNotice && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                原文较长，已按目标平台容量确定性截取前段；你可在发送前继续精简调整。
              </p>
            )}
          </div>

          {/* 自定义关键词提示 */}
          {requiredKeyword && (
            <div
              data-testid="dispatch-keyword-hint"
              className={cn(
                'flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px]',
                isKeywordMissing
                  ? 'border-amber-300/80 bg-amber-50/80 text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200'
                  : 'border-emerald-200/80 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200'
              )}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {isKeywordMissing
                  ? `该工具要求内容包含关键词「${requiredKeyword}」，当前尚未命中，发送会被本地拦截。`
                  : `已包含必填关键词「${requiredKeyword}」。`}
              </span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-700 dark:text-rose-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <DialogFooter className="flex-row items-center justify-end gap-2 border-t border-border/40 pt-3">
          <Button
            type="button"
            variant="ghost"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
            className="min-h-[44px] rounded-xl px-4 text-xs"
          >
            取消
          </Button>
          <Button
            type="button"
            data-testid="confirm-dispatch-btn"
            disabled={submitting || (!selectedTool && !isConnectorSelected) || isOverLimit || !body.trim() || !title.trim()}
            onClick={() => void handleSubmit()}
            className="min-h-[44px] rounded-xl px-5 text-xs"
          >
            {submitting ? (
              <>
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                正在发送…
              </>
            ) : (
              <>
                <Send className="mr-1.5 h-3.5 w-3.5" />
                确认发送
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
