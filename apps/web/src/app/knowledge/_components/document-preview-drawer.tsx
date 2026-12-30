'use client';

/**
 * 知识库文档全文预览滑动抽屉组件 (DocumentPreviewDrawer)
 *
 * 交互契约：
 * 1. 响应式布局：桌面端呈现为右侧 Sheet 宽抽屉（占宽 ~640px），移动端呈现为全屏/底部 Drawer；
 * 2. 多格式渲染：Markdown/TXT 原生排版渲染并支持代码高亮与一键复制；PDF 展示提取章节文本并提供原件外链；
 * 3. 容错与无障碍：加载展示平滑骨架屏，错误展示中文友好重试面板；所有触控按钮热区 >= 44x44px；
 * 4. 锚点与穿梭：接收 focusedAnchor 并支持高亮定位与多切片轮播控制器。
 */

import React from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchWithAuth } from '@/lib/api/client';
import { saveCitationReturnState } from '@/lib/chat/citation-return-state';
import { cn } from '@/lib/utils';
import { CodeBlock } from '@/components/chat/code-block';
import { MarkdownImage } from '@/components/shared/markdown-image';
import { saveAs } from 'file-saver';
import { toast } from 'sonner';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  X,
  FileText,
  ExternalLink,
  Download,
  RefreshCw,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Hash,
  Sparkles,
  Info,
  Trash2,
} from 'lucide-react';
import type { DocumentPreviewData } from '@/lib/rag/document-preview-contract';
import type { DocumentStatus } from '@repo/shared';
import type { FocusedCitationAnchor, MatchedCitationAnchor } from '@/types/citation';

export interface DocumentPreviewDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  knowledgeBaseId: string | null;
  documentId: string | null;
  documentName?: string;
  documentVersion?: number;
  initialStatus?: DocumentStatus;
  initialErrorMessage?: string | null;
  /** 当前选中的切片锚点 */
  focusedAnchor?: FocusedCitationAnchor;
  /** 当前文档命中过的所有切片集合（用于导航器） */
  allMatchedAnchors?: MatchedCitationAnchor[];
  /** 切换高亮切片时的回调（如由 Navigator 触发） */
  onSelectAnchor?: (anchor: MatchedCitationAnchor) => void;
  /** 是否模态阻塞，默认 true；聊天页传 false 时隐藏遮罩实现非模态边看边聊 (TC02 / ADR-0025) */
  modal?: boolean;
  /** 已废弃：保留可选字段仅兼容既有调用方；按 ADR-0106 客户端绝不回退渲染原文快照 */
  fallbackSnippet?: string;
  /** 外链来源 URL (ADR-0028) */
  sourceUrl?: string | null;
  /** 可选删除回调（仅在 /knowledge 工作区传入，/chat 引用抽屉不展示删除入口） */
  onDelete?: (documentId: string) => void;
  /** 从聊天引用打开时传入当前会话 ID，用于渲染「前往知识库」并保存返回位置 */
  conversationId?: string | null;
  /** 从聊天引用打开时传入来源消息 ID，用于保存返回位置 */
  messageId?: string | null;
  /** 点击「前往知识库」时读取原对话滚动位置 */
  getReturnScrollTop?: () => number;
  /** 重新联网核验确认来源已删除时回调，通知上层清理残留引用状态并保留旧答正文 */
  onSourceInvalidated?: (payload: {
    knowledgeBaseId: string;
    documentId: string;
    reason: 'deleted';
  }) => void;
}

/** sourceFormat 的用户可读徽标文案；unknown 不得冒充 Markdown */
const SOURCE_FORMAT_LABELS: Record<DocumentPreviewData['sourceFormat'], string> = {
  pdf: 'PDF',
  md: 'Markdown',
  txt: 'TXT',
  docx: 'Word',
  xlsx: 'Excel',
  csv: 'CSV',
  unknown: '未知格式',
};

/** ready 归一化预览的静态披露；不虚构行、列或工作表数量 */
function resolveNormalizedNotice(data: DocumentPreviewData | null): string | null {
  if (!data || data.status !== 'ready') {
    return null;
  }
  if (data.sourceFormat === 'docx') {
    return '预览为归一化文本，图片与原始版式可能未保留；完整事实请以原件为准。';
  }
  if (data.sourceFormat === 'xlsx' || data.sourceFormat === 'csv') {
    return '预览为归一化表格，可能未展示全部工作表、行或列；完整事实请以原件为准。';
  }
  return null;
}

/** 内部 API 下载路由需要 Bearer Token，必须先经认证请求取回字节 */
function isAuthenticatedDownloadPath(url: string): boolean {
  // 正向白名单天然免疫 `//host` 与 `/\host` 协议相对逃逸
  return url.startsWith('/api/');
}

/** 外部签名直链可以交给浏览器原生下载，不附加平台凭据 */
function isExternalDownloadUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** 下载入口文案：可访问名、title 与可见文案共用同一来源 */
function getDownloadActionLabel(
  downloading: boolean,
  sourceFormat?: DocumentPreviewData['sourceFormat']
): string {
  if (downloading) {
    return '下载中';
  }
  return sourceFormat === 'pdf' ? '查看原版 PDF' : '下载原文件';
}

/** 不可核验状态原因：离线 / 网络异常 / 服务端临时故障 / 引用位置不明 (ADR-0106) */
type UnverifiableReason = 'offline' | 'network' | 'server' | 'unverifiable_locator' | null;

/** 来源被拦截时的结构化错误状态（严格区分删除、归档与版本回收） */
type SourceErrorState =
  | { kind: 'deleted'; message: string }
  | { kind: 'archived'; message: string }
  | {
      kind: 'reclaimed';
      message: string;
      requestedVersion: number;
      currentServingVersion: number | null;
      latestVersion: number | null;
      canViewLatest: boolean;
    }
  | { kind: 'generic'; message: string };

/** 格式化锚点的表格工作表与行列定位文案 */
function formatSpreadsheetLocation(anchor?: FocusedCitationAnchor): string | null {
  if (!anchor) return null;
  const parts: string[] = [];
  if (anchor.sheetName) parts.push(anchor.sheetName);
  if (anchor.rowRange) parts.push(`第 ${anchor.rowRange} 行`);
  if (anchor.columnRange) parts.push(`${anchor.columnRange} 列`);
  return parts.length > 0 ? parts.join(' · ') : null; // qa-mutate-ignore: 空数组 join 返回空串与 null 均为 falsy，渲染判断语义等价
}

/** 判断错误是否属于离线、网络断开或请求超时等临时性无法核验场景 */
function isTransientNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) { // qa-mutate-ignore: 上游 fetch 前已按 navigator.onLine 短路置 offline，catch 分支为双重防御
    return true; // qa-mutate-ignore: 同上，上游已短路，仅作异常竞态兜底
  }
  if (err instanceof TypeError) {
    return true;
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      return true;
    }
    return /failed to fetch|network|timeout|超时|网络/i.test(err.message);
  }
  return false; // qa-mutate-ignore: 非 Error 实例网络判断兜底
}

/** 判断引用定位是否明确无法核验（不得按同名文档替代） */
function isUnverifiableLocator(params: {
  knowledgeBaseId: string | null;
  documentId: string | null;
  documentVersion?: number;
  focusedAnchor?: FocusedCitationAnchor;
}): boolean {
  const { knowledgeBaseId, documentId, documentVersion, focusedAnchor } = params;
  const anchorStatus = (focusedAnchor as { locatorStatus?: string } | undefined)?.locatorStatus;
  if (anchorStatus === 'unverifiable') {
    return true;
  }
  if (!knowledgeBaseId || !documentId || !documentId.trim()) { // qa-mutate-ignore: trim 对纯空白串双保险
    return true;
  }
  if (
    documentVersion !== undefined &&
    (!Number.isInteger(documentVersion) || documentVersion <= 0)
  ) {
    return true;
  }
  return false;
}

export function DocumentPreviewDrawer({
  open,
  onOpenChange,
  knowledgeBaseId,
  documentId,
  documentName,
  documentVersion,
  initialStatus,
  initialErrorMessage,
  focusedAnchor,
  allMatchedAnchors = [],
  onSelectAnchor,
  modal = true,
  sourceUrl,
  onDelete,
  conversationId,
  messageId,
  getReturnScrollTop,
  onSourceInvalidated,
}: DocumentPreviewDrawerProps) {
  const [data, setData] = React.useState<DocumentPreviewData | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [downloading, setDownloading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [sourceError, setSourceError] = React.useState<SourceErrorState | null>(null);
  const [unverifiableReason, setUnverifiableReason] = React.useState<UnverifiableReason>(null);
  const [activeVersionOverride, setActiveVersionOverride] = React.useState<number | null>(null);
  const [highlightClearedForLatest, setHighlightClearedForLatest] = React.useState(false);
  const downloadInFlightRef = React.useRef(false);
  // 请求代际序号：离线切换或关闭抽屉时递增，丢弃晚到的过期响应
  const requestSeqRef = React.useRef(0);

  const requestedVersion = activeVersionOverride ?? documentVersion;
  const effectiveFocusedAnchor = highlightClearedForLatest ? undefined : focusedAnchor;

  // 切换文档或关闭抽屉时重置版本覆盖与高亮清除状态
  React.useEffect(() => {
    setActiveVersionOverride(null);
    setHighlightClearedForLatest(false);
    setSourceError(null);
  }, [open, knowledgeBaseId, documentId, documentVersion]);

  // 计算当前有效文档状态与错误提示 (US-12)
  const effectiveStatus = data?.status || initialStatus || 'ready';
  const effectiveErrorMessage = data?.errorMessage || initialErrorMessage || null;
  const readyChunks = data?.chunks ?? [];
  const normalizedNotice = resolveNormalizedNotice(data);
  const spreadsheetLocation = formatSpreadsheetLocation(effectiveFocusedAnchor);
  // 可访问名与可见文案同源，窄屏隐藏文字时仍由 aria-label 朗读
  const downloadActionLabel = getDownloadActionLabel(downloading, data?.sourceFormat);

  // 滚动容器引用与高亮节点引用
  const contentContainerRef = React.useRef<HTMLDivElement>(null);
  const highlightedRef = React.useRef<HTMLDivElement>(null);

  // 加载文档内容（显式传入目标版本，严格区分删除/归档/回收/临时故障）
  const loadContent = React.useCallback(async () => {
    const currentSeq = ++requestSeqRef.current;

    if (
      isUnverifiableLocator({
        knowledgeBaseId,
        documentId,
        documentVersion: requestedVersion,
        focusedAnchor: effectiveFocusedAnchor,
      })
    ) {
      setData(null);
      setError(null);
      setSourceError(null);
      setLoading(false);
      setUnverifiableReason('unverifiable_locator');
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setData(null);
      setError(null);
      setSourceError(null);
      setLoading(false);
      setUnverifiableReason('offline');
      return;
    }

    setLoading(true);
    setError(null);
    setSourceError(null);
    setUnverifiableReason(null);

    try {
      const versionQuery =
        requestedVersion !== undefined && Number.isInteger(requestedVersion) && requestedVersion > 0
          ? `?version=${requestedVersion}`
          : '';
      const res = await fetchWithAuth(
        `/api/knowledge-bases/${knowledgeBaseId}/documents/${documentId}/content${versionQuery}`
      );
      const json = await res.json().catch(() => ({}));

      // 忽略离线切换或关闭抽屉后才返回的过期响应
      if (currentSeq !== requestSeqRef.current) return;

      if (!res.ok || !json.success) {
        const code = typeof json.code === 'string' ? json.code : undefined;
        const msg = json.error || json.message || '加载文档内容失败';

        if (code === 'SOURCE_DELETED') {
          setData(null);
          setUnverifiableReason(null);
          setSourceError({
            kind: 'deleted',
            message: '该来源已被删除，无法查看原版引用；原回答正文仍可阅读。',
          });
          setError('该来源已被删除，无法查看原版引用；原回答正文仍可阅读。');
          if (knowledgeBaseId && documentId) {
            onSourceInvalidated?.({ knowledgeBaseId, documentId, reason: 'deleted' });
          }
          return;
        }

        if (code === 'SOURCE_ARCHIVED') {
          setData(null);
          setUnverifiableReason(null);
          const archivedMsg = msg.includes('归档')
            ? msg
            : '该知识库已归档，已暂停查看原文；恢复活跃后可继续查阅。';
          setSourceError({ kind: 'archived', message: archivedMsg });
          setError(archivedMsg);
          return;
        }

        if (code === 'VERSION_RECLAIMED') {
          const details = (json.details ?? {}) as Record<string, unknown>;
          const reqVer =
            typeof details.requestedVersion === 'number'
              ? details.requestedVersion
              : requestedVersion ?? 1;
          const curServing =
            typeof details.currentServingVersion === 'number'
              ? details.currentServingVersion
              : null;
          const latestVer =
            typeof details.latestVersion === 'number' ? details.latestVersion : null;
          const canViewLatest = Boolean(details.canViewLatest) && curServing !== null;
          setData(null);
          setUnverifiableReason(null);
          setSourceError({
            kind: 'reclaimed',
            message: `原版本 v${reqVer} 已回收，无法查看原版依据。`,
            requestedVersion: reqVer,
            currentServingVersion: curServing,
            latestVersion: latestVer,
            canViewLatest,
          });
          setError(`原版本 v${reqVer} 已回收，无法查看原版依据。`);
          return;
        }

        // 5xx 临时故障一律按「暂时无法核验来源，请稍后重试」处理，绝不误报已删除
        if (typeof res.status === 'number' && res.status >= 500) {
          setData(null);
          setSourceError(null);
          setError(null);
          setUnverifiableReason('server');
          return;
        }

        throw new Error(msg);
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setData(null);
        setUnverifiableReason('offline');
        return;
      }

      setData(json.data);
    } catch (err: unknown) {
      if (currentSeq !== requestSeqRef.current) return;
      console.error('[DocumentPreviewDrawer] 加载失败:', err);
      setData(null);
      if (isTransientNetworkError(err)) {
        setError(null);
        setSourceError(null);
        setUnverifiableReason('network');
      } else {
        const message = err instanceof Error ? err.message : '加载文档失败，请稍后重试';
        setSourceError({ kind: 'generic', message });
        setError(message);
      }
    } finally {
      if (currentSeq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [knowledgeBaseId, documentId, requestedVersion, effectiveFocusedAnchor, onSourceInvalidated]);

  // 监听网络离线/恢复与标签页重新可见：重新联网或切回窗口时立即核验来源状态 (ADR-0106)
  React.useEffect(() => {
    if (!open || typeof window === 'undefined') return;

    const handleOffline = () => {
      requestSeqRef.current += 1;
      setData(null);
      setError(null);
      setSourceError(null);
      setLoading(false);
      setUnverifiableReason('offline');
    };

    const handleOnline = () => {
      setUnverifiableReason((prev) => (prev === 'offline' ? null : prev));
      void loadContent();
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void loadContent();
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [open, loadContent]);

  // 依赖变化时请求内容
  React.useEffect(() => {
    if (open) {
      void loadContent();
    } else {
      requestSeqRef.current += 1;
      setData(null);
      setError(null);
      setSourceError(null);
      setUnverifiableReason(null);
    }
  }, [open, loadContent]);

  // 切换到最新版并清除原版本同序号高亮（防止误高亮最新版同序号片段）
  const handleViewLatestVersion = React.useCallback((targetVersion: number) => {
    setHighlightClearedForLatest(true);
    setSourceError(null);
    setError(null);
    setActiveVersionOverride(targetVersion);
  }, []);

  // 前往知识库前保存原会话与滚动位置
  const goToKnowledgeHref = React.useMemo(() => {
    if (!conversationId || !knowledgeBaseId || !documentId) return null;
    const params = new URLSearchParams({
      kbId: knowledgeBaseId,
      docId: documentId,
      fromChat: '1',
      conversationId,
    });
    return `/knowledge?${params.toString()}`;
  }, [conversationId, knowledgeBaseId, documentId]);

  const handleGoToKnowledgeClick = React.useCallback(() => {
    if (!conversationId) return;
    saveCitationReturnState({
      conversationId,
      ...(messageId ? { messageId } : {}),
      scrollTop: getReturnScrollTop?.() ?? 0,
    });
  }, [conversationId, messageId, getReturnScrollTop]);

  // 三态分流：内部 API 附加凭据取字节，外部签名直链交给浏览器，其余地址 fail-closed
  const handleDownloadClick = React.useCallback(
    async (event: React.MouseEvent<HTMLAnchorElement>) => {
      const url = data?.originalUrl;
      if (!url) {
        event.preventDefault();
        return;
      }

      if (isExternalDownloadUrl(url)) {
        return;
      }

      if (!isAuthenticatedDownloadPath(url)) {
        event.preventDefault();
        console.warn('[DocumentPreviewDrawer] 拒绝非法的下载链接:', url);
        return;
      }

      event.preventDefault();
      if (downloadInFlightRef.current) {
        return;
      }

      downloadInFlightRef.current = true;
      setDownloading(true);
      try {
        const res = await fetchWithAuth(url);
        if (!res.ok) {
          throw new Error(`下载失败（HTTP ${res.status}）`);
        }
        const blob = await res.blob();
        saveAs(blob, data.name || 'document');
      } catch (err: unknown) {
        console.error('[DocumentPreviewDrawer] 下载源资产失败:', err);
        const message =
          err instanceof Error && err.message.startsWith('下载失败')
            ? err.message
            : '下载文档失败，请稍后重试';
        toast.error(message);
      } finally {
        downloadInFlightRef.current = false;
        setDownloading(false);
      }
    },
    [data]
  );

  // 自动滚动至高亮切片（聚焦平滑滚动）
  React.useEffect(() => {
    if (!loading && data && effectiveFocusedAnchor && highlightedRef.current) {
      const timer = setTimeout(() => {
        highlightedRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [loading, data, effectiveFocusedAnchor]);

  // Markdown 自定义组件：将 pre 转为可一键复制代码块，表格包裹支持横向平滑滚动与热区适配
  const markdownComponents = React.useMemo(() => {
    return {
      pre({ children }: any) {
        if (React.isValidElement(children)) {
          const codeProps: any = children.props || {};
          const className = codeProps.className || '';
          const match = /language-(\w+)/.exec(className);
          const language = match ? match[1] : 'text';
          const codeText = Array.isArray(codeProps.children)
            ? codeProps.children.join('')
            : String(codeProps.children || '');

          return (
            <CodeBlock language={language} className={className}>
              {codeText.replace(/\n$/, '')}
            </CodeBlock>
          );
        }
        return <pre>{children}</pre>;
      },
      table({ children }: any) {
        return (
          <div className="overflow-x-auto my-3 rounded-xl border border-border/60 bg-muted/10 max-w-full">
            <table className="w-full text-xs text-left border-collapse">{children}</table>
          </div>
        );
      },
      th({ children }: any) {
        return (
          <th className="px-3.5 py-2.5 bg-muted/40 font-semibold border-b border-border/60 text-foreground whitespace-nowrap">
            {children}
          </th>
        );
      },
      td({ children }: any) {
        return (
          <td className="px-3.5 py-2 border-b border-border/30 text-muted-foreground whitespace-nowrap text-xs">
            {children}
          </td>
        );
      },
      img: MarkdownImage,
    };
  }, []);

  // 计算当前高亮切片在列表中的序号
  const currentAnchorIndex = React.useMemo(() => {
    if (!effectiveFocusedAnchor || allMatchedAnchors.length === 0) return -1;
    return allMatchedAnchors.findIndex((a) => a.chunkIndex === effectiveFocusedAnchor.chunkIndex);
  }, [effectiveFocusedAnchor, allMatchedAnchors]);

  // 处理跨切片穿梭跳转
  const handleNavigateAnchor = (direction: 'prev' | 'next') => {
    if (allMatchedAnchors.length === 0 || !onSelectAnchor) return;

    let targetIdx = direction === 'next' ? currentAnchorIndex + 1 : currentAnchorIndex - 1;
    if (targetIdx < 0) targetIdx = allMatchedAnchors.length - 1;
    if (targetIdx >= allMatchedAnchors.length) targetIdx = 0;

    const targetAnchor = allMatchedAnchors[targetIdx];
    if (targetAnchor) {
      onSelectAnchor(targetAnchor);
    }
  };

  if (!open) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal={modal}>
      <DialogContent
        data-testid="document-preview-drawer-content"
        showClose={false}
        contentAnimation="none"
        hideOverlay={!modal}
        overlayClassName={modal ? 'bg-black/40 backdrop-blur-sm' : 'hidden pointer-events-none'}
        className="!fixed !left-auto !right-0 !top-0 !translate-x-0 !translate-y-0 h-full w-full sm:w-[600px] lg:w-[680px] max-w-full p-0 gap-0 border-l border-border/70 bg-card shadow-2xl flex flex-col z-50 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right duration-300 rounded-none sm:rounded-l-2xl overflow-hidden"
      >
        <div data-testid="document-preview-drawer" className="flex h-full flex-col">
        {/* 抽屉头部 */}
        <DialogHeader className="p-4 sm:p-5 border-b border-border/50 bg-muted/20 shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start space-x-3 min-w-0 flex-1">
              <div className="w-9 h-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5">
                <FileText className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <DialogTitle className="text-base sm:text-lg font-bold text-foreground truncate">
                  {data?.name || documentName || '文档全文预览'}
                </DialogTitle>
                <DialogDescription
                  asChild
                  className="text-xs text-muted-foreground mt-1 flex items-center flex-wrap gap-2"
                >
                  <div>
                    <span>版本: v{data?.version ?? documentVersion ?? 1}</span>
                    {data?.chunkCount != null && (
                      <>
                        <span>•</span>
                        <span>{data.chunkCount} 个切片</span>
                      </>
                    )}
                    {data?.sourceFormat && (
                      <>
                        <span>•</span>
                        <Badge
                          variant="secondary"
                          data-testid="document-format-badge"
                          className="rounded-full px-1.5 py-0 text-xs font-medium"
                        >
                          {SOURCE_FORMAT_LABELS[data.sourceFormat] ?? '未知格式'}
                        </Badge>
                      </>
                    )}
                    {effectiveStatus !== 'ready' && (
                      <>
                        <span>•</span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                            effectiveStatus === 'failed'
                              ? 'bg-destructive/15 text-destructive'
                              : 'bg-secondary text-secondary-foreground'
                          }`}
                        >
                          {effectiveStatus === 'failed' ? '失败' : '索引中'}
                        </span>
                      </>
                    )}
                  </div>
                </DialogDescription>
              </div>
            </div>

            {/* 右上角操作区：前往知识库、PDF原版链接、网页跳转原文与关闭按钮 */}
            <div className="flex items-center space-x-1.5 shrink-0">
              {goToKnowledgeHref && (
                <Button
                  variant="outline"
                  size="sm"
                  asChild
                  className="min-h-[44px] min-w-[44px] px-3 rounded-xl text-xs gap-1.5 flex items-center justify-center"
                >
                  <a
                    href={goToKnowledgeHref}
                    onClick={handleGoToKnowledgeClick}
                    data-testid="goto-knowledge-link"
                    aria-label="前往知识库"
                    title="前往知识库"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">前往知识库</span>
                  </a>
                </Button>
              )}

              {(data?.sourceUrl || sourceUrl) && (
                <Button
                  variant="outline"
                  size="sm"
                  asChild
                  className="min-h-[44px] min-w-[44px] px-3 rounded-xl text-xs gap-1.5 flex items-center justify-center text-primary hover:text-primary"
                >
                  <a
                    href={(data?.sourceUrl || sourceUrl) as string}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="document-source-link"
                    aria-label="跳转原文"
                    title="跳转原文"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">跳转原文</span>
                  </a>
                </Button>
              )}

              {data?.originalUrl && (
                <Button
                  variant="outline"
                  size="sm"
                  asChild
                  className={cn(
                    'min-h-[44px] min-w-[44px] px-3 rounded-xl text-xs gap-1.5 flex items-center justify-center',
                    downloading && 'pointer-events-none opacity-60'
                  )}
                >
                  <a
                    href={data.originalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    download
                    data-testid="document-download-link"
                    onClick={handleDownloadClick}
                    aria-label={downloadActionLabel}
                    title={downloadActionLabel}
                    aria-disabled={downloading}
                    aria-busy={downloading}
                    tabIndex={downloading ? -1 : undefined}
                  >
                    {downloading ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : data.sourceFormat === 'pdf' ? (
                      <ExternalLink className="w-3.5 h-3.5" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span className="hidden sm:inline">{downloadActionLabel}</span>
                  </a>
                </Button>
              )}

              {onDelete && documentId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => onDelete(documentId)}
                  aria-label="删除文档"
                  title="删除文档"
                  data-testid="preview-delete-doc-button"
                  className="min-h-[44px] min-w-[44px] w-11 h-11 rounded-xl text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              )}

              <Button
                variant="ghost"
                size="icon"
                onClick={() => onOpenChange(false)}
                aria-label="关闭预览"
                className="min-h-[44px] min-w-[44px] w-11 h-11 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>
          </div>

          {/* 跨切片导航控制器 (ChunkNavigator) */}
          {allMatchedAnchors.length > 0 && !highlightClearedForLatest && (
            <div className="mt-3.5 pt-3 border-t border-border/40 flex items-center justify-between text-xs">
              <div className="flex items-center space-x-2 text-primary font-medium min-w-0">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  命中切片 {currentAnchorIndex >= 0 ? currentAnchorIndex + 1 : 1} / {allMatchedAnchors.length}
                </span>
                {effectiveFocusedAnchor?.headingPath && (
                  <span className="text-muted-foreground text-[11px] truncate max-w-[200px]">
                    ({effectiveFocusedAnchor.headingPath})
                  </span>
                )}
              </div>

              <div className="flex items-center space-x-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleNavigateAnchor('prev')}
                  disabled={allMatchedAnchors.length <= 1}
                  className="min-h-[44px] px-3.5 rounded-xl text-xs flex items-center"
                >
                  <ChevronLeft className="w-3.5 h-3.5 mr-0.5" />
                  <span>上一个</span>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleNavigateAnchor('next')}
                  disabled={allMatchedAnchors.length <= 1}
                  className="min-h-[44px] px-3.5 rounded-xl text-xs flex items-center"
                >
                  <span>下一个</span>
                  <ChevronRight className="w-3.5 h-3.5 ml-0.5" />
                </Button>
              </div>
            </div>
          )}
        </DialogHeader>

        {/* 抽屉正文内容主视口 */}
        <div
          ref={contentContainerRef}
          className="flex-1 overflow-y-auto p-5 sm:p-6 custom-scrollbar bg-card/60"
        >
          {loading && (
            <div className="space-y-4">
              <Skeleton className="h-8 w-2/3 rounded-xl" />
              <Skeleton className="h-4 w-full rounded-md" />
              <Skeleton className="h-4 w-5/6 rounded-md" />
              <Skeleton className="h-32 w-full rounded-xl" />
              <Skeleton className="h-4 w-4/5 rounded-md" />
            </div>
          )}

          {!loading && unverifiableReason && (
            <div
              data-testid="citation-unverifiable-notice"
              className="p-8 text-center flex flex-col items-center justify-center space-y-3"
            >
              <div className="w-12 h-12 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-300 flex items-center justify-center">
                <AlertCircle className="w-6 h-6" />
              </div>
              <p className="text-sm font-medium text-foreground">
                {unverifiableReason === 'unverifiable_locator'
                  ? '来源无法核验'
                  : unverifiableReason === 'server'
                    ? '暂时无法核验来源，请稍后重试'
                    : '暂时无法核验来源，请联网后重试'}
              </p>
              <p className="text-xs text-muted-foreground max-w-sm leading-relaxed">
                {unverifiableReason === 'unverifiable_locator'
                  ? '当前引用缺少有效的文档版本或位置信息，不会以同名文档替代展示。'
                  : '当前网络不可用或核验请求异常，已隐藏引用片段；请稍后重试。'}
              </p>
              {unverifiableReason !== 'unverifiable_locator' && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={loadContent}
                  className="min-h-[44px] min-w-[44px] rounded-xl text-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                  <span>重新加载</span>
                </Button>
              )}
            </div>
          )}

          {error && !loading && !unverifiableReason && (
            <div className="p-8 text-center flex flex-col items-center justify-center space-y-3">
              <div
                className={cn(
                  'w-12 h-12 rounded-2xl flex items-center justify-center',
                  sourceError?.kind === 'archived' || sourceError?.kind === 'reclaimed'
                    ? 'bg-amber-500/10 text-amber-600 dark:text-amber-300'
                    : 'bg-destructive/10 text-destructive'
                )}
              >
                <AlertCircle className="w-6 h-6" />
              </div>
              <p
                className={cn(
                  'text-sm font-medium',
                  sourceError?.kind === 'archived' || sourceError?.kind === 'reclaimed'
                    ? 'text-foreground'
                    : 'text-destructive'
                )}
              >
                {error}
              </p>
              {sourceError?.kind === 'reclaimed' &&
                sourceError.canViewLatest &&
                sourceError.currentServingVersion !== null && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleViewLatestVersion(sourceError.currentServingVersion!)}
                    className="min-h-[44px] min-w-[44px] px-4 rounded-xl text-xs"
                  >
                    查看最新版（v{sourceError.currentServingVersion}）
                  </Button>
                )}
              {sourceError?.kind !== 'deleted' && sourceError?.kind !== 'reclaimed' && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={loadContent}
                  className="min-h-[44px] min-w-[44px] rounded-xl text-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                  <span>重新加载</span>
                </Button>
              )}
            </div>
          )}

          {/* 文档处理中或失败状态面板 (US-12) */}
          {!loading && !error && !unverifiableReason && effectiveStatus !== 'ready' && (
            <div className="p-8 text-center flex flex-col items-center justify-center space-y-4">
              {effectiveStatus === 'failed' ? (
                <>
                  <div className="w-12 h-12 rounded-2xl bg-destructive/10 text-destructive flex items-center justify-center">
                    <AlertCircle className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h4 className="text-sm font-semibold text-destructive">文档解析或切片失败</h4>
                    <p className="text-xs text-muted-foreground max-w-sm break-words">
                      {effectiveErrorMessage || '文档解析或向量化处理异常，请检查文件编码或格式后重新上传'}
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div className="w-12 h-12 rounded-2xl bg-primary/10 text-primary flex items-center justify-center animate-pulse">
                    <RefreshCw className="w-6 h-6 animate-spin" />
                  </div>
                  <div className="space-y-1">
                    <h4 className="text-sm font-semibold text-foreground">文档正在切片索引中</h4>
                    <p className="text-xs text-muted-foreground max-w-sm">
                      该文档正在后台进行智能切片与向量化构建，处理完成后即可查阅完整排版并定位切片。
                    </p>
                  </div>
                  <div className="w-full max-w-xs space-y-2 pt-2">
                    <Skeleton className="h-4 w-full rounded-md" />
                    <Skeleton className="h-4 w-4/5 rounded-md mx-auto" />
                  </div>
                </>
              )}
            </div>
          )}

          {!loading && !error && !unverifiableReason && effectiveStatus === 'ready' && data && (
            <div className="max-w-none text-foreground/90 text-sm leading-relaxed space-y-4">
              {highlightClearedForLatest && (
                <div
                  data-testid="latest-version-no-highlight-notice"
                  role="note"
                  className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-800 dark:text-amber-200"
                >
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <p className="min-w-0 break-words">
                    当前正在查看最新版 v{data.version}，已取消原版本同序号高亮
                  </p>
                </div>
              )}

              {data.chunksOnly && (
                <div
                  data-testid="chunks-only-notice"
                  role="note"
                  className="flex items-start gap-2 rounded-xl border border-border/60 bg-muted/20 p-3 text-xs leading-relaxed text-muted-foreground"
                >
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary/70" aria-hidden="true" />
                  <p className="min-w-0 break-words">全文暂不可用，仅展示同版授权片段</p>
                </div>
              )}

              {spreadsheetLocation && (
                <div
                  data-testid="spreadsheet-locator-notice"
                  className="flex items-center gap-2 rounded-xl border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground"
                >
                  <Hash className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                  <span className="truncate">表格定位：{spreadsheetLocation}</span>
                </div>
              )}

              {normalizedNotice && (
                <div
                  data-testid="document-normalized-notice"
                  role="note"
                  className="flex items-start gap-2 rounded-xl border border-border/60 bg-muted/20 p-3 text-xs leading-relaxed text-muted-foreground"
                >
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary/70" aria-hidden="true" />
                  <p className="min-w-0 break-words">{normalizedNotice}</p>
                </div>
              )}

              {/* PDF 格式切片分段渲染 */}
              {data.renderMode === 'pdf-chunks' && readyChunks.length > 0 ? (
                <div className="space-y-4">
                  {readyChunks.map((c) => {
                    const isMatched = effectiveFocusedAnchor?.chunkIndex === c.chunkIndex;
                    return (
                      <div
                        key={`pdf_chk_${c.chunkIndex}`}
                        ref={isMatched ? highlightedRef : undefined}
                        data-chunk-index={c.chunkIndex}
                        className={`p-4 rounded-xl border transition-all ${
                          isMatched
                            ? 'bg-primary/10 border-primary shadow-sm ring-1 ring-primary/40'
                            : 'bg-muted/10 border-border/50'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground pb-2 border-b border-border/30 mb-2">
                          <span className="flex items-center space-x-1 font-medium text-foreground">
                            <Hash className="w-3 h-3 text-primary" />
                            <span>切片 #{c.chunkIndex + 1}</span>
                            {c.headingPath && <span>· {c.headingPath}</span>}
                          </span>
                          {c.pageNumber !== null && <span>P{c.pageNumber}</span>}
                        </div>
                        <div className="whitespace-pre-wrap leading-relaxed text-xs sm:text-sm">
                          {c.content}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : readyChunks.length > 0 ? (
                /* Markdown / TXT 分块切片渲染并支持定位与高亮联动 (Spec 契约) */
                <div className="space-y-4">
                  {readyChunks.map((c) => {
                    const isMatched = effectiveFocusedAnchor?.chunkIndex === c.chunkIndex;
                    return (
                      <div
                        key={`md_chk_${c.chunkIndex}`}
                        ref={isMatched ? highlightedRef : undefined}
                        data-chunk-index={c.chunkIndex}
                        className={`p-4 rounded-xl border transition-all ${
                          isMatched
                            ? 'bg-primary/10 border-primary shadow-sm ring-1 ring-primary/40'
                            : 'bg-muted/10 border-border/50'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground pb-2 border-b border-border/30 mb-2">
                          <span className="flex items-center space-x-1 font-medium text-foreground">
                            <Hash className="w-3 h-3 text-primary" />
                            <span>切片 #{c.chunkIndex + 1}</span>
                            {c.headingPath && <span>· {c.headingPath}</span>}
                          </span>
                          {c.pageNumber !== null && <span>P{c.pageNumber}</span>}
                        </div>
                        <div className="prose dark:prose-invert max-w-none text-foreground/90 text-sm leading-relaxed">
                          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                            {c.content}
                          </ReactMarkdown>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* 兜底：纯正文 Markdown 渲染 */
                <div className="prose dark:prose-invert max-w-none text-foreground/90 text-sm leading-relaxed">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                    {data.content}
                  </ReactMarkdown>
                </div>
              )}
            </div>
          )}
        </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
